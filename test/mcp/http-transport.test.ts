import { Writable } from 'node:stream';
import Fastify from 'fastify';
import helmet from '@fastify/helmet';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { afterEach, describe, expect, it } from 'vitest';
import type Provider from 'oidc-provider';
import type { AppConfig } from '../../src/config/env.js';
import { registerMcpHttp } from '../../src/mcp/http.js';
import { sendeMcpAntwort, type McpDiagnoseStand } from '../../src/mcp/http-adapter.js';
import {
  LERNZENTRUM_SCOPE,
  lernzentrumResource,
  mcpResource,
} from '../../src/security/oauth-provider.js';
import { benutzer, lernUmgebung, type TestUmgebung } from '../learning-support.js';

const umgebungen: McpUmgebung[] = [];
afterEach(async () => {
  for (const umgebung of umgebungen.splice(0)) await umgebung.schliessen();
});

interface TokenDaten {
  readonly isExpired: boolean;
  readonly aud: string;
  readonly scope: string;
  readonly grantId: string;
  readonly accountId: string;
  readonly clientId: string;
  readonly client: { readonly clientId: string };
  readonly exp: number;
  readonly remainingTTL: number;
}

interface NetzAntwort {
  readonly status: number;
  readonly contentType: string | null;
  readonly xContentTypeOptions: string | null;
  readonly contentSecurityPolicy: string | null;
}

type FetchLike = (url: string | URL, init?: RequestInit) => Promise<Response>;

function logSammler(): {
  readonly stream: Writable;
  readonly eintraege: Array<Record<string, unknown>>;
} {
  const eintraege: Array<Record<string, unknown>> = [];
  const stream = new Writable({
    write(
      chunk: Buffer | string,
      _encoding: BufferEncoding,
      callback: (error?: Error | null) => void,
    ): void {
      for (const zeile of String(chunk).split('\n')) {
        if (!zeile.trim()) continue;
        try {
          eintraege.push(JSON.parse(zeile) as Record<string, unknown>);
        } catch {
          // Nur strukturierte Pino-Zeilen auswerten.
        }
      }
      callback();
    },
  });
  return { stream, eintraege };
}

class McpUmgebung {
  readonly env: TestUmgebung;
  readonly app: Fastify.FastifyInstance;
  readonly baseUrl: string;
  readonly logs: Array<Record<string, unknown>>;
  private readonly tokens: Map<string, TokenDaten>;
  private tokenNummer = 0;
  private geschlossen = false;

  private constructor(
    env: TestUmgebung,
    app: Fastify.FastifyInstance,
    baseUrl: string,
    logs: Array<Record<string, unknown>>,
    tokens: Map<string, TokenDaten>,
  ) {
    this.env = env;
    this.app = app;
    this.baseUrl = baseUrl;
    this.logs = logs;
    this.tokens = tokens;
  }

  static async erstelle(overrides: Partial<AppConfig> = {}): Promise<McpUmgebung> {
    const env = await lernUmgebung({
      CLASSIFIER_LEARNING_EDITORS: 'editor',
      ...overrides,
    });
    benutzer(env.database, 'admin', 1);
    benutzer(env.database, 'editor', 0);
    benutzer(env.database, 'leser', 0);
    const { stream, eintraege } = logSammler();
    const app = Fastify({
      logger: {
        level: 'info',
        stream,
        redact: ['req.url', 'req.headers.authorization', 'req.headers.cookie'],
      },
    });
    await app.register(helmet);
    const tokens = new Map<string, TokenDaten>();
    const provider = {
      AccessToken: { find: (candidate: string) => Promise.resolve(tokens.get(candidate)) },
      Client: {
        find: (candidate: string) =>
          Promise.resolve(
            candidate === 'synthetischer-client' ? { clientId: candidate } : undefined,
          ),
      },
    } as unknown as Provider;
    registerMcpHttp(app, env.database, env.config, () => env.plan, provider);
    await app.listen({ host: '127.0.0.1', port: 0 });
    const address = app.server.address();
    const port = typeof address === 'object' && address !== null ? address.port : 0;
    const umgebung = new McpUmgebung(env, app, `http://127.0.0.1:${port}`, eintraege, tokens);
    umgebungen.push(umgebung);
    return umgebung;
  }

