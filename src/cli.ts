import { config } from './config/env.js';
import path from 'node:path';
import { DataRepository } from './data/git.js';
import { createInvitation } from './security/auth.js';
import { openDatabase } from './security/database.js';
import { revokeOAuthGrantArtifacts } from './security/oidc-adapter.js';
import { withSyncLock } from './security/sync-lock.js';
import { createEncryptedBackup, restoreEncryptedBackup } from './ops/backup.js';
import { createSignedExportSignature } from './security/signed-export.js';
import { removeOAuthClient, removeOAuthClientsByName } from './security/oidc-adapter.js';

const [command, ...args] = process.argv.slice(2);
if (command === 'signed-url') {
  const url = new URL('/aktenplan.yaml', config.APP_URL);
  url.searchParams.set('signature', createSignedExportSignature(config.APP_SECRET));
  await new Promise<void>((resolve, reject) => {
    process.stdout.write(`${url.toString()}\n`, (error) => (error ? reject(error) : resolve()));
  });
  process.exit(0);
}
const database = await openDatabase(config.DATA_DIR);
let databaseOpen = true;

try {
  switch (command) {
    case 'invite': {
      const accountCount = (
        database.prepare('SELECT count(*) AS count FROM users').get() as { count: number }
      ).count;
      const token = createInvitation(
        database,
        config.APP_SECRET,
        args.includes('--admin') || accountCount === 0,
      );
      process.stdout.write(`${config.APP_URL}/einladung?token=${encodeURIComponent(token)}\n`);
      break;
    }
    case 'oauth-client-remove': {
      const clientId = args[0];
      if (args.length !== 1 || !clientId)
        throw new Error('Benutzung: ./aktenplan prod oauth-client-remove CLIENT-ID');
      const removed = await removeOAuthClient(database, clientId);
      process.stdout.write(
        removed ? 'OAuth-Client entfernt.\n' : 'OAuth-Client war nicht vorhanden.\n',
      );
      break;
    }
    case 'oauth-diagnostics-cleanup': {
      if (args.length !== 0)
        throw new Error('Benutzung: ./aktenplan prod oauth-diagnostics-cleanup');
      const count = await removeOAuthClientsByName(database, 'Issue 27 Live Diagnostic');
      process.stdout.write(`Diagnoseclients entfernt: ${count}.\n`);
      break;
    }
    case 'users': {
      const grantIndex = args.indexOf('--grant-admin');
      if (grantIndex >= 0) {
        const userId = args[grantIndex + 1];
        if (!userId) throw new Error('Benutzung: ./aktenplan users --grant-admin BENUTZER-ID');
        const result = database
          .prepare('UPDATE users SET is_admin = 1 WHERE id = ? AND revoked_at IS NULL')
          .run(userId);
        if (result.changes === 0) throw new Error('Benutzerkonto nicht gefunden oder widerrufen.');
        process.stdout.write('Administratorrecht vergeben.\n');
        break;
      }
      const revokeIndex = args.indexOf('--revoke');
      if (revokeIndex >= 0) {
        const userId = args[revokeIndex + 1];
        if (!userId) throw new Error('Benutzung: ./aktenplan users --revoke BENUTZER-ID');
        const revoked = database.transaction(() => {
          const revokedAt = new Date().toISOString();
          const result = database
            .prepare('UPDATE users SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL')
            .run(revokedAt, userId);
          if (result.changes === 0) return false;
          database.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId);
          const grants = database
            .prepare('SELECT id FROM oauth_grants WHERE user_id=?')
            .all(userId) as Array<{ id: string }>;
          database
            .prepare(
              'UPDATE oauth_grants SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL',
            )
            .run(revokedAt, userId);
          for (const grant of grants) revokeOAuthGrantArtifacts(database, grant.id);
          return true;
        })();
        if (!revoked) throw new Error('Benutzerkonto nicht gefunden oder bereits widerrufen.');
        process.stdout.write('Benutzerkonto und Autorisierungen widerrufen.\n');
      } else {
        const users = database
          .prepare(
            'SELECT id, display_name, is_admin, created_at, revoked_at FROM users ORDER BY created_at',
          )
          .all() as Array<{
          id: string;
          display_name: string;
          is_admin: number;
          created_at: string;
          revoked_at: string | null;
        }>;
        for (const user of users)
          process.stdout.write(
            `${user.id}\t${user.display_name}\t${user.is_admin ? 'Administrator' : 'Benutzer'}\t${user.revoked_at ? 'widerrufen' : 'aktiv'}\t${user.created_at}\n`,
          );
      }
      break;
    }
    case 'sync': {
      const repository = new DataRepository(config);
      await withSyncLock(database, () => repository.initialize());
      process.stdout.write(
        `Gültigen Datenstand ${repository.snapshot?.commit ?? 'unbekannt'} aktiviert.\n`,
      );
      break;
    }
    case 'backup': {
      if (!config.AKTENPLAN_BACKUP_RECIPIENT)
        throw new Error(
          'AKTENPLAN_BACKUP_RECIPIENT muss mit dem öffentlichen age-Schlüssel gesetzt sein.',
        );
      const nameIndex = args.indexOf('--name');
      const name = nameIndex >= 0 ? args[nameIndex + 1] : undefined;
      if (nameIndex >= 0 && !name)
        throw new Error('Benutzung: ./aktenplan backup [--name NAME.tar.gz.age]');
      const archive = await createEncryptedBackup(
        config.DATA_DIR,
        database,
        config.AKTENPLAN_BACKUP_RECIPIENT,
        name,
      );
      process.stdout.write(`Verschlüsseltes Backup erstellt: ${path.basename(archive)}\n`);
      break;
    }
    case 'restore': {
      const name = args[0];
      if (!name)
        throw new Error(
          'Benutzung: ./aktenplan restore NAME.tar.gz.age (Anwendung muss gestoppt sein)',
        );
      database.close();
      databaseOpen = false;
      await restoreEncryptedBackup(
        config.DATA_DIR,
        config.AKTENPLAN_BACKUP_IDENTITY_FILE,
        name,
        () => undefined,
      );
      process.stdout.write('Backup wiederhergestellt. Anwendung kann wieder gestartet werden.\n');
      break;
    }
    default:
      throw new Error('Benutzung: ./aktenplan {signed-url|sync|invite|users|backup|restore}');
  }
} catch (error) {
  process.stderr.write(`${error instanceof Error ? error.message : 'Befehl fehlgeschlagen'}\n`);
  process.exitCode = 1;
} finally {
  if (databaseOpen) database.close();
}
