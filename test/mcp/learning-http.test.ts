import { createHash } from 'node:crypto';
import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import formbody from '@fastify/formbody';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { registerLearningRoutes } from '../../src/learning/routes.js';
import { registerMcpHttp } from '../../src/mcp/http.js';
import { LERNZENTRUM_SCOPE, lernzentrumResource } from '../../src/security/oauth-provider.js';
import type Provider from 'oidc-provider';
import {
  beobachte,
  benutzer,
  lernUmgebung,
  vorschlag,
  type TestUmgebung,
} from '../learning-support.js';

const publishMock = vi.hoisted(() => vi.fn());
vi.mock('../../src/learning/publisher.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/learning/publisher.js')>();
  return { ...actual, publishLearningChange: publishMock };
});

const umgebungen: TestUmgebung[] = [];
const apps: Array<{ close(): Promise<unknown> }> = [];
afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()));
  await Promise.all(umgebungen.splice(0).map((umgebung) => umgebung.aufraeumen()));
  publishMock.mockReset();
});

interface AntwortDaten {
  readonly result?: {
    readonly content?: Array<{ readonly text?: string }>;
    readonly tools?: Array<{ readonly name: string }>;
  };
  readonly error?: { readonly code?: number; readonly message?: string };
}

interface RufErgebnis {
  readonly status: number;
  readonly daten: AntwortDaten;
  readonly fachdaten: Record<string, unknown>;
}

interface TestAufbau {
  readonly env: TestUmgebung;
  readonly app: Fastify.FastifyInstance;
  readonly token: string;
  readonly rufen: (
    name: string,
    argumente: Record<string, unknown>,
    token?: string,
  ) => Promise<RufErgebnis>;
}

