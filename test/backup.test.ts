import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { openDatabase } from '../src/security/database.js';
import { createEncryptedBackup, restoreEncryptedBackup } from '../src/ops/backup.js';

const execFileAsync = promisify(execFile);
const directories: string[] = [];

afterEach(async () => {
  await Promise.all(
    directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

describe('verschlüsseltes Backup und Restore', () => {
  it('sichert SQLite, Git-Stand und Signaturschlüssel und stellt sie wieder her', async () => {
    const dataDirectory = await mkdtemp(path.join(tmpdir(), 'aktenplan-backup-test-'));
    directories.push(dataDirectory);
    const repository = path.join(dataDirectory, 'repository', '.git');
    await mkdir(repository, { recursive: true });
    await writeFile(path.join(repository, 'HEAD'), 'ref: refs/heads/main\n');
    await writeFile(path.join(dataDirectory, 'valid-commit'), `${'a'.repeat(40)}\n`);
    await writeFile(path.join(dataDirectory, 'oauth-signing-key.json'), '{"kty":"RSA","d":"test"}');
    const identity = path.join(dataDirectory, 'test-identity.txt');
    const generated = await execFileAsync('age-keygen', ['-o', identity]);
    const recipient = `${generated.stderr}\n${generated.stdout}`.match(/age1[0-9a-z]{20,}/)?.[0];
    expect(recipient).toBeDefined();
    let database = await openDatabase(dataDirectory);
    database
      .prepare('INSERT INTO users(id, display_name, created_at) VALUES (?, ?, ?)')
      .run('synthetic-user', 'Synthetischer Test', new Date().toISOString());

    const archive = await createEncryptedBackup(dataDirectory, database, recipient ?? '');
    expect(path.basename(archive)).toMatch(/\.tar\.gz\.age$/);
    database.close();
    await restoreEncryptedBackup(dataDirectory, identity, path.basename(archive), () => undefined);

    database = await openDatabase(dataDirectory);
    expect(
      database.prepare('SELECT display_name FROM users WHERE id=?').get('synthetic-user'),
    ).toEqual({ display_name: 'Synthetischer Test' });
    database.close();
    expect(await readFile(path.join(dataDirectory, 'valid-commit'), 'utf8')).toBe(
      `${'a'.repeat(40)}\n`,
    );
    expect(await readFile(path.join(dataDirectory, 'oauth-signing-key.json'), 'utf8')).toContain(
      '"kty":"RSA"',
    );
    expect(await readFile(path.join(repository, 'HEAD'), 'utf8')).toContain('refs/heads/main');
  });
});
