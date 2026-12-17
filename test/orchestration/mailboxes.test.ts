import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openDatabase } from '../../src/security/database.js';
import {
  SourceRegistry,
  TargetRegistry,
  type TargetAdapter,
} from '../../src/orchestration/adapters.js';
import {
  deleteMailbox,
  getMailbox,
  listMailboxes,
  saveMailbox,
  type MailboxConfig,
} from '../../src/orchestration/mailboxes.js';
import { loadCredential } from '../../src/orchestration/store.js';
import type {
  FilingAction,
  InformationObject,
  SourceReference,
} from '../../src/orchestration/types.js';

const secret = 'm'.repeat(43);
let directory: string;
let database: Database.Database;
beforeEach(async () => {
  directory = await mkdtemp(path.join(tmpdir(), 'aktenplan-mailboxes-'));
  database = await openDatabase(directory);
});
afterEach(async () => {
  database.close();
  await rm(directory, { recursive: true, force: true });
});

const gmail = (id: string): MailboxConfig => ({
  id,
  typ: 'gmail',
  name: `Postfach ${id}`,
  aktiv: true,
  einstellungen: {
    labels: ['Rechnungen'],
    statusLabels: ['Erledigt'],
    modus: 'archiviert',
    intervallMinuten: 5,
    batchGroesse: 10,
  },
});
const imap = (id: string): MailboxConfig => ({
  id,
  typ: 'imap',
  name: `IMAP ${id}`,
  aktiv: true,
  einstellungen: {
    host: `${id}.example`,
    port: 993,
    user: `${id}@example`,
    password: `pass-${id}`,
    archivOrdner: 'Archiv',
    eingangOrdner: 'INBOX',
    intervallMinuten: 0,
    batchGroesse: 10,
  },
});

describe('Postfach-Konfiguration', () => {
  it('speichert beliebig viele Gmail- und IMAP-Postfächer ohne Klartext-Geheimnisse', () => {
    saveMailbox(database, secret, gmail('gmail-eins'));
    saveMailbox(database, secret, gmail('gmail-zwei'));
    saveMailbox(database, secret, imap('imap-eins'));
    const stored = database
      .prepare('SELECT konfiguration FROM orchestration_mailboxes WHERE id=?')
      .get('gmail-eins') as { konfiguration: string };
    expect(stored.konfiguration).not.toContain('secret-gmail-eins');
    expect(stored.konfiguration).toContain('"intervallMinuten":5');
    expect(stored.konfiguration).toContain('"batchGroesse":10');
    const mailboxes = listMailboxes(database, secret);
    expect(mailboxes.map((entry) => entry.id)).toEqual(['gmail-eins', 'gmail-zwei', 'imap-eins']);
    const first = mailboxes[0];
    expect(first?.typ).toBe('gmail');
    if (first?.typ === 'gmail') expect(first.einstellungen.intervallMinuten).toBe(5);
    const third = mailboxes[2];
    if (third?.typ === 'imap') expect(third.einstellungen.password).toBe('pass-imap-eins');
  });

  it('akzeptiert nur gültige Kennungen und aktualisiert vorhandene Postfächer', () => {
    expect(() => saveMailbox(database, secret, { ...gmail('x'), id: 'UNGUELTIG' })).toThrow();
    saveMailbox(database, secret, gmail('postfach'));
    saveMailbox(database, secret, { ...gmail('postfach'), name: 'Umbenannt' });
    expect(listMailboxes(database, secret)).toHaveLength(1);
    expect(getMailbox(database, secret, 'postfach')?.name).toBe('Umbenannt');
    if (getMailbox(database, secret, 'postfach')?.typ === 'gmail')
      expect(getMailbox(database, secret, 'postfach')?.einstellungen.intervallMinuten).toBe(5);
    expect(() =>
      saveMailbox(database, secret, {
        ...gmail('ungueltig-intervall'),
        einstellungen: { ...gmail('x').einstellungen, intervallMinuten: -1 },
      }),
    ).toThrow();
    expect(() =>
      saveMailbox(database, secret, {
        ...gmail('ungueltig-batch'),
        einstellungen: { ...gmail('x').einstellungen, batchGroesse: 0 },
      }),
    ).toThrow();
  });

  it('entfernt Konfiguration, Geheimnisse und Nachrichtenstatus beim Löschen', () => {
    saveMailbox(database, secret, gmail('alt'));
    database
      .prepare(
        'INSERT INTO orchestration_mail_state(id, source_id, nachricht_id, zustand, aktualisiert_am) VALUES (?, ?, ?, ?, ?)',
      )
      .run('state-1', 'alt', 'msg-1', 'klassifiziert', new Date().toISOString());
    deleteMailbox(database, 'alt');
    expect(getMailbox(database, secret, 'alt')).toBeNull();
    expect(loadCredential(database, 'gmail-client-secret:alt')).toBeNull();
    expect(
      database
        .prepare('SELECT count(*) AS n FROM orchestration_mail_state WHERE source_id=?')
        .get('alt'),
    ).toEqual({ n: 0 });
  });
});

function objectFor(sourceId: string): InformationObject {
  return {
    reference: { kind: 'gmail', sourceId, objectId: `msg-${sourceId}` },
    profile: 'email',
    title: 'Test',
    content: 'Synthetisch',
    metadata: {},
    receivedAt: new Date().toISOString(),
    alreadyClassified: false,
    restricted: false,
  };
}

describe('Mehrere Postfächer in den Registries', () => {
  it('liefert je Quellkennung das passende Informationsobjekt', async () => {
    const sources = new SourceRegistry();
    const objectA = objectFor('postfach-a');
    const objectB = objectFor('postfach-b');
    sources.register('gmail', { fetch: () => Promise.resolve(objectA) }, 'postfach-a');
    sources.register('gmail', { fetch: () => Promise.resolve(objectB) }, 'postfach-b');
    const referenceA: SourceReference = {
      kind: 'gmail',
      sourceId: 'postfach-a',
      objectId: 'msg-postfach-a',
    };
    const referenceB: SourceReference = {
      kind: 'gmail',
      sourceId: 'postfach-b',
      objectId: 'msg-postfach-b',
    };
    expect(await sources.fetch(referenceA)).toBe(objectA);
    expect(await sources.fetch(referenceB)).toBe(objectB);
  });

  it('wendet Gmail-Aktionen im Ziel des jeweiligen Postfachs an', async () => {
    const targets = new TargetRegistry();
    const applied: string[] = [];
    const targetA: TargetAdapter = {
      kind: 'gmail',
      apply: () => {
        applied.push('postfach-a');
        return Promise.resolve('postfach-a');
      },
    };
    const targetB: TargetAdapter = {
      kind: 'gmail',
      apply: () => {
        applied.push('postfach-b');
        return Promise.resolve('postfach-b');
      },
    };
    targets.register(targetA, 'postfach-a');
    targets.register(targetB, 'postfach-b');
    const action: FilingAction = {
      type: 'gmail.label',
      messageId: 'msg-1',
      labelNames: ['Aktenplan'],
    };
    await targets.apply(action, objectFor('postfach-b'));
    expect(applied).toEqual(['postfach-b']);
  });
});
