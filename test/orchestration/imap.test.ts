import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type Database from 'better-sqlite3';
import { vi, afterEach, describe, expect, it } from 'vitest';
import type { ImapConfig } from '../../src/orchestration/imap.js';
import { ImapQuelle, ImapZiel } from '../../src/orchestration/imap.js';
import { loadCredential, saveMailState } from '../../src/orchestration/store.js';
import { openDatabase } from '../../src/security/database.js';
import { fakeObject } from './support.js';

const directories: string[] = [];
afterEach(async () => {
  await Promise.all(
    directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
  vi.clearAllMocks();
});

const client = vi.hoisted(() => ({
  connect: vi.fn(() => Promise.resolve(undefined)),
  logout: vi.fn(() => Promise.resolve(undefined)),
  close: vi.fn(() => Promise.resolve(undefined)),
  mailboxOpen: vi.fn(() => Promise.resolve(undefined)),
  mailbox: { uidValidity: 7 },
  fetchOne: vi.fn(() =>
    Promise.resolve({
      uid: 3,
      source: Buffer.from('From: a@example.de\r\nSubject: Test\r\n\r\nText'),
    }),
  ),
  fetch: vi.fn(() => ({
    async *[Symbol.asyncIterator](): AsyncGenerator<{ uid: number; envelope: object }> {
      await Promise.resolve();
      yield { uid: 3, envelope: {} };
    },
  })),
  search: vi.fn(() => Promise.resolve([3])),
  mailboxCreate: vi.fn(() => Promise.resolve({ created: true })),
  messageMove: vi.fn(() => Promise.resolve({})),
}));

vi.mock('imapflow', () => ({
  ImapFlow: vi.fn(function () {
    return client;
  }),
}));
vi.mock('mailparser', () => ({
  simpleParser: vi.fn(() =>
    Promise.resolve({
      subject: 'Test',
      text: 'Text',
      date: new Date('2026-06-01'),
      attachments: [],
    }),
  ),
}));

const config: ImapConfig = {
  host: 'imap.example',
  port: 993,
  user: 'person@example.de',
  password: 'app-password',
  sourceId: 'imap',
  archivOrdner: 'Archiv',
  eingangOrdner: 'INBOX',
};

async function database(): Promise<Database.Database> {
  const directory = await mkdtemp(path.join(tmpdir(), 'aktenplan-imap-'));
  directories.push(directory);
  return openDatabase(directory);
}

const object = fakeObject({
  reference: { kind: 'imap', sourceId: 'imap', objectId: 'Archiv::3' },
  metadata: { uid: '3', uidvalidity: '7' },
});

describe('IMAP-Adapter', () => {
  it('speichert Zugangsdaten verschlüsselt', async () => {
    const db = await database();
    const source = new ImapQuelle(db, 'i'.repeat(48), config);
    expect(source.credentials()).toEqual({ user: config.user, password: config.password });
    const stored = loadCredential(db, 'imap:imap');
    expect(stored).not.toContain('app-password');
    expect(source.credentials().password).toBe('app-password');
  });

  it('verwirft Nachrichten bei geänderter UIDVALIDITY', async () => {
    const db = await database();
    const source = new ImapQuelle(db, 'i'.repeat(48), config);
    client.mailbox = { uidValidity: 9 };
    saveMailState(db, {
      sourceId: 'imap',
      messageId: 'Archiv::3',
      uid: '3',
      uidvalidity: '7',
      zustand: 'offen',
      aktenzeichen: null,
    });
    expect(await source.fetch(object.reference)).toBeNull();
  });

  it('verweigert Verschieben bei geänderter UIDVALIDITY', async () => {
    const db = await database();
    const source = new ImapQuelle(db, 'i'.repeat(48), config);
    source.credentials();
    client.mailbox = { uidValidity: 9 };
    const target = new ImapZiel(db, 'i'.repeat(48), config);
    await expect(
      target.apply(
        { type: 'imap.move', objectId: 'Archiv::3', path: ['P2', 'P21.1'], uidvalidity: '7' },
        object,
      ),
    ).rejects.toThrow('UIDVALIDITY');
    expect(client.messageMove).not.toHaveBeenCalled();
  });

  it('verschiebt Nachrichten in aktenplanbasierte Ordner ohne zu löschen', async () => {
    const db = await database();
    const source = new ImapQuelle(db, 'i'.repeat(48), config);
    source.credentials();
    client.mailbox = { uidValidity: 7 };
    const target = new ImapZiel(db, 'i'.repeat(48), config);
    const result = await target.apply(
      { type: 'imap.move', objectId: 'Archiv::3', path: ['P2', 'P21.1'], uidvalidity: '7' },
      object,
    );
    expect(result).toContain('P2/P21.1');
    expect(client.messageMove).toHaveBeenCalledWith('3', 'P2/P21.1', { uid: true });
    expect(client.fetchOne).toHaveBeenCalled();
  });
});