async function aufbau(
  optionen: {
    readonly scopes?: string;
    readonly audience?: string;
    readonly grantResource?: string;
    readonly userId?: string;
    readonly userIsAdmin?: boolean;
    readonly gesperrt?: boolean;
    readonly lernenAktiv?: boolean;
    readonly ablageAktiv?: boolean;
  } = {},
): Promise<TestAufbau> {
  const env = await lernUmgebung({
    ...(optionen.lernenAktiv === false ? { CLASSIFIER_LEARNING_ENABLED: false } : {}),
    ...(optionen.ablageAktiv ? { ABLAGE_ENABLED: true, ABLAGE_MCP_SCHREIBEN: true } : {}),
  });
  umgebungen.push(env);
  const userId = optionen.userId ?? 'editor';
  benutzer(env.database, userId, optionen.userIsAdmin === false ? 0 : 1);
  const resource = optionen.grantResource ?? lernzentrumResource(env.config.APP_URL);
  const token = 'synthetischer-oauth-token';
  const grantId = 'synthetische-freigabe';
  env.database
    .prepare(
      `INSERT INTO oauth_grants(id, user_id, client_id, scopes, resource, created_at, revoked_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      grantId,
      userId,
      'synthetischer-client',
      optionen.scopes ?? LERNZENTRUM_SCOPE,
      resource,
      new Date().toISOString(),
      optionen.gesperrt ? new Date().toISOString() : null,
    );
  const tokenDaten = {
    isExpired: false,
    aud: optionen.audience ?? resource,
    scope: optionen.scopes ?? LERNZENTRUM_SCOPE,
    grantId,
    accountId: userId,
    clientId: 'synthetischer-client',
    client: { clientId: 'synthetischer-client' },
    exp: Math.floor(Date.now() / 1000) + 3600,
    remainingTTL: 3600,
  };
  const provider = {
    AccessToken: {
      find: (candidate: string) => Promise.resolve(candidate === token ? tokenDaten : undefined),
    },
    Client: {
      find: (candidate: string) =>
        Promise.resolve(candidate === 'synthetischer-client' ? { clientId: candidate } : undefined),
    },
  } as unknown as Provider;
  const app = Fastify({ logger: false });
  await app.register(cookie);
  await app.register(formbody);
  registerLearningRoutes(app, env.database, env.config, () => env.plan);
  registerMcpHttp(app, env.database, env.config, () => env.plan, provider);
  await app.ready();
  apps.push(app);
  return {
    env,
    app,
    token,
    rufen: async (
      name: string,
      argumente: Record<string, unknown>,
      ersatzToken = token,
    ): Promise<RufErgebnis> => {
      const response = await app.inject({
        method: 'POST',
        url: '/mcp/lernzentrum',
        headers: {
          authorization: `Bearer ${ersatzToken}`,
          accept: 'application/json, text/event-stream',
          'content-type': 'application/json',
        },
        payload: {
          jsonrpc: '2.0',
          id: 17,
          method: 'tools/call',
          params: { name, arguments: argumente },
        },
      });
      const daten = extrahiere(response.body);
      const text = daten.result?.content?.[0]?.text;
      let fachdaten: Record<string, unknown> = {};
      try {
        fachdaten = text ? (JSON.parse(text) as Record<string, unknown>) : {};
      } catch {
        fachdaten = {};
      }
      return { status: response.statusCode, daten, fachdaten };
    },
  };
}

function extrahiere(body: string): AntwortDaten {
  const kandidaten = body
    .split('\n')
    .filter((zeile) => zeile.startsWith('data: '))
    .map((zeile) => zeile.slice(6).trim())
    .filter((zeile) => zeile.length > 0 && zeile !== '[DONE]');
  for (let index = kandidaten.length - 1; index >= 0; index -= 1) {
    try {
      return JSON.parse(kandidaten[index] ?? '') as AntwortDaten;
    } catch {
      // nächster Kandidat
    }
  }
  try {
    return JSON.parse(body) as AntwortDaten;
  } catch {
    return {};
  }
}

describe('Lernzentrum über echte MCP-Aufrufe', () => {
  it('fragt am kanonischen Endpunkt nur aktivierte Fachscopes an', async () => {
    const alleAktiv = await aufbau({ ablageAktiv: true });
    const alleScopes = await alleAktiv.app.inject({ method: 'POST', url: '/mcp' });
    expect(alleScopes.statusCode).toBe(401);
    expect(alleScopes.headers['www-authenticate']).toContain(
      'scope="aktenplan.read aktenplan.verwalten aktenplan.lernzentrum"',
    );

    const ohneLernzentrum = await aufbau({ lernenAktiv: false, ablageAktiv: true });
    const verwaltung = await ohneLernzentrum.app.inject({ method: 'POST', url: '/mcp' });
    expect(verwaltung.headers['www-authenticate']).toContain(
      'scope="aktenplan.read aktenplan.verwalten"',
    );

    const ohneOptionaleFunktionen = await aufbau({ lernenAktiv: false });
    const lesen = await ohneOptionaleFunktionen.app.inject({ method: 'POST', url: '/mcp' });
    expect(lesen.headers['www-authenticate']).toContain('scope="aktenplan.read"');
  });

  it('nennt alle aktivierten Fachscopes auch bei ungültigem Token am kanonischen Endpunkt', async () => {
    const test = await aufbau({ ablageAktiv: true });
    const antwort = await test.app.inject({
      method: 'POST',
      url: '/mcp',
      headers: {
        authorization: 'Bearer unbekanntes-token',
        accept: 'application/json, text/event-stream',
        'content-type': 'application/json',
      },
      payload: { jsonrpc: '2.0', id: 6, method: 'tools/list', params: {} },
    });
    expect(antwort.statusCode).toBe(401);
    expect(antwort.headers['www-authenticate']).toContain('error="invalid_token"');
    expect(antwort.headers['www-authenticate']).toContain(
      'scope="aktenplan.read aktenplan.verwalten aktenplan.lernzentrum"',
    );
  });

  it('blockiert lesende MCP-Werkzeuge nicht wegen eines Lernzentrum-Scopes ohne passende Rolle', async () => {
    const test = await aufbau({
      scopes: `aktenplan.read ${LERNZENTRUM_SCOPE}`,
      audience: 'https://aktenplan.example/mcp',
      grantResource: 'https://aktenplan.example/mcp',
      userId: 'leser',
      userIsAdmin: false,
    });
    const antwort = await test.app.inject({
      method: 'POST',
      url: '/mcp',
      headers: {
        authorization: `Bearer ${test.token}`,
        accept: 'application/json, text/event-stream',
        'content-type': 'application/json',
      },
      payload: { jsonrpc: '2.0', id: 5, method: 'tools/list', params: {} },
    });
    expect(antwort.statusCode).toBe(200);
    const werkzeuge =
      extrahiere(antwort.body).result?.tools?.map((werkzeug) => werkzeug.name) ?? [];
    expect(werkzeuge).toContain('search_aktenplan');
    expect(werkzeuge).not.toContain('lernvorschlaege_auflisten');
  });

  it('liefert bei fehlendem Bearer-Header eine OAuth-Challenge vor dem Content-Type-Parser', async () => {
    const test = await aufbau();
    const response = await test.app.inject({
      method: 'POST',
      url: '/mcp/lernzentrum?secret=must-not-be-logged',
      headers: { 'content-type': 'text/plain' },
      payload: 'not-json',
    });
    expect(response.statusCode).toBe(401);
    expect(response.headers['www-authenticate']).toContain('resource_metadata=');
    expect(response.headers['www-authenticate']).toContain(LERNZENTRUM_SCOPE);
  });

  it('weist mit gültigem Token einen nicht unterstützten MCP-Content-Type weiter zurück', async () => {
    const test = await aufbau({
      scopes: 'aktenplan.read',
      audience: 'https://aktenplan.example/mcp',
      grantResource: 'https://aktenplan.example/mcp',
    });
    const response = await test.app.inject({
      method: 'POST',
      url: '/mcp',
      headers: {
        authorization: `Bearer ${test.token}`,
        'content-type': 'text/plain',
      },
      payload: 'not-json',
    });
    expect(response.statusCode).toBe(415);
  });

  it('führt den vollständigen Ablauf mit Konfliktentscheidung und einem Sammelcommit aus', async () => {
    const test = await aufbau();
    const { env, app, rufen } = test;
    publishMock.mockResolvedValue('c'.repeat(40));

    const werkzeuge = extrahiere(
      (
        await app.inject({
          method: 'POST',
          url: '/mcp/lernzentrum',
          headers: {
            authorization: `Bearer ${test.token}`,
            accept: 'application/json, text/event-stream',
            'content-type': 'application/json',
          },
          payload: { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} },
        })
      ).body,
    );
    const namen = (werkzeuge.result as { tools?: Array<{ name: string }> } | undefined)?.tools?.map(
      (tool) => tool.name,
    );
    expect(namen).toEqual([
      'lernvorschlaege_auflisten',
      'lernvorschlag_details',
      'lernvorschlag_bearbeiten',
      'lernvorschlaege_entscheiden',
      'lernkonflikt_aufloesen',
      'lernvorschlaege_vorschau',
      'lernvorschlaege_uebernehmen',
    ]);

    const a = vorschlag(env.store, 'Stromtarif', 'A11');
    const b = vorschlag(env.store, 'Stromtarif', 'A11.1');
    beobachte(env.store, 'Stromtarif', 'A11', 3);
    beobachte(env.store, 'Stromtarif', 'A11.1', 3);

    const liste = await rufen('lernvorschlaege_auflisten', { konflikt: true, limit: 10 });
    expect(liste.status).toBe(200);
    expect(liste.fachdaten['gesamt']).toBe(2);
    expect(
      (liste.fachdaten['eintraege'] as Array<{ id: string }>).map((eintrag) => eintrag.id),
    ).toEqual(expect.arrayContaining([a, b]));

    const details = await rufen('lernvorschlag_details', { id: b });
    const version = details.fachdaten['version'] as string;
    expect(details.fachdaten['freigabefaehig']).toBe(false);
    expect(JSON.stringify(details.fachdaten)).toContain('A11');
    expect(JSON.stringify(details.fachdaten)).not.toContain('Passwort');

    const entscheidung = await rufen('lernkonflikt_aufloesen', {
      id: b,
      ziel: 'A11.1',
      begruendung: 'Alternative durch drei unabhängige Belege gestützt.',
      erwarteteVersion: version,
    });
    expect(entscheidung.fachdaten['ok']).toBe(true);
    expect(entscheidung.fachdaten['freigabefaehig']).toBe(true);
    expect(publishMock).not.toHaveBeenCalled();

    const neuLesen = await rufen('lernvorschlag_details', { id: b });
    expect(neuLesen.fachdaten['status']).toBe('offen');
    expect(neuLesen.fachdaten['freigabefaehig']).toBe(true);

    const zweiter = vorschlag(env.store, 'Wärmepumpe', 'A11.1');
    beobachte(env.store, 'Wärmepumpe', 'A11.1', 3);
    env.database
      .prepare(`INSERT INTO sync_jobs(delivery_id, requested_at, status) VALUES (?, ?, 'done')`)
      .run('synthetische-lieferung', new Date().toISOString());

    const vorschau = await rufen('lernvorschlaege_vorschau', { ids: [b, zweiter] });
    expect(vorschau.fachdaten['freigabefaehig']).toBe(true);
    expect(vorschau.fachdaten['aenderungen'] as unknown[]).toHaveLength(2);
    expect(publishMock).not.toHaveBeenCalled();

    const uebernahme = await rufen('lernvorschlaege_uebernehmen', {
      ids: [b, zweiter],
      begruendung: 'Beide Vorschläge geprüft.',
    });
    expect(uebernahme.fachdaten['commitSha']).toBe('c'.repeat(40));
    expect(publishMock).toHaveBeenCalledTimes(1);
    const sync = uebernahme.fachdaten['sync'] as {
      letzterAbgleich: { status: string };
    };
    expect(sync.letzterAbgleich.status).toBe('done');
    expect((uebernahme.fachdaten['aktiverSnapshot'] as { commit: string }).commit).toBe(
      'snapshot-c1',
    );

    const sessionToken = 's'.repeat(43);
    env.database
      .prepare('INSERT INTO sessions(id_hash, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)')
      .run(
        createHash('sha256').update(sessionToken).digest('hex'),
        'editor',
        new Date(Date.now() + 60_000).toISOString(),
        new Date().toISOString(),
      );
    const ui = await app.inject({
      method: 'GET',
      url: '/lernzentrum',
      cookies: { aktenplan_session: sessionToken },
    });
    expect(ui.statusCode).toBe(200);
    expect(ui.body).toContain('c'.repeat(40));
    expect(ui.body).toContain('angenommen');

    const wiederholung = await rufen('lernvorschlaege_uebernehmen', {
      ids: [b, zweiter],
      begruendung: 'Wiederholung',
    });
    expect(wiederholung.fachdaten['wiederholung']).toBe(true);
    expect(publishMock).toHaveBeenCalledTimes(1);
  });

  it('stellt Lernzentrum-Werkzeuge am kanonischen /mcp mit kombinierter Freigabe bereit', async () => {
    const scopes = `aktenplan.read ${LERNZENTRUM_SCOPE}`;
    const test = await aufbau({
      scopes,
      audience: 'https://aktenplan.example/mcp',
      grantResource: 'https://aktenplan.example/mcp',
    });
    const response = await test.app.inject({
      method: 'POST',
      url: '/mcp',
      headers: {
        authorization: `Bearer ${test.token}`,
        accept: 'application/json, text/event-stream',
        'content-type': 'application/json',
      },
      payload: { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} },
    });
    expect(response.statusCode).toBe(200);
    const names = extrahiere(response.body).result?.tools?.map(({ name }) => name) ?? [];
    expect(names).toContain('search_aktenplan');
    expect(names).toContain('lernvorschlaege_auflisten');
    expect(names).not.toContain('auftrag_anlegen');
  });

  it('filtert kanonische Werkzeuge unabhängig für jede Scope-Kombination', async () => {
    const matrix = [
      {
        scopes: 'aktenplan.read aktenplan.verwalten',
        erlaubt: ['search_aktenplan', 'auftrag_anlegen'],
        gesperrt: ['lernvorschlaege_auflisten'],
      },
      {
        scopes: `aktenplan.read ${LERNZENTRUM_SCOPE}`,
        erlaubt: ['search_aktenplan', 'lernvorschlaege_auflisten'],
        gesperrt: ['auftrag_anlegen'],
      },
      {
        scopes: `aktenplan.verwalten ${LERNZENTRUM_SCOPE}`,
        erlaubt: ['auftrag_anlegen', 'lernvorschlaege_auflisten'],
        gesperrt: ['search_aktenplan'],
      },
    ];
    for (const [index, fall] of matrix.entries()) {
      const test = await aufbau({
        scopes: fall.scopes,
        audience: 'https://aktenplan.example/mcp',
        grantResource: 'https://aktenplan.example/mcp',
        ablageAktiv: true,
      });
      const response = await test.app.inject({
        method: 'POST',
        url: '/mcp',
        headers: {
          authorization: `Bearer ${test.token}`,
          accept: 'application/json, text/event-stream',
          'content-type': 'application/json',
        },
        payload: { jsonrpc: '2.0', id: index + 1, method: 'tools/list', params: {} },
      });
      expect(response.statusCode).toBe(200);
      const names = extrahiere(response.body).result?.tools?.map(({ name }) => name) ?? [];
      for (const name of fall.erlaubt) expect(names).toContain(name);
      for (const name of fall.gesperrt) expect(names).not.toContain(name);
    }
  });

  it('verweigert fremde Scopes als ungültiges Token und fehlende Rechte mit 403', async () => {
    const read = await aufbau({ scopes: 'aktenplan.read' });
    const readAntwort = await read.rufen('lernvorschlaege_auflisten', {});
    expect(readAntwort.status).toBe(401);
    const verwaltung = await aufbau({ scopes: 'aktenplan.verwalten' });
    expect((await verwaltung.rufen('lernvorschlaege_auflisten', {})).status).toBe(401);
    const unzureichend = await aufbau({ scopes: '' });
    expect((await unzureichend.rufen('lernvorschlaege_auflisten', {})).status).toBe(403);
  });

  it('verweigert Token mit falscher Audience und widerrufene Freigaben', async () => {
    const falsch = await aufbau({ audience: 'https://aktenplan.example/mcp' });
    expect((await falsch.rufen('lernvorschlaege_auflisten', {})).status).toBe(401);
    const widerruf = await aufbau({ gesperrt: true });
    expect((await widerruf.rufen('lernvorschlaege_auflisten', {})).status).toBe(401);
  });

  it('verweigert Konten ohne Admin- oder Bearbeiterrolle', async () => {
    const test = await aufbauMitLeser();
    const antwort = await test.rufen('lernvorschlaege_auflisten', {});
    expect(antwort.status).toBe(403);
  });

  it('liefert bei deaktiviertem Lernzentrum nichts über MCP aus', async () => {
    const test = await aufbau({ lernenAktiv: false });
    const antwort = await test.rufen('lernvorschlaege_auflisten', {});
    expect(antwort.status).toBe(404);
  });

  it('veröffentlicht die eigene Resource und den Scope in der Discovery', async () => {
    const test = await aufbau();
    const resource = await test.app.inject({
      method: 'GET',
      url: '/.well-known/oauth-protected-resource/mcp/lernzentrum',
    });
    expect(resource.statusCode).toBe(200);
    expect(resource.json()).toMatchObject({
      resource: lernzentrumResource(test.env.config.APP_URL),
      scopes_supported: [LERNZENTRUM_SCOPE],
    });
    const server = await test.app.inject({
      method: 'GET',
      url: '/.well-known/oauth-authorization-server',
    });
    expect(server.json<Record<string, unknown>>()['scopes_supported']).toContain(LERNZENTRUM_SCOPE);
    const haupt = await test.app.inject({
      method: 'GET',
      url: '/.well-known/oauth-protected-resource/mcp',
    });
    expect(hauptScopes(haupt.json<Record<string, unknown>>()['scopes_supported'])).toContain(
      LERNZENTRUM_SCOPE,
    );
    const legacy = await test.app.inject({
      method: 'GET',
      url: '/.well-known/oauth-protected-resource/mcp-lernzentrum',
    });
    expect(legacy.json()).toEqual(resource.json());
  });

  it('antwortet ohne Token mit einer RFC-6750-Challenge ohne invalid_token', async () => {
    const test = await aufbau();
    const antwort = await test.app.inject({ method: 'POST', url: '/mcp/lernzentrum' });
    expect(antwort.statusCode).toBe(401);
    expect(antwort.headers['www-authenticate']).toContain(
      'resource_metadata="https://aktenplan.example/.well-known/oauth-protected-resource/mcp/lernzentrum"',
    );
    expect(antwort.headers['www-authenticate']).toContain(`scope="${LERNZENTRUM_SCOPE}"`);
    expect(antwort.headers['www-authenticate']).not.toContain('error=');
  });

  it('bewirbt die Verwaltungs-URL als gemeinsame /mcp-Ressource', async () => {
    const test = await aufbau();
    const antwort = await test.app.inject({
      method: 'GET',
      url: '/.well-known/oauth-protected-resource/mcp-verwaltung',
    });
    expect(antwort.statusCode).toBe(200);
    expect(antwort.json()).toMatchObject({
      resource: 'https://aktenplan.example/mcp',
      scopes_supported: ['aktenplan.verwalten'],
    });
  });

  it('erkennt eine Freigabe mit mehreren Ressourcen ohne Verlust bestehender Tokens', async () => {
    const test = await aufbau();
    const resource = lernzentrumResource(test.env.config.APP_URL);
    test.env.database
      .prepare('UPDATE oauth_grants SET resource=? WHERE id=?')
      .run(`https://aktenplan.example/mcp ${resource}`, 'synthetische-freigabe');
    const antwort = await test.rufen('lernvorschlaege_auflisten', {});
    expect(antwort.status).toBe(200);
    expect(antwort.fachdaten['ok']).toBe(true);
  });

  it('lässt den bestehenden lesenden MCP-Endpunkt unverändert', async () => {
    const test = await aufbau();
    const token = 'lese-token';
    const leseRessource = 'https://aktenplan.example/mcp';
    test.env.database
      .prepare(
        `INSERT INTO oauth_grants(id, user_id, client_id, scopes, resource, created_at, revoked_at)
         VALUES (?, ?, ?, ?, ?, ?, NULL)`,
      )
      .run(
        'lese-grant',
        'editor',
        'client',
        'aktenplan.read',
        leseRessource,
        new Date().toISOString(),
      );
    const provider = {
      AccessToken: {
        find: (candidate: string) =>
          Promise.resolve(
            candidate === token
              ? {
                  isExpired: false,
                  aud: leseRessource,
                  scope: 'aktenplan.read',
                  grantId: 'lese-grant',
                  accountId: 'editor',
                  clientId: 'client',
                  client: { clientId: 'client' },
                  exp: Math.floor(Date.now() / 1000) + 3600,
                  remainingTTL: 3600,
                }
              : undefined,
          ),
      },
      Client: {
        find: (candidate: string) =>
          Promise.resolve(candidate === 'client' ? { clientId: candidate } : undefined),
      },
    } as unknown as Provider;
    const app = Fastify({ logger: false });
    registerMcpHttp(app, test.env.database, test.env.config, () => test.env.plan, provider);
    await app.ready();
    apps.push(app);
    const antwort = await app.inject({
      method: 'POST',
      url: '/mcp',
      headers: {
        authorization: `Bearer ${token}`,
        accept: 'application/json, text/event-stream',
        'content-type': 'application/json',
      },
      payload: { jsonrpc: '2.0', id: 5, method: 'tools/list', params: {} },
    });
    expect(antwort.statusCode).toBe(200);
    expect(antwort.body).toContain('search_aktenplan');
    expect(antwort.body).not.toContain('lernvorschlaege_auflisten');
  });
});

