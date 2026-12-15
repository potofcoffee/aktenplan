import { randomUUID } from 'node:crypto';
import { spawn, type ChildProcess } from 'node:child_process';
import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  rename,
  copyFile,
  cp,
  chmod,
  writeFile,
} from 'node:fs/promises';
import path from 'node:path';
import Database from 'better-sqlite3';

function run(command: string, args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const process = spawn(command, args, { stdio: ['ignore', 'ignore', 'pipe'] });
    let errorText = '';
    process.stderr.setEncoding('utf8');
    process.stderr.on('data', (chunk: string) => {
      errorText = `${errorText}${chunk}`.slice(-1000);
    });
    process.once('error', reject);
    process.once('close', (code) =>
      code === 0 ? resolve() : reject(new Error(`${command} fehlgeschlagen: ${errorText.trim()}`)),
    );
  });
}

function safeArchiveName(value: string): string {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,80}\.tar\.gz\.age$/.test(value)) {
    throw new Error('Der Archivname muss auf .tar.gz.age enden und darf keine Pfade enthalten.');
  }
  return value;
}

export async function createEncryptedBackup(
  dataDirectory: string,
  database: Database.Database,
  recipient: string,
  requestedName?: string,
): Promise<string> {
  if (!/^age1[0-9a-z]{20,}$/.test(recipient))
    throw new Error('Kein gültiger age-Empfänger konfiguriert.');
  const backupsDirectory = path.join(dataDirectory, 'backups');
  await mkdir(backupsDirectory, { recursive: true, mode: 0o700 });
  await chmod(backupsDirectory, 0o700);
  const stage = await mkdtemp(path.join(dataDirectory, '.backup-stage-'));
  await chmod(stage, 0o700);
  const timestamp = new Date().toISOString().replaceAll(':', '-');
  const name = safeArchiveName(requestedName ?? `aktenplan-${timestamp}.tar.gz.age`);
  const archive = path.join(backupsDirectory, name);
  try {
    await database.backup(path.join(stage, 'betrieb.sqlite'));
    const repository = path.join(dataDirectory, 'repository');
    await cp(repository, path.join(stage, 'repository'), { recursive: true, dereference: false });
    for (const filename of ['valid-commit', 'oauth-signing-key.json']) {
      try {
        await copyFile(path.join(dataDirectory, filename), path.join(stage, filename));
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
    }
    await writeFile(
      path.join(stage, 'manifest.json'),
      `${JSON.stringify({ version: 1, createdAt: new Date().toISOString() }, null, 2)}\n`,
      { mode: 0o600, flag: 'wx' },
    );
    const tar = spawn('tar', ['-czf', '-', '-C', stage, '.'], {
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const age = spawn('age', ['-r', recipient, '-o', archive], {
      stdio: ['pipe', 'ignore', 'pipe'],
    });
    tar.stdout.pipe(age.stdin);
    const wait = (child: ChildProcess, command: string): Promise<void> =>
      new Promise((resolve, reject) => {
        let errorText = '';
        child.stderr?.setEncoding('utf8');
        child.stderr?.on('data', (chunk: string) => {
          errorText = `${errorText}${chunk}`.slice(-1000);
        });
        child.once('error', reject);
        child.once('close', (code) =>
          code === 0
            ? resolve()
            : reject(new Error(`${command} fehlgeschlagen: ${errorText.trim()}`)),
        );
      });
    await Promise.all([wait(tar, 'tar'), wait(age, 'age')]);
    await chmod(archive, 0o600);
    return archive;
  } catch (error) {
    await rm(archive, { force: true });
    throw error;
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}

export async function restoreEncryptedBackup(
  dataDirectory: string,
  identityFile: string,
  name: string,
  closeDatabase: () => void,
): Promise<void> {
  const archive = path.join(dataDirectory, 'backups', safeArchiveName(name));
  const stage = await mkdtemp(path.join(dataDirectory, '.restore-stage-'));
  await chmod(stage, 0o700);
  const tarFile = path.join(stage, 'backup.tar.gz');
  const unpacked = path.join(stage, 'payload');
  await mkdir(unpacked, { mode: 0o700 });
  try {
    await run('age', ['-d', '-i', identityFile, '-o', tarFile, archive]);
    const listing = await new Promise<string>((resolve, reject) => {
      const child = spawn('tar', ['-tzf', tarFile], { stdio: ['ignore', 'pipe', 'pipe'] });
      let output = '';
      let errorText = '';
      child.stdout.setEncoding('utf8');
      child.stderr.setEncoding('utf8');
      child.stdout.on('data', (chunk: string) => {
        output = `${output}${chunk}`;
        if (output.length > 10_000_000) child.kill('SIGKILL');
      });
      child.stderr.on('data', (chunk: string) => {
        errorText = `${errorText}${chunk}`.slice(-1000);
      });
      child.once('error', reject);
      child.once('close', (code) =>
        code === 0
          ? resolve(output)
          : reject(new Error(`Archiv kann nicht gelesen werden: ${errorText}`)),
      );
    });
    const members = listing.split('\n').filter(Boolean);
    if (
      members.length === 0 ||
      members.some((member) => member.startsWith('/') || member.split('/').includes('..')) ||
      !members.includes('./betrieb.sqlite') ||
      !members.includes('./manifest.json')
    )
      throw new Error('Das Backup enthält unzulässige oder fehlende Dateien.');
    await run('tar', ['-xzf', tarFile, '-C', unpacked, '--no-same-owner', '--no-same-permissions']);
    const manifest: unknown = JSON.parse(
      await readFile(path.join(unpacked, 'manifest.json'), 'utf8'),
    );
    if (
      typeof manifest !== 'object' ||
      manifest === null ||
      !('version' in manifest) ||
      manifest.version !== 1
    )
      throw new Error('Nicht unterstütztes Backup-Format.');
    const restoredDatabase = new Database(path.join(unpacked, 'betrieb.sqlite'), {
      readonly: true,
    });
    try {
      const integrity = restoredDatabase.pragma('integrity_check', { simple: true });
      if (integrity !== 'ok') throw new Error('SQLite-Backup ist beschädigt.');
    } finally {
      restoredDatabase.close();
    }
    if (!members.some((member) => member.startsWith('./repository/.git/')))
      throw new Error('Im Backup fehlt der Git-Datenstand.');

    closeDatabase();
    await rm(`${path.join(dataDirectory, 'betrieb.sqlite')}-wal`, { force: true });
    await rm(`${path.join(dataDirectory, 'betrieb.sqlite')}-shm`, { force: true });
    const oldDatabase = path.join(dataDirectory, `betrieb.sqlite.${randomUUID()}.old`);
    const currentRepository = path.join(dataDirectory, 'repository');
    const oldRepository = path.join(dataDirectory, `repository.${randomUUID()}.old`);
    await rename(path.join(dataDirectory, 'betrieb.sqlite'), oldDatabase);
    await rename(currentRepository, oldRepository).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error;
    });
    await rename(path.join(unpacked, 'repository'), currentRepository);
    await rename(path.join(unpacked, 'betrieb.sqlite'), path.join(dataDirectory, 'betrieb.sqlite'));
    for (const filename of ['valid-commit', 'oauth-signing-key.json']) {
      await rm(path.join(dataDirectory, filename), { force: true });
      try {
        await rename(path.join(unpacked, filename), path.join(dataDirectory, filename));
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
    }
    await chmod(path.join(dataDirectory, 'betrieb.sqlite'), 0o600);
    await rm(oldDatabase, { force: true });
    await rm(oldRepository, { recursive: true, force: true });
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}
