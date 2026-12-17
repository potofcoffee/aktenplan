import { createHash as sha256 } from 'node:crypto';
import type Database from 'better-sqlite3';
import { ImapFlow } from 'imapflow';
import { simpleParser } from 'mailparser';
import { decryptSecret, encryptSecret } from './crypto.js';
import { loadCredential, loadMailState, storeCredential } from './store.js';
import type { FilingAction, InformationObject, SourceReference } from './types.js';

export interface ImapConfig {
  readonly host: string;
  readonly port: number;
  readonly user: string;
  readonly password: string;
  readonly sourceId: string;
  readonly archivOrdner: string;
  readonly eingangOrdner: string;
}

function objectId(folder: string, uid: string): string {
  return `${encodeURIComponent(folder)}::${uid}`;
}

function uidValidityOf(client: ImapFlow): string {
  const mailbox = client.mailbox;
  return mailbox && typeof mailbox === 'object' && 'uidValidity' in mailbox
    ? String(mailbox.uidValidity)
    : '';
}

function parseObjectId(value: string): { folder: string; uid: string } | null {
  const index = value.indexOf('::');
  if (index < 0) return null;
  try {
    return {
      folder: decodeURIComponent(value.slice(0, index)),
      uid: value.slice(index + 2),
    };
  } catch {
    return null;
  }
}

/** IMAP-Adapter mit TLS; Zugangsdaten liegen verschlüsselt in der Betriebsdatenbank. */
export class ImapQuelle {
  public constructor(
    private readonly database: Database.Database,
    private readonly secret: string,
    private readonly config: ImapConfig,
  ) {}

  public credentials(): { user: string; password: string } {
    const id = `imap:${this.config.sourceId}`;
    const stored = loadCredential(this.database, id);
    if (stored) {
      const decrypted = decryptSecret(this.secret, stored);
      if (decrypted) {
        try {
          return JSON.parse(decrypted) as { user: string; password: string };
        } catch {
          throw new Error('Die IMAP-Zugangsdaten sind ungültig.');
        }
      }
    }
    const credentials = { user: this.config.user, password: this.config.password };
    storeCredential(this.database, id, encryptSecret(this.secret, JSON.stringify(credentials)));
    return credentials;
  }

  private async client(): Promise<ImapFlow> {
    const credentials = this.credentials();
    const client = new ImapFlow({
      host: this.config.host,
      port: this.config.port,
      secure: true,
      auth: { user: credentials.user, pass: credentials.password },
      logger: false,
    });
    await client.connect();
    return client;
  }

  public async fetch(reference: SourceReference): Promise<InformationObject | null> {
    if (reference.kind !== 'imap' || reference.sourceId !== this.config.sourceId) return null;
    const parsed = parseObjectId(reference.objectId);
    if (!parsed || !/^\d+$/u.test(parsed.uid)) return null;
    const client = await this.client();
    try {
      await client.mailboxOpen(parsed.folder);
      const uidvalidity = uidValidityOf(client);
      const state = loadMailState(this.database, reference.sourceId, reference.objectId);
      if (state?.uidvalidity && state.uidvalidity !== uidvalidity) return null;
      const message = await client.fetchOne(
        parsed.uid,
        { uid: true, source: true, flags: true },
        { uid: true },
      );
      if (!message || !('source' in message) || !message.source) return null;
      const mail = await simpleParser(message.source);
      const metadata: Record<string, string> = {
        uid: parsed.uid,
        uidvalidity,
        ordner: parsed.folder,
      };
      const attachment = mail.attachments.find((entry) => entry.content);
      if (attachment) {
        metadata['attachmentId'] = attachment.filename ?? 'anhang';
        metadata['hash'] = sha256('sha256').update(attachment.content).digest('hex');
      }
      return {
        reference,
        profile: 'email',
        title: (mail.subject ?? '(Ohne Betreff)').slice(0, 500),
        content: (mail.text ?? '').slice(0, 700_000),
        metadata,
        receivedAt: (mail.date ?? new Date(0)).toISOString(),
        alreadyClassified: state?.zustand === 'klassifiziert',
        restricted: false,
      };
    } catch {
      return null;
    } finally {
      try {
        void client.logout();
      } catch {
        void client.close();
      }
    }
  }

  public async listPending(limit: number): Promise<readonly SourceReference[]> {
    const client = await this.client();
    try {
      await client.mailboxOpen(this.config.archivOrdner);
      const uids = (await client.search({ all: true }, { uid: true })) as number[];
      const uidvalidity = uidValidityOf(client);
      const candidates = uids.slice(-Math.min(200, (limit + 10) * 2));
      const references: SourceReference[] = [];
      for await (const message of client.fetch(
        candidates,
        { uid: true, envelope: true },
        { uid: true },
      )) {
        const id = objectId(this.config.archivOrdner, String(message.uid));
        if (loadMailState(this.database, this.config.sourceId, id)) continue;
        references.push({ kind: 'imap', sourceId: this.config.sourceId, objectId: id });
        void uidvalidity;
        if (references.length >= limit) break;
      }
      return references;
    } catch {
      return [];
    } finally {
      try {
        void client.logout();
      } catch {
        void client.close();
      }
    }
  }
}

/** IMAP-Ziel: verschiebt in aus dem Aktenplan abgeleitete Ordner, nie löschen. */
export class ImapZiel {
  public readonly kind = 'imap' as const;

  public constructor(
    private readonly database: Database.Database,
    private readonly secret: string,
    private readonly config: ImapConfig,
  ) {}

  public async apply(action: FilingAction, object: InformationObject): Promise<string> {
    if (action.type !== 'imap.move')
      throw new Error('Dieses Ziel unterstützt nur IMAP-Verschiebungen.');
    void object;
    const parsed = parseObjectId(action.objectId);
    if (!parsed || !/^\d+$/u.test(parsed.uid)) throw new Error('Ungültige Nachrichtenkennung.');
    const credentials = this.credentials();
    const client = new ImapFlow({
      host: this.config.host,
      port: this.config.port,
      secure: true,
      auth: { user: credentials.user, pass: credentials.password },
      logger: false,
    });
    await client.connect();
    try {
      await client.mailboxOpen(parsed.folder);
      const uidvalidity = uidValidityOf(client);
      if (action.uidvalidity && action.uidvalidity !== uidvalidity)
        throw new Error(
          'Die UIDVALIDITY hat sich geändert; die Nachricht muss erneut geprüft werden.',
        );
      const message = await client.fetchOne(parsed.uid, { uid: true }, { uid: true });
      if (!message) return 'Bereits verschoben oder nicht mehr vorhanden.';
      const target = action.path
        .map((segment) => segment.replace(/[^A-Za-z0-9._ -]/gu, ' '))
        .join('/');
      await client.mailboxCreate(target);
      await client.messageMove(parsed.uid, target, { uid: true });
      return `Nachricht ${parsed.uid} → ${target}`;
    } finally {
      try {
        void client.logout();
      } catch {
        void client.close();
      }
    }
  }

  private credentials(): { user: string; password: string } {
    const stored = loadCredential(this.database, `imap:${this.config.sourceId}`);
    if (!stored) throw new Error('Für dieses Postfach sind keine IMAP-Zugangsdaten vorhanden.');
    const decrypted = decryptSecret(this.secret, stored);
    if (!decrypted) throw new Error('Die IMAP-Zugangsdaten konnten nicht entschlüsselt werden.');
    return JSON.parse(decrypted) as { user: string; password: string };
  }
}