function hauptScopes(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((eintrag): eintrag is string => typeof eintrag === 'string')
    : [];
}

async function aufbauMitLeser(): Promise<TestAufbau> {
  const env = await lernUmgebung({ CLASSIFIER_LEARNING_EDITORS: 'editor' });
  umgebungen.push(env);
  benutzer(env.database, 'leser', 0);
  const resource = lernzentrumResource(env.config.APP_URL);
  const token = 'leser-token';
  env.database
    .prepare(
      `INSERT INTO oauth_grants(id, user_id, client_id, scopes, resource, created_at, revoked_at)
       VALUES (?, ?, ?, ?, ?, ?, NULL)`,
    )
    .run('leser-grant', 'leser', 'client', LERNZENTRUM_SCOPE, resource, new Date().toISOString());
  const provider = {
    AccessToken: {
      find: (candidate: string) =>
        Promise.resolve(
          candidate === token
            ? {
                isExpired: false,
                aud: resource,
                scope: LERNZENTRUM_SCOPE,
                grantId: 'leser-grant',
                accountId: 'leser',
                clientId: 'client',
                client: { clientId: 'client' },
                exp: Math.floor(Date.now() / 1000) + 3600,
                remainingTTL: 3600,
              }
            : undefined,
        ),
    },
    Client: {
      find: (candidate: string) =>
        Promise.resolve(candidate === 'client' ? { clientId: candidate } : undefined),
    },
  } as unknown as Provider;
  const app = Fastify({ logger: false });
  registerMcpHttp(app, env.database, env.config, () => env.plan, provider);
  await app.ready();
  apps.push(app);
  return {
    env,
    app,
    token,
    rufen: async (
      name: string,
      argumente: Record<string, unknown>,
      ersatzToken = token,
    ): Promise<RufErgebnis> => {
      const response = await app.inject({
        method: 'POST',
        url: '/mcp/lernzentrum',
        headers: {
          authorization: `Bearer ${ersatzToken}`,
          accept: 'application/json, text/event-stream',
          'content-type': 'application/json',
        },
        payload: {
          jsonrpc: '2.0',
          id: 3,
          method: 'tools/call',
          params: { name, arguments: argumente },
        },
      });
      return { status: response.statusCode, daten: {}, fachdaten: {} };
    },
  };
}
