import { afterEach, describe, expect, it } from 'vitest';
import {
  LERNZENTRUM_SCOPE,
  MCP_RESOURCE_SCOPES,
  canIssueMcpRefreshToken,
  findOAuthAccount,
  ensureOAuthGrantResourceSchema,
  lernzentrumResource,
  mcpResource,
  mcpResources,
  pruefeMcpAutorisierung,
  scopesFuerRessource,
} from '../../src/security/oauth-provider.js';
import { benutzer, lernUmgebung, type TestUmgebung } from '../learning-support.js';

const umgebungen: TestUmgebung[] = [];
afterEach(async () => {
  await Promise.all(umgebungen.splice(0).map((umgebung) => umgebung.aufraeumen()));
});

describe('OAuth-Ressourcen und Scopes', () => {
  const issuer = 'https://aktenplan.example';

  it('ordnet alle drei Fachscopes der kanonischen MCP-Ressource zu', () => {
    expect(MCP_RESOURCE_SCOPES).toContain(LERNZENTRUM_SCOPE);
    expect(scopesFuerRessource(issuer, mcpResource(issuer))).toEqual([
      'aktenplan.read',
      'aktenplan.verwalten',
      LERNZENTRUM_SCOPE,
    ]);
    expect(scopesFuerRessource(issuer, lernzentrumResource(issuer))).toEqual([LERNZENTRUM_SCOPE]);
    expect(scopesFuerRessource(issuer, `${issuer}/unknown`)).toEqual([]);
  });

  it('bildet Ressourcen unabhängig von einem abschließenden Schrägstrich', () => {
    expect(mcpResources(`${issuer}/`)).toEqual([`${issuer}/mcp`, `${issuer}/mcp/lernzentrum`]);
    expect(lernzentrumResource(`${issuer}/`)).toBe(`${issuer}/mcp/lernzentrum`);
  });

  it('weist unbekannte Ressourcen, Mehrfachressourcen und Scope-Kreuzungen zurück', () => {
    expect(
      pruefeMcpAutorisierung(
        issuer,
        [mcpResource(issuer), lernzentrumResource(issuer)],
        'aktenplan.read',
      ),
    ).toBe('invalid_target');
    expect(
      pruefeMcpAutorisierung(issuer, [`${issuer}/mcp/verwaltung`], 'aktenplan.verwalten'),
    ).toBe('invalid_target');
    expect(
      pruefeMcpAutorisierung(issuer, [mcpResource(issuer)], 'aktenplan.lernzentrum'),
    ).toBeNull();
    expect(
      pruefeMcpAutorisierung(
        issuer,
        [mcpResource(issuer)],
        'aktenplan.read aktenplan.verwalten aktenplan.lernzentrum',
      ),
    ).toBeNull();
    expect(pruefeMcpAutorisierung(issuer, [mcpResource(issuer)], 'aktenplan.read erfunden')).toBe(
      'invalid_scope',
    );
    expect(
      pruefeMcpAutorisierung(issuer, [lernzentrumResource(issuer)], 'aktenplan.lernzentrum'),
    ).toBeNull();
  });

  it('erteilt Refresh-Tokens nur für öffentliche Clients mit tatsächlich freigegebenen Ressourcenscopes', () => {
    const publicClient = {
      clientAuthMethod: 'none',
      grantTypeAllowed: (grant: string): boolean => grant === 'refresh_token',
    };
    const scopeSource = (
      resource: string,
      scopes: string[],
    ): { resource: string; scopes: Set<string> } => ({
      resource,
      scopes: new Set(scopes),
    });

    expect(
      canIssueMcpRefreshToken(
        publicClient,
        scopeSource(mcpResource(issuer), ['openid', 'aktenplan.read']),
        issuer,
      ),
    ).toBe(true);
    expect(
      canIssueMcpRefreshToken(publicClient, scopeSource(mcpResource(issuer), ['openid']), issuer),
    ).toBe(false);
    expect(
      canIssueMcpRefreshToken(
        publicClient,
        scopeSource(mcpResource(issuer), ['aktenplan.unbekannt']),
        issuer,
      ),
    ).toBe(false);
    expect(
      canIssueMcpRefreshToken(
        {
          ...publicClient,
          clientAuthMethod: 'client_secret_post',
        },
        scopeSource(mcpResource(issuer), ['aktenplan.read']),
        issuer,
      ),
    ).toBe(false);
    expect(
      canIssueMcpRefreshToken(
        {
          ...publicClient,
          grantTypeAllowed: () => false,
        },
        scopeSource(mcpResource(issuer), ['aktenplan.read']),
        issuer,
      ),
    ).toBe(false);
    expect(
      canIssueMcpRefreshToken(
        publicClient,
        scopeSource(lernzentrumResource(issuer), [LERNZENTRUM_SCOPE]),
        issuer,
      ),
    ).toBe(true);
    expect(
      canIssueMcpRefreshToken(
        publicClient,
        scopeSource(lernzentrumResource(issuer), ['aktenplan.read']),
        issuer,
      ),
    ).toBe(false);
  });

  it('findAccount liefert beim Refresh widerrufene Benutzer nicht mehr aus', async () => {
    const env = await lernUmgebung();
    umgebungen.push(env);
    benutzer(env.database, 'oauth-active');

    await expect(findOAuthAccount(env.database, 'oauth-active')).resolves.toMatchObject({
      accountId: 'oauth-active',
    });
    env.database
      .prepare('UPDATE users SET revoked_at=? WHERE id=?')
      .run(new Date().toISOString(), 'oauth-active');
    await expect(findOAuthAccount(env.database, 'oauth-active')).resolves.toBeUndefined();
  });

  it('migriert Altfreigaben mit eindeutig passenden Scopes pro Ressource', async () => {
    const env = await lernUmgebung();
    umgebungen.push(env);
    benutzer(env.database, 'oauth-user');
    env.database
      .prepare(
        'INSERT INTO oauth_grants(id, user_id, client_id, scopes, resource, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      )
      .run(
        'multi-resource',
        'oauth-user',
        'client',
        `aktenplan.read ${LERNZENTRUM_SCOPE}`,
        `${mcpResource(issuer)} ${lernzentrumResource(issuer)}`,
        new Date().toISOString(),
      );

    ensureOAuthGrantResourceSchema(env.database, issuer);

    expect(
      env.database
        .prepare(
          'SELECT resource, scopes FROM oauth_grant_resources WHERE grant_id=? ORDER BY resource',
        )
        .all('multi-resource'),
    ).toEqual([
      { resource: mcpResource(issuer), scopes: 'aktenplan.read' },
      { resource: lernzentrumResource(issuer), scopes: LERNZENTRUM_SCOPE },
    ]);
  });

  it('migriert keine Altfreigabe mit einem Scope für die falsche Ressource', async () => {
    const env = await lernUmgebung();
    umgebungen.push(env);
    benutzer(env.database, 'oauth-user');
    env.database
      .prepare(
        'INSERT INTO oauth_grants(id, user_id, client_id, scopes, resource, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      )
      .run(
        'cross-resource',
        'oauth-user',
        'client',
        'aktenplan.read',
        lernzentrumResource(issuer),
        new Date().toISOString(),
      );

    ensureOAuthGrantResourceSchema(env.database, issuer);

    expect(
      env.database
        .prepare('SELECT resource, scopes FROM oauth_grant_resources WHERE grant_id=?')
        .all('cross-resource'),
    ).toEqual([]);
  });

  it('migriert eine bestehende Lernzentrum-Freigabe ausschließlich in die alte Audience', async () => {
    const env = await lernUmgebung();
    umgebungen.push(env);
    benutzer(env.database, 'oauth-user');
    env.database
      .prepare(
        'INSERT INTO oauth_grants(id, user_id, client_id, scopes, resource, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      )
      .run(
        'legacy-learning',
        'oauth-user',
        'client',
        LERNZENTRUM_SCOPE,
        lernzentrumResource(issuer),
        new Date().toISOString(),
      );

    ensureOAuthGrantResourceSchema(env.database, issuer);

    expect(
      env.database
        .prepare('SELECT resource, scopes FROM oauth_grant_resources WHERE grant_id=?')
        .all('legacy-learning'),
    ).toEqual([{ resource: lernzentrumResource(issuer), scopes: LERNZENTRUM_SCOPE }]);
  });
});
