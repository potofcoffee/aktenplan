import { generateKeyPairSync, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import Provider, { errors } from 'oidc-provider';
import type { Account, Client, ResourceServer } from 'oidc-provider';
import type Database from 'better-sqlite3';
import type { AppConfig } from '../config/env.js';
import { SqliteOidcAdapter } from './oidc-adapter.js';

/** MCP-Fachscopes auf der kanonischen Ressource. */
export const MCP_SCOPES = ['aktenplan.read', 'aktenplan.verwalten'] as const;

/** Separat freizugebender Scope für die Bearbeitung des Lernzentrums. */
export const LERNZENTRUM_SCOPE = 'aktenplan.lernzentrum';

/** Alle für die Discovery veröffentlichten MCP-Scopes. */
export const MCP_RESOURCE_SCOPES = [...MCP_SCOPES, LERNZENTRUM_SCOPE] as const;

/** Ressource des lesenden MCP-Endpunkts und der Ablageverwaltung. */
export function mcpResource(issuer: string): string {
  return `${issuer.replace(/\/$/u, '')}/mcp`;
}

/** Übergangsressource für bestehende Lernzentrum-Freigaben. */
export function lernzentrumResource(issuer: string): string {
  return `${issuer.replace(/\/$/u, '')}/mcp/lernzentrum`;
}

/** Zulässige Ressource-Indikatoren; die Reihenfolge ist stabil. */
export function mcpResources(issuer: string): readonly string[] {
  return [mcpResource(issuer), lernzentrumResource(issuer)];
}

/** Scopes, die für eine bestimmte Ressource über Resource Indicators erteilt werden dürfen. */
export function scopesFuerRessource(issuer: string, resource: string): readonly string[] {
  if (resource === lernzentrumResource(issuer)) return [LERNZENTRUM_SCOPE];
  if (resource === mcpResource(issuer)) return MCP_RESOURCE_SCOPES;
  return [];
}

interface RefreshGrantSource {
  resource?: string | string[] | undefined;
  scopes: ReadonlySet<string>;
}

/** Erteilt Refresh-Tokens nur für Public Clients und tatsächlich freigegebene MCP-Ressourcenscopes. */
export function canIssueMcpRefreshToken(
  client: Pick<Client, 'clientAuthMethod' | 'grantTypeAllowed'> | undefined,
  source: RefreshGrantSource,
  issuer: string,
): boolean {
  if (
    !client ||
    client.clientAuthMethod !== 'none' ||
    !client.grantTypeAllowed('refresh_token') ||
    typeof source.resource !== 'string'
  )
    return false;
  return scopesFuerRessource(issuer, source.resource).some((scope) => source.scopes.has(scope));
}

/** Lädt nur aktive Konten; oidc-provider ruft dies auch vor der Refresh-Ausgabe auf. */
export function findOAuthAccount(
  database: Database.Database,
  accountId: string,
): Promise<Account | undefined> {
  const account = database
    .prepare('SELECT id, display_name FROM users WHERE id=? AND revoked_at IS NULL')
    .get(accountId) as { id: string; display_name: string } | undefined;
  if (!account) return Promise.resolve(undefined);
  return Promise.resolve({
    accountId: account.id,
    claims: () => ({ sub: account.id, name: account.display_name }),
  });
}

/** Prüft alle Authorization-Request-Scopes gegen genau eine bekannte Ressource. */
export function pruefeMcpAutorisierung(
  issuer: string,
  resources: readonly string[],
  rawScope: string | null,
): 'invalid_target' | 'invalid_scope' | null {
  if (resources.length > 1) return 'invalid_target';
  const resource = resources[0] ?? mcpResource(issuer);
  if (!mcpResources(issuer).includes(resource)) return 'invalid_target';
  const requestedScopes = (rawScope ?? '').split(/\s+/u).filter(Boolean);
  const allowed = scopesFuerRessource(issuer, resource);
  return requestedScopes.some((scope) => scope !== 'openid' && !allowed.includes(scope))
    ? 'invalid_scope'
    : null;
}

/** Legt eine Scope-Zuordnung je Ressource an und migriert eindeutig zuordenbare Altfreigaben. */
export function ensureOAuthGrantResourceSchema(database: Database.Database, issuer: string): void {
  database.exec(`
    CREATE TABLE IF NOT EXISTS oauth_grant_resources (
      grant_id TEXT NOT NULL REFERENCES oauth_grants(id) ON DELETE CASCADE,
      resource TEXT NOT NULL,
      scopes TEXT NOT NULL,
      PRIMARY KEY(grant_id, resource)
    );
  `);
  const rows = database.prepare('SELECT id, scopes, resource FROM oauth_grants').all() as Array<{
    id: string;
    scopes: string;
    resource: string;
  }>;
  const insert = database.prepare(
    'INSERT OR IGNORE INTO oauth_grant_resources(grant_id, resource, scopes) VALUES (?, ?, ?)',
  );
  const transaction = database.transaction(() => {
    for (const row of rows) {
      const resources = [...new Set(row.resource.split(/\s+/u).filter(Boolean))];
      const scopes = [...new Set(row.scopes.split(/\s+/u).filter(Boolean))];
      if (
        !resources.length ||
        resources.some((resource) => !mcpResources(issuer).includes(resource))
      )
        continue;
      const associations = resources.map((resource) => ({
        resource,
        // Vor #28 gehörte der Lernzentrum-Scope ausschließlich zur alten
        // Lernzentrum-Audience. Bei migrierten Freigaben bleibt diese Grenze
        // erhalten, auch wenn der Scope nun ebenfalls für /mcp gilt.
        scopes: scopes.filter((scope) =>
          resource === lernzentrumResource(issuer)
            ? scope === LERNZENTRUM_SCOPE
            : scopesFuerRessource(issuer, resource).includes(scope) &&
              !(resources.includes(lernzentrumResource(issuer)) && scope === LERNZENTRUM_SCOPE),
        ),
      }));
      const counts = new Map<string, number>();
      for (const association of associations)
        for (const scope of association.scopes) counts.set(scope, (counts.get(scope) ?? 0) + 1);
      if (scopes.some((scope) => counts.get(scope) !== 1)) continue;
      for (const association of associations)
        insert.run(row.id, association.resource, association.scopes.join(' '));
    }
  });
  transaction();
}

async function loadSigningKey(dataDirectory: string): Promise<Record<string, unknown>> {
  const keyPath = path.join(dataDirectory, 'oauth-signing-key.json');
  await mkdir(dataDirectory, { recursive: true, mode: 0o700 });
  try {
    const data: unknown = JSON.parse(await readFile(keyPath, 'utf8'));
    if (
      typeof data === 'object' &&
      data !== null &&
      'kty' in data &&
      data.kty === 'RSA' &&
      'd' in data
    )
      return data;
    throw new Error('Der persistente OAuth-Signaturschlüssel ist ungültig.');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  const pair = generateKeyPairSync('rsa', { modulusLength: 3072 });
  const jwk = pair.privateKey.export({ format: 'jwk' });
  const signingKey = { ...jwk, kid: randomUUID(), use: 'sig', alg: 'RS256' };
  const temporaryPath = `${keyPath}.${randomUUID()}.tmp`;
  await writeFile(temporaryPath, JSON.stringify(signingKey), { mode: 0o600, flag: 'wx' });
  await rename(temporaryPath, keyPath);
  return signingKey;
}

export async function createOAuthProvider(
  database: Database.Database,
  config: AppConfig,
): Promise<Provider> {
  const issuer = config.APP_URL.replace(/\/$/, '');
  const resource = mcpResource(issuer);
  const signingKey = await loadSigningKey(config.DATA_DIR);
  const options: ConstructorParameters<typeof Provider>[1] = {
    jwks: { keys: [signingKey] },
    adapter: (model) => new SqliteOidcAdapter(database, model),
    cookies: { keys: [config.APP_SECRET] },
    routes: {
      authorization: '/authorize',
      token: '/token',
      registration: '/register',
      revocation: '/revoke',
      jwks: '/jwks',
    },
    interactions: { url: (_ctx, interaction) => `/passkey-interaction/${interaction.uid}` },
    pkce: { required: () => true },
    // oidc-provider nutzt diese Liste auch zur RFC-7591-DCR-Validierung.
    // Die Ressourcenzuordnung bleibt zusätzlich in getResourceServerInfo bindend.
    scopes: ['openid', ...MCP_RESOURCE_SCOPES],
    // ChatGPT registriert Public Clients ohne Scope-Metadatum. Refresh wird erst
    // nach Benutzerzustimmung für einen wirklich erteilten Ressourcenscope ausgegeben.
    issueRefreshToken: (_ctx, client, source) => canIssueMcpRefreshToken(client, source, issuer),
    // Consent-gebundene MCP-Refresh-Tokens überleben die Browser-Sitzung, bleiben
    // aber providerseitig auf 14 Tage begrenzt und bei Public Clients rotiert.
    expiresWithSession: (ctx, source) => !canIssueMcpRefreshToken(ctx.oidc.client, source, issuer),
    rotateRefreshToken: true,
    clientAuthMethods: ['none'],
    features: {
      devInteractions: { enabled: false },
      registration: { enabled: true },
      resourceIndicators: {
        enabled: true,
        defaultResource: () => resource,
        getResourceServerInfo: (_ctx, indicator): ResourceServer => {
          if (!mcpResources(issuer).includes(indicator)) throw new errors.InvalidTarget();
          return {
            scope: scopesFuerRessource(issuer, indicator).join(' '),
            audience: indicator,
            accessTokenTTL: 3600,
          };
        },
      },
      clientCredentials: { enabled: false },
      deviceFlow: { enabled: false },
      introspection: { enabled: false },
      userinfo: { enabled: false },
      clientIdMetadataDocument: { enabled: false },
    },
    findAccount: (_ctx, accountId) => findOAuthAccount(database, accountId),
  };
  const provider = new Provider(issuer, options);
  provider.proxy = config.NODE_ENV === 'production';
  return provider;
}
