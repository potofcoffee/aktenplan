import { generateKeyPairSync, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import Provider, { errors } from 'oidc-provider';
import type { Account, ResourceServer } from 'oidc-provider';
import type Database from 'better-sqlite3';
import type { AppConfig } from '../config/env.js';
import { SqliteOidcAdapter } from './oidc-adapter.js';

/** Scope für den lesenden MCP-Zugriff und die Ablageverwaltung auf der Hauptressource. */
export const MCP_SCOPES = ['aktenplan.read', 'aktenplan.verwalten'] as const;

/** Separat freizugebender Scope für die Bearbeitung des Lernzentrums. */
export const LERNZENTRUM_SCOPE = 'aktenplan.lernzentrum';

/** Alle für die Discovery veröffentlichten MCP-Scopes. */
export const MCP_RESOURCE_SCOPES = [...MCP_SCOPES, LERNZENTRUM_SCOPE] as const;

/** Ressource des lesenden MCP-Endpunkts und der Ablageverwaltung. */
export function mcpResource(issuer: string): string {
  return `${issuer.replace(/\/$/u, '')}/mcp`;
}

/** Eigene Ressource des Lernzentrum-MCP-Endpunkts. */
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
  if (resource === mcpResource(issuer)) return MCP_SCOPES;
  return [];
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
    scopes: ['openid'],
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
    findAccount: (_ctx, accountId): Promise<Account | undefined> => {
      const account = database
        .prepare('SELECT id, display_name FROM users WHERE id=? AND revoked_at IS NULL')
        .get(accountId) as { id: string; display_name: string } | undefined;
      if (!account) return Promise.resolve(undefined);
      return Promise.resolve({
        accountId: account.id,
        claims: () => ({ sub: account.id, name: account.display_name }),
      });
    },
  };
  const provider = new Provider(issuer, options);
  provider.proxy = config.NODE_ENV === 'production';
  return provider;
}
