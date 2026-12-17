import type Database from 'better-sqlite3';
import { z } from 'zod';
import type { SourceAdapter, TargetAdapter } from './adapters.js';
import { decryptSecret, encryptSecret } from './crypto.js';
import { GmailOAuth, GmailQuelle, GmailZiel, type GmailConfig } from './gmail.js';
import { ImapQuelle, ImapZiel, type ImapConfig } from './imap.js';
import { deleteCredential, loadCredential, storeCredential } from './store.js';

export const MAILBOX_ID_PATTERN = /^[a-z0-9][a-z0-9-]{1,62}$/u;

const mailboxIdSchema = z.string().regex(MAILBOX_ID_PATTERN);
const nameSchema = z.string().trim().min(1).max(100);
const labelSchema = z.array(z.string().trim().min(1).max(100)).max(20);
const intervallSchema = z.number().int().min(0).max(1440);
const batchSchema = z.number().int().min(1).max(100);

/** OAuth-Client ist installationsweit und kommt aus der Umgebungskonfiguration. */
export interface GmailOAuthConfig {
  readonly clientId: string;
  readonly clientSecret: string;
  readonly redirectUri: string;
}

export const gmailSettingsSchema = z
  .object({
    labels: labelSchema,
    statusLabels: labelSchema,
    modus: z.enum(['archiviert', 'labels']),
    intervallMinuten: intervallSchema,
    batchGroesse: batchSchema,
  })
  .strict();

export const imapSettingsSchema = z
  .object({
    host: z.string().trim().min(1).max(200),
    port: z.number().int().min(1).max(65535),
    user: z.string().trim().min(1).max(200),
    password: z.string().max(300),
    archivOrdner: z.string().trim().min(1).max(120),
    eingangOrdner: z.string().trim().min(1).max(120),
    intervallMinuten: intervallSchema,
    batchGroesse: batchSchema,
  })
  .strict();

export const mailboxSchema = z.discriminatedUnion('typ', [
  z
    .object({
      id: mailboxIdSchema,
      typ: z.literal('gmail'),
      name: nameSchema,
      aktiv: z.boolean(),
      einstellungen: gmailSettingsSchema,
    })
    .strict(),
  z
    .object({
      id: mailboxIdSchema,
      typ: z.literal('imap'),
      name: nameSchema,
      aktiv: z.boolean(),
      einstellungen: imapSettingsSchema,
    })
    .strict(),
]);

export type MailboxConfig = z.infer<typeof mailboxSchema>;

interface MailboxRow {
  readonly id: string;
  readonly typ: string;
  readonly anzeige_name: string;
  readonly aktiv: number;
  readonly konfiguration: string;
}

function secretId(id: string, field: 'gmail-client-secret' | 'imap-password'): string {
  return `${field}:${id}`;
}

function parseStored(
  database: Database.Database,
  secret: string,
  row: MailboxRow,
): MailboxConfig | null {
  let stored: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(row.konfiguration);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    stored = parsed as Record<string, unknown>;
  } catch {
    return null;
  }
  const raw = {
    id: row.id,
    typ: row.typ,
    name: row.anzeige_name,
    aktiv: row.aktiv === 1,
    einstellungen: stored,
  };
  const parsed = mailboxSchema.safeParse(raw);
  if (!parsed.success) return null;
  const mailbox = parsed.data;
  if (mailbox.typ === 'gmail') return mailbox;
  const value = loadCredential(database, secretId(mailbox.id, 'imap-password'));
  const decrypted = value ? decryptSecret(secret, value) : null;
  return {
    ...mailbox,
    einstellungen: { ...mailbox.einstellungen, password: decrypted ?? '' },
  };
}

/** Alle im UI konfigurierten Postfächer, mit entschlüsselten Geheimnissen nur im Serverspeicher. */
export function listMailboxes(
  database: Database.Database,
  secret: string,
): readonly MailboxConfig[] {
  const rows = database
    .prepare(
      'SELECT id, typ, anzeige_name, aktiv, konfiguration FROM orchestration_mailboxes ORDER BY id',
    )
    .all() as MailboxRow[];
  return rows
    .map((row) => parseStored(database, secret, row))
    .filter((entry): entry is MailboxConfig => entry !== null);
}