  tokenAnlegen(optionen: {
    readonly scopes: string;
    readonly userId?: string;
    readonly resource?: string;
    readonly audience?: string;
    readonly gesperrt?: boolean;
    readonly abgelaufen?: boolean;
  }): { readonly token: string; readonly grantId: string } {
    this.tokenNummer += 1;
    const userId = optionen.userId ?? 'admin';
    const resource = optionen.resource ?? mcpResource(this.env.config.APP_URL);
    const grantId = `synthetische-freigabe-${this.tokenNummer}`;
    const clientId = 'synthetischer-client';
    const now = new Date().toISOString();
    this.env.database
      .prepare(
        `INSERT INTO oauth_grants(id, user_id, client_id, scopes, resource, created_at, revoked_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        grantId,
        userId,
        clientId,
        optionen.scopes,
        resource,
        now,
        optionen.gesperrt ? now : null,
      );
    this.env.database
      .prepare(`INSERT INTO oauth_grant_resources(grant_id, resource, scopes) VALUES (?, ?, ?)`)
      .run(grantId, resource, optionen.scopes);
    const token = `synthetisches-token-${this.tokenNummer}-${'x'.repeat(24)}`;
    this.tokens.set(token, {
      isExpired: optionen.abgelaufen ?? false,
      aud: optionen.audience ?? resource,
      scope: optionen.scopes,
      grantId,
      accountId: userId,
      clientId,
      client: { clientId },
      exp: Math.floor(Date.now() / 1000) + 3600,
      remainingTTL: 3600,
    });
    return { token, grantId };
  }

  widerrufen(grantId: string): void {
    this.env.database
      .prepare('UPDATE oauth_grants SET revoked_at=? WHERE id=?')
      .run(new Date().toISOString(), grantId);
  }

  async schliessen(): Promise<void> {
    if (this.geschlossen) return;
    this.geschlossen = true;
    await this.app.close();
    await this.env.aufraeumen();
  }
}

async function mitMcpClient<T>(
  baseUrl: string,
  endpoint: string,
  token: string,
  aktion: (
    client: Client,
    transport: StreamableHTTPClientTransport,
    netz: NetzAntwort[],
  ) => Promise<T>,
): Promise<{ ergebnis: T; netz: NetzAntwort[]; protokollVersion: string | undefined }> {
  const netz: NetzAntwort[] = [];
  const beobachtetesFetch: FetchLike = async (input, init) => {
    const antwort = await fetch(input, init);
    netz.push({
      status: antwort.status,
      contentType: antwort.headers.get('content-type'),
      xContentTypeOptions: antwort.headers.get('x-content-type-options'),
      contentSecurityPolicy: antwort.headers.get('content-security-policy'),
    });
    return antwort;
  };
  const transport = new StreamableHTTPClientTransport(new URL(endpoint, baseUrl), {
    requestInit: { headers: { authorization: `Bearer ${token}` } },
    fetch: beobachtetesFetch,
  });
  const client = new Client({ name: 'Synthetischer MCP-Client', version: '1.0.0' });
  await client.connect(transport);
  let ergebnis: T;
  let protokollVersion: string | undefined;
  try {
    ergebnis = await aktion(client, transport, netz);
    protokollVersion = client.getNegotiatedProtocolVersion();
  } finally {
    await client.close();
  }
  return { ergebnis, netz, protokollVersion };
}

function erwarteSichereMcpKopfzeilen(netz: readonly NetzAntwort[]): void {
  expect(netz.length).toBeGreaterThan(0);
  for (const antwort of netz) {
    expect(antwort.xContentTypeOptions).toBe('nosniff');
    if (antwort.status === 200) {
      expect(antwort.contentType).not.toBeNull();
      expect(antwort.contentType).toMatch(/^(?:text\/event-stream|application\/json)\b/u);
    } else if (antwort.status === 202 || antwort.status === 204) {
      expect(antwort.contentType).toBeNull();
    }
  }
}

const leseWerkzeuge = [
  'search_aktenplan',
  'get_aktenzeichen',
  'list_children',
  'get_ancestors',
  'search_stichwortverzeichnis',
  'suggest_aktenzeichen',
  'get_aktenplan_info',
];
const auftragsLeseWerkzeuge = ['liste_auftraege', 'auftrag_details', 'auftrag_protokoll'];
const verwaltungsWerkzeuge = [
  'auftrag_anlegen',
  'auftrag_pausieren',
  'auftrag_fortsetzen',
  'auftrag_abbrechen',
];
const lernWerkzeuge = [
  'lernvorschlaege_auflisten',
  'lernvorschlag_details',
  'lernvorschlag_bearbeiten',
  'lernvorschlaege_entscheiden',
  'lernkonflikt_aufloesen',
  'lernvorschlaege_vorschau',
  'lernvorschlaege_uebernehmen',
];

function erwarteteWerkzeuge(erlaubt: {
  readonly lesen: boolean;
  readonly auftraegeLesen?: boolean;
  readonly verwalten?: boolean;
  readonly lernen?: boolean;
}): Map<string, string> {
  const werkzeuge = new Map<string, string>();
  if (erlaubt.lesen) {
    for (const name of [...leseWerkzeuge, ...(erlaubt.auftraegeLesen ? auftragsLeseWerkzeuge : [])])
      werkzeuge.set(name, 'aktenplan.read');
  }
  if (erlaubt.verwalten)
    for (const name of verwaltungsWerkzeuge) werkzeuge.set(name, 'aktenplan.verwalten');
  if (erlaubt.lernen) for (const name of lernWerkzeuge) werkzeuge.set(name, LERNZENTRUM_SCOPE);
  return werkzeuge;
}

function pruefeWerkzeugStruktur(
  tools: Array<{
    readonly name: string;
    readonly description?: string;
    readonly inputSchema: { readonly type: string };
    readonly annotations?: Record<string, unknown>;
    readonly _meta?: unknown;
  }>,
  erwartet: Map<string, string>,
): void {
  expect(tools.map((tool) => tool.name).sort()).toEqual([...erwartet.keys()].sort());
  for (const tool of tools) {
    expect(tool.description, tool.name).toEqual(expect.any(String));
    expect(tool.inputSchema, tool.name).toMatchObject({ type: 'object' });
    expect(typeof tool.annotations?.['readOnlyHint'], tool.name).toBe('boolean');
    expect(typeof tool.annotations?.['destructiveHint'], tool.name).toBe('boolean');
    expect(typeof tool.annotations?.['openWorldHint'], tool.name).toBe('boolean');
    const meta = tool._meta as { securitySchemes?: unknown } | undefined;
    expect(meta?.securitySchemes, tool.name).toEqual([
      { type: 'oauth2', scopes: [erwartet.get(tool.name)] },
    ]);
  }
}

function diagnoseEintraege(logs: Array<Record<string, unknown>>): Array<Record<string, unknown>> {
  return logs.filter((eintrag) => eintrag['msg'] === 'MCP HTTP-Diagnose');
}

function sseNachrichten(body: string): Array<Record<string, unknown>> {
  return body
    .split(/\r?\n/u)
    .filter((zeile) => zeile.startsWith('data:'))
    .map((zeile) => zeile.slice(5).trim())
    .filter((daten) => daten.length > 0 && daten !== '[DONE]')
    .map((daten) => JSON.parse(daten) as Record<string, unknown>);
}

describe('MCP-HTTP-Transport über echte Sockets', () => {
  it('führt initialize, notifications/initialized, tools/list und tools/call mit offiziellem Client und korrekten Netzwerk-Headern aus', async () => {
    const umgebung = await McpUmgebung.erstelle({
      ABLAGE_ENABLED: true,
      ABLAGE_MCP_SCHREIBEN: true,
      CLASSIFIER_LEARNING_ENABLED: true,
    });
    const { token } = umgebung.tokenAnlegen({
      scopes: `aktenplan.read aktenplan.verwalten ${LERNZENTRUM_SCOPE}`,
      userId: 'admin',
    });
    const lauf = await mitMcpClient(umgebung.baseUrl, '/mcp', token, async (client) => {
      const liste = await client.listTools();
      const info = await client.callTool({ name: 'get_aktenplan_info', arguments: {} });
      const lernen = await client.callTool({
        name: 'lernvorschlaege_auflisten',
        arguments: { limit: 5 },
      });
      return { liste, info, lernen };
    });
    expect(lauf.protokollVersion).toMatch(/^\d{4}-\d{2}-\d{2}$/u);
    expect(['2025-03-26', '2025-06-18', '2025-11-25']).toContain(lauf.protokollVersion);
    erwarteSichereMcpKopfzeilen(lauf.netz);
    expect(lauf.netz.some((antwort) => antwort.status === 202)).toBe(true);
    const erwartet = erwarteteWerkzeuge({
      lesen: true,
      auftraegeLesen: true,
      verwalten: true,
      lernen: true,
    });
    expect(erwartet.size).toBe(21);
    pruefeWerkzeugStruktur(lauf.ergebnis.liste.tools, erwartet);
    const infoText = lauf.ergebnis.info.content[0];
    expect(infoText?.type).toBe('text');
    if (infoText?.type === 'text') {
      const info = JSON.parse(infoText.text) as Record<string, unknown>;
      expect(info).toMatchObject({ commit: 'snapshot-c1' });
    }
    expect(lauf.ergebnis.info.isError).not.toBe(true);
    const lernText = lauf.ergebnis.lernen.content[0];
    expect(lernText?.type).toBe('text');
    if (lernText?.type === 'text') {
      const lernen = JSON.parse(lernText.text) as Record<string, unknown>;
      expect(lernen).toMatchObject({ ok: true });
    }
    expect(lauf.ergebnis.lernen.isError).not.toBe(true);

    const diagnosen = diagnoseEintraege(umgebung.logs);
    const initialisierung = diagnosen.find((eintrag) => eintrag['jsonRpcMethod'] === 'initialize');
    expect(initialisierung).toMatchObject({
      status: 200,
      jsonRpcMethod: 'initialize',
      negotiatedProtocolVersion: lauf.protokollVersion,
      allowedScopes: ['aktenplan.read', 'aktenplan.verwalten', LERNZENTRUM_SCOPE],
      toolCount: 21,
      jsonRpcResult: 'result',
    });
    expect(initialisierung?.['responseContentType']).toMatch(/^text\/event-stream\b/u);
    const benachrichtigung = diagnosen.find(
      (eintrag) => eintrag['jsonRpcMethod'] === 'notifications/initialized',
    );
    expect(benachrichtigung).toMatchObject({
      status: 202,
      jsonRpcMethod: 'notifications/initialized',
      jsonRpcResult: 'none',
    });
    expect(benachrichtigung?.['responseContentType']).toBeUndefined();
    const listenDiagnose = diagnosen.find((eintrag) => eintrag['jsonRpcMethod'] === 'tools/list');
    expect(listenDiagnose).toMatchObject({
      status: 200,
      jsonRpcMethod: 'tools/list',
      allowedScopes: ['aktenplan.read', 'aktenplan.verwalten', LERNZENTRUM_SCOPE],
      toolCount: 21,
      jsonRpcResult: 'result',
    });
    const aufrufDiagnose = diagnosen.find((eintrag) => eintrag['jsonRpcMethod'] === 'tools/call');
    expect(aufrufDiagnose).toMatchObject({
      status: 200,
      jsonRpcMethod: 'tools/call',
      toolCount: 21,
      jsonRpcResult: 'result',
    });
    expect(JSON.stringify(umgebung.logs)).not.toContain(token);
    await umgebung.schliessen();
  });

  it('handelt alle unterstützten 2025-Protokollversionen aus und liefert bei 202 keinen Body', async () => {
    const umgebung = await McpUmgebung.erstelle({
      ABLAGE_ENABLED: true,
      ABLAGE_MCP_SCHREIBEN: true,
      CLASSIFIER_LEARNING_ENABLED: true,
    });
    const { token } = umgebung.tokenAnlegen({
      scopes: 'aktenplan.read',
      userId: 'admin',
    });
    try {
      for (const version of ['2025-03-26', '2025-06-18', '2025-11-25']) {
        const initialisierung = await fetch(`${umgebung.baseUrl}/mcp`, {
          method: 'POST',
          headers: {
            authorization: `Bearer ${token}`,
            accept: 'application/json, text/event-stream',
            'content-type': 'application/json',
          },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: version,
            method: 'initialize',
            params: {
              protocolVersion: version,
              capabilities: {},
              clientInfo: { name: 'Synthetischer Protokolltest', version: '1.0.0' },
            },
          }),
        });
        expect(initialisierung.status).toBe(200);
        expect(initialisierung.headers.get('content-type')).toMatch(/^text\/event-stream\b/u);
        expect(initialisierung.headers.get('x-content-type-options')).toBe('nosniff');
        const antworten = sseNachrichten(await initialisierung.text());
        expect(antworten).toHaveLength(1);
        expect(antworten[0]).toMatchObject({
          result: { protocolVersion: version },
          jsonrpc: '2.0',
          id: version,
        });
        const benachrichtigung = await fetch(`${umgebung.baseUrl}/mcp`, {
          method: 'POST',
          headers: {
            authorization: `Bearer ${token}`,
            accept: 'application/json, text/event-stream',
            'content-type': 'application/json',
            'mcp-protocol-version': version,
          },
          body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
        });
        expect(benachrichtigung.status).toBe(202);
        expect(benachrichtigung.headers.get('content-type')).toBeNull();
        expect(await benachrichtigung.text()).toBe('');
        expect(benachrichtigung.headers.get('x-content-type-options')).toBe('nosniff');
      }
      expect(
        diagnoseEintraege(umgebung.logs).some(
          (eintrag) =>
            eintrag['negotiatedProtocolVersion'] === '2025-03-26' &&
            eintrag['jsonRpcMethod'] === 'initialize',
        ),
      ).toBe(true);
      expect(
        diagnoseEintraege(umgebung.logs).some(
          (eintrag) =>
            eintrag['negotiatedProtocolVersion'] === '2025-11-25' &&
            eintrag['jsonRpcMethod'] === 'initialize',
        ),
      ).toBe(true);
    } finally {
      await umgebung.schliessen();
    }
  });

  it('filtert die Werkzeugmatrix vollständig nach Scopes, Rolle und Feature-Flags', async () => {
    const faelle = [
      {
        name: 'alle drei Fachbereiche kombiniert',
        config: {
          ABLAGE_ENABLED: true,
          ABLAGE_MCP_SCHREIBEN: true,
          CLASSIFIER_LEARNING_ENABLED: true,
        },
        scopes: `aktenplan.read aktenplan.verwalten ${LERNZENTRUM_SCOPE}`,
        userId: 'admin',
        erwartet: erwarteteWerkzeuge({
          lesen: true,
          auftraegeLesen: true,
          verwalten: true,
          lernen: true,
        }),
        erlaubteScopes: ['aktenplan.read', 'aktenplan.verwalten', LERNZENTRUM_SCOPE],
      },
      {
        name: 'nur lesen',
        config: {
          ABLAGE_ENABLED: true,
          ABLAGE_MCP_SCHREIBEN: true,
          CLASSIFIER_LEARNING_ENABLED: true,
        },
        scopes: 'aktenplan.read',
        userId: 'admin',
        erwartet: erwarteteWerkzeuge({ lesen: true, auftraegeLesen: true }),
        erlaubteScopes: ['aktenplan.read'],
      },
      {
        name: 'nur Lernzentrum mit Rolle',
        config: {
          ABLAGE_ENABLED: true,
          ABLAGE_MCP_SCHREIBEN: true,
          CLASSIFIER_LEARNING_ENABLED: true,
        },
        scopes: LERNZENTRUM_SCOPE,
        userId: 'admin',
        erwartet: erwarteteWerkzeuge({ lesen: false, lernen: true }),
        erlaubteScopes: [LERNZENTRUM_SCOPE],
      },
      {
        name: 'nur verwalten',
        config: {
          ABLAGE_ENABLED: true,
          ABLAGE_MCP_SCHREIBEN: true,
          CLASSIFIER_LEARNING_ENABLED: true,
        },
        scopes: 'aktenplan.verwalten',
        userId: 'admin',
        erwartet: erwarteteWerkzeuge({ lesen: false, verwalten: true }),
        erlaubteScopes: ['aktenplan.verwalten'],
      },
      {
        name: 'Lernzentrum ohne Rolle blendet nur Lernwerkzeuge aus',
        config: {
          ABLAGE_ENABLED: true,
          ABLAGE_MCP_SCHREIBEN: true,
          CLASSIFIER_LEARNING_ENABLED: true,
        },
        scopes: `aktenplan.read ${LERNZENTRUM_SCOPE}`,
        userId: 'leser',
        erwartet: erwarteteWerkzeuge({ lesen: true, auftraegeLesen: true }),
        erlaubteScopes: ['aktenplan.read'],
      },
      {
        name: 'Lernzentrum allein ohne Rolle registriert keine Werkzeuge',
        config: {
          ABLAGE_ENABLED: true,
          ABLAGE_MCP_SCHREIBEN: true,
          CLASSIFIER_LEARNING_ENABLED: true,
        },
        scopes: LERNZENTRUM_SCOPE,
        userId: 'leser',
        erwartet: new Map<string, string>(),
        erlaubteScopes: [],
      },
      {
        name: 'bearbeitende Rolle ohne Adminrecht sieht Lernzentrum',
        config: {
          ABLAGE_ENABLED: true,
          ABLAGE_MCP_SCHREIBEN: true,
          CLASSIFIER_LEARNING_ENABLED: true,
        },
        scopes: `aktenplan.read aktenplan.verwalten ${LERNZENTRUM_SCOPE}`,
        userId: 'editor',
        erwartet: erwarteteWerkzeuge({
          lesen: true,
          auftraegeLesen: true,
          verwalten: true,
          lernen: true,
        }),
        erlaubteScopes: ['aktenplan.read', 'aktenplan.verwalten', LERNZENTRUM_SCOPE],
      },
      {
        name: 'deaktivierte Funktionen entfernen abhängige Werkzeuge',
        config: {
          ABLAGE_ENABLED: true,
          ABLAGE_MCP_SCHREIBEN: false,
          CLASSIFIER_LEARNING_ENABLED: false,
        },
        scopes: `aktenplan.read aktenplan.verwalten ${LERNZENTRUM_SCOPE}`,
        userId: 'admin',
        erwartet: erwarteteWerkzeuge({ lesen: true, auftraegeLesen: true }),
        erlaubteScopes: ['aktenplan.read'],
      },
    ];
    for (const fall of faelle) {
      const umgebung = await McpUmgebung.erstelle(fall.config);
      try {
        const { token } = umgebung.tokenAnlegen({ scopes: fall.scopes, userId: fall.userId });
        const lauf = await mitMcpClient(umgebung.baseUrl, '/mcp', token, async (client) =>
          client.listTools(),
        );
        erwarteSichereMcpKopfzeilen(lauf.netz);
        pruefeWerkzeugStruktur(lauf.ergebnis.tools, fall.erwartet);
        const diagnose = diagnoseEintraege(umgebung.logs).find((eintrag) =>
          fall.erwartet.size === 0
            ? eintrag['jsonRpcMethod'] === 'initialize'
            : eintrag['jsonRpcMethod'] === 'tools/list',
        );
        expect(diagnose, fall.name).toMatchObject({
          allowedScopes: fall.erlaubteScopes,
          toolCount: fall.erwartet.size,
        });
      } finally {
        await umgebung.schliessen();
      }
    }
  });

  it('bedient die Legacy-Adapter Verwaltung und Lernzentrum mit demselben Header- und Metadatenvertrag', async () => {
    const umgebung = await McpUmgebung.erstelle({
      ABLAGE_ENABLED: true,
      ABLAGE_MCP_SCHREIBEN: true,
      CLASSIFIER_LEARNING_ENABLED: true,
    });
    try {
      const verwaltung = umgebung.tokenAnlegen({
        scopes: 'aktenplan.verwalten',
        userId: 'admin',
        resource: mcpResource(umgebung.env.config.APP_URL),
      });
      const verwaltungLauf = await mitMcpClient(
        umgebung.baseUrl,
        '/mcp/verwaltung',
        verwaltung.token,
        async (client) => client.listTools(),
      );
      erwarteSichereMcpKopfzeilen(verwaltungLauf.netz);
      pruefeWerkzeugStruktur(
        verwaltungLauf.ergebnis.tools,
        erwarteteWerkzeuge({ lesen: false, verwalten: true }),
      );
      expect(
        diagnoseEintraege(umgebung.logs).find(
          (eintrag) =>
            eintrag['pathname'] === '/mcp/verwaltung' && eintrag['jsonRpcMethod'] === 'tools/list',
        ),
      ).toMatchObject({ allowedScopes: ['aktenplan.verwalten'], toolCount: 4 });

      const lernzentrum = umgebung.tokenAnlegen({
        scopes: LERNZENTRUM_SCOPE,
        userId: 'editor',
        resource: lernzentrumResource(umgebung.env.config.APP_URL),
      });
      const lernLauf = await mitMcpClient(
        umgebung.baseUrl,
        '/mcp/lernzentrum',
        lernzentrum.token,
        async (client) => client.listTools(),
      );
      erwarteSichereMcpKopfzeilen(lernLauf.netz);
      pruefeWerkzeugStruktur(
        lernLauf.ergebnis.tools,
        erwarteteWerkzeuge({ lesen: false, lernen: true }),
      );
      expect(
        diagnoseEintraege(umgebung.logs).find(
          (eintrag) =>
            eintrag['pathname'] === '/mcp/lernzentrum' && eintrag['jsonRpcMethod'] === 'tools/list',
        ),
      ).toMatchObject({ allowedScopes: [LERNZENTRUM_SCOPE], toolCount: 7 });
    } finally {
      await umgebung.schliessen();
    }
  });

  it('protokolliert nur erlaubte Diagnosefelder und sichert Fehlerfälle ohne Datenzugriff ab', async () => {
    const umgebung = await McpUmgebung.erstelle({
      ABLAGE_ENABLED: true,
      ABLAGE_MCP_SCHREIBEN: true,
      CLASSIFIER_LEARNING_ENABLED: true,
    });
    try {
      const { token, grantId } = umgebung.tokenAnlegen({
        scopes: 'aktenplan.read',
        userId: 'admin',
      });
      const basisHeaders = {
        authorization: `Bearer ${token}`,
        accept: 'application/json, text/event-stream',
        'content-type': 'application/json',
      };
      const initialisierung = await fetch(
        `${umgebung.baseUrl}/mcp?geheimesQuery=privat-nicht-loggen`,
        {
          method: 'POST',
          headers: basisHeaders,
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            method: 'initialize',
            params: {
              protocolVersion: '2025-11-25',
              capabilities: {},
              clientInfo: { name: 'Synthetischer Diagnosetest', version: '1.0.0' },
            },
          }),
        },
      );
      expect(initialisierung.status).toBe(200);
      await initialisierung.text();
      const benachrichtigung = await fetch(`${umgebung.baseUrl}/mcp`, {
        method: 'POST',
        headers: { ...basisHeaders, 'mcp-protocol-version': '2025-11-25' },
        body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
      });
      expect(benachrichtigung.status).toBe(202);
      await benachrichtigung.text();
      const suche = await fetch(`${umgebung.baseUrl}/mcp?geheimesQuery=privat-nicht-loggen`, {
        method: 'POST',
        headers: { ...basisHeaders, 'mcp-protocol-version': '2025-11-25' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 2,
          method: 'tools/call',
          params: {
            name: 'search_aktenplan',
            arguments: { query: 'geheimerSuchbegriffXYZ' },
          },
        }),
      });
      expect(suche.status).toBe(200);
      expect(suche.headers.get('content-type')).toMatch(/^text\/event-stream\b/u);
      await suche.text();
      const unbekannt = await fetch(`${umgebung.baseUrl}/mcp`, {
        method: 'POST',
        headers: { ...basisHeaders, 'mcp-protocol-version': '2025-11-25' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 3,
          method: 'geheimeMethodeNichtLoggen',
          params: {},
        }),
      });
      expect(unbekannt.status).toBe(200);
      const unbekanntNachrichten = sseNachrichten(await unbekannt.text());
      expect(unbekanntNachrichten[0]).toMatchObject({ error: { code: -32601 } });

      const diagnosen = diagnoseEintraege(umgebung.logs);
      const aufruf = diagnosen.find(
        (eintrag) =>
          eintrag['jsonRpcMethod'] === 'tools/call' && eintrag['jsonRpcResult'] === 'result',
      );
      expect(aufruf).toMatchObject({
        status: 200,
        allowedScopes: ['aktenplan.read'],
        toolCount: 10,
        jsonRpcResult: 'result',
      });
      const fehler = diagnosen.find((eintrag) => eintrag['jsonRpcResult'] === 'error');
      expect(fehler).toMatchObject({
        jsonRpcMethod: 'unknown',
        jsonRpcErrorCode: -32601,
        jsonRpcResult: 'error',
      });
      const serialisiert = JSON.stringify(umgebung.logs);
      expect(serialisiert).not.toContain(token);
      expect(serialisiert).not.toContain('geheimerSuchbegriffXYZ');
      expect(serialisiert).not.toContain('geheimesQuery');
      expect(serialisiert).not.toContain('privat-nicht-loggen');
      expect(serialisiert).not.toContain('geheimeMethodeNichtLoggen');
      expect(serialisiert).not.toContain('synthetisches-token');

      const ohneToken = await fetch(`${umgebung.baseUrl}/mcp`, {
        method: 'POST',
        headers: { accept: 'application/json, text/event-stream' },
      });
      expect(ohneToken.status).toBe(401);
      expect(ohneToken.headers.get('www-authenticate')).toContain('resource_metadata=');
      expect(ohneToken.headers.get('www-authenticate')).toContain(
        `scope="aktenplan.read aktenplan.verwalten ${LERNZENTRUM_SCOPE}"`,
      );
      expect(await ohneToken.text()).not.toContain('search_aktenplan');

      umgebung.widerrufen(grantId);
      const widerrufen = await fetch(`${umgebung.baseUrl}/mcp`, {
        method: 'POST',
        headers: { ...basisHeaders, 'mcp-protocol-version': '2025-11-25' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 4, method: 'tools/list', params: {} }),
      });
      expect(widerrufen.status).toBe(401);
      expect(widerrufen.headers.get('www-authenticate')).toContain('error="invalid_token"');
      expect(await widerrufen.text()).not.toContain('search_aktenplan');
    } finally {
      await umgebung.schliessen();
    }
  });
});

describe('Gemeinsamer MCP-Antwortadapter', () => {
  it('führt Fastify- und Response-Header zusammen und sendet 204 ohne Body und Content-Type', async () => {
    const app = Fastify({ logger: false });
    await app.register(helmet);
    app.get('/adapter', async (_request, reply) => {
      const headers = new Headers();
      headers.append('set-cookie', 'eins=1; Path=/');
      headers.append('set-cookie', 'zwei=2; Path=/');
      headers.set('content-type', 'application/json');
      headers.set('x-antwort', 'ja');
      reply.header('set-cookie', 'vorhanden=0; Path=/');
      const diagnose: McpDiagnoseStand = {};
      await sendeMcpAntwort(reply, new Response('{"ok":true}', { status: 200, headers }), diagnose);
      expect(diagnose).toMatchObject({ responseContentType: 'application/json' });
      return reply;
    });
    app.get('/leer', async (_request, reply) => {
      const headers = new Headers({ 'content-type': 'application/json', 'x-antwort': 'leer' });
      reply.header('x-security', 'ja');
      await sendeMcpAntwort(reply, new Response(null, { status: 204, headers }), {});
      return reply;
    });
    await app.listen({ host: '127.0.0.1', port: 0 });
    try {
      const address = app.server.address();
      const port = typeof address === 'object' && address !== null ? address.port : 0;
      const antwort = await fetch(`http://127.0.0.1:${port}/adapter`);
      expect(antwort.status).toBe(200);
      expect(antwort.headers.get('content-type')).toBe('application/json');
      expect(antwort.headers.get('x-content-type-options')).toBe('nosniff');
      expect(antwort.headers.get('x-antwort')).toBe('ja');
      expect(antwort.headers.getSetCookie()).toEqual([
        'vorhanden=0; Path=/',
        'eins=1; Path=/',
        'zwei=2; Path=/',
      ]);
      expect(await antwort.text()).toBe('{"ok":true}');

      const leer = await fetch(`http://127.0.0.1:${port}/leer`);
      expect(leer.status).toBe(204);
      expect(leer.headers.get('content-type')).toBeNull();
      expect(leer.headers.get('x-security')).toBe('ja');
      expect(leer.headers.get('x-antwort')).toBe('leer');
      expect(await leer.text()).toBe('');
    } finally {
      await app.close();
    }
  });
});