export function getMailbox(
  database: Database.Database,
  secret: string,
  id: string,
): MailboxConfig | null {
  if (!MAILBOX_ID_PATTERN.test(id)) return null;
  const row = database
    .prepare(
      'SELECT id, typ, anzeige_name, aktiv, konfiguration FROM orchestration_mailboxes WHERE id=?',
    )
    .get(id) as MailboxRow | undefined;
  return row ? parseStored(database, secret, row) : null;
}

export function saveMailbox(
  database: Database.Database,
  secret: string,
  mailbox: MailboxConfig,
): void {
  const validated = mailboxSchema.parse(mailbox);
  const { einstellungen, ...rest } = validated;
  const stored = validated.typ === 'gmail' ? einstellungen : { ...einstellungen, password: '' };
  database
    .prepare(
      `INSERT INTO orchestration_mailboxes(id, typ, anzeige_name, aktiv, konfiguration, aktualisiert_am)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET typ=excluded.typ, anzeige_name=excluded.anzeige_name,
         aktiv=excluded.aktiv, konfiguration=excluded.konfiguration,
         aktualisiert_am=excluded.aktualisiert_am`,
    )
    .run(
      rest.id,
      rest.typ,
      rest.name,
      rest.aktiv ? 1 : 0,
      JSON.stringify(stored),
      new Date().toISOString(),
    );
  if (validated.typ === 'gmail') {
    deleteCredential(database, secretId(validated.id, 'gmail-client-secret'));
  } else {
    storeCredential(
      database,
      secretId(validated.id, 'imap-password'),
      encryptSecret(secret, validated.einstellungen.password),
    );
  }
}

/** Entfernt Konfiguration, Geheimnisse und den Nachrichtenstatus eines Postfachs. */
export function deleteMailbox(database: Database.Database, id: string): void {
  if (!MAILBOX_ID_PATTERN.test(id)) return;
  database.prepare('DELETE FROM orchestration_mailboxes WHERE id=?').run(id);
  for (const field of ['gmail-client-secret', 'imap-password'] as const)
    deleteCredential(database, secretId(id, field));
  for (const prefix of ['gmail', 'imap'] as const) deleteCredential(database, `${prefix}:${id}`);
  database.prepare('DELETE FROM orchestration_mail_state WHERE source_id=?').run(id);
}

export function gmailConfigOf(
  mailbox: MailboxConfig & { readonly typ: 'gmail' },
  oauth: GmailOAuthConfig,
): GmailConfig {
  return {
    clientId: oauth.clientId,
    clientSecret: oauth.clientSecret,
    redirectUri: oauth.redirectUri,
    sourceId: mailbox.id,
    labels: [...mailbox.einstellungen.labels],
    statusLabels: [...mailbox.einstellungen.statusLabels],
    archivedOnly: mailbox.einstellungen.modus === 'archiviert',
  };
}

export function imapConfigOf(mailbox: MailboxConfig & { readonly typ: 'imap' }): ImapConfig {
  return {
    host: mailbox.einstellungen.host,
    port: mailbox.einstellungen.port,
    user: mailbox.einstellungen.user,
    password: mailbox.einstellungen.password,
    sourceId: mailbox.id,
    archivOrdner: mailbox.einstellungen.archivOrdner,
    eingangOrdner: mailbox.einstellungen.eingangOrdner,
  };
}

export interface MailboxAdapters {
  readonly source: SourceAdapter;
  readonly target: TargetAdapter;
  readonly oauth: GmailOAuth | null;
}

/** Baut Quelle, Ziel und optional die OAuth-Verwaltung für ein gespeichertes Postfach. */
export function buildMailboxAdapters(
  database: Database.Database,
  secret: string,
  mailbox: MailboxConfig,
  oauth: GmailOAuthConfig | null,
): MailboxAdapters {
  if (mailbox.typ === 'gmail') {
    if (!oauth) throw new Error('Für Gmail ist noch kein OAuth-Client konfiguriert.');
    const config = gmailConfigOf(mailbox, oauth);
    const oauthManager = new GmailOAuth(database, secret, config);
    const source = new GmailQuelle(database, secret, config);
    return { source, target: new GmailZiel(() => source.accessToken()), oauth: oauthManager };
  }
  const config = imapConfigOf(mailbox);
  return {
    source: new ImapQuelle(database, secret, config),
    target: new ImapZiel(database, secret, config),
    oauth: null,
  };
}

export function gmailConnected(database: Database.Database, id: string): boolean {
  return loadCredential(database, `gmail:${id}`) !== null;
}
