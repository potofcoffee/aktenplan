import {
  createMcpHandler,
  McpServer,
  OAuthError,
  OAuthErrorCode,
  requireBearerAuth,
} from '@modelcontextprotocol/server';
import { z } from 'zod';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { AppConfig } from '../config/env.js';
import type { PlanService } from '../data/index.js';
import { createOrchestrationTools } from '../orchestration/mcp.js';
import { createAktenplanTools } from './tools.js';
import type Database from 'better-sqlite3';
import type Provider from 'oidc-provider';
import type { AuthInfo } from '@modelcontextprotocol/server';
import { createOrchestrationWriteTools } from '../orchestration/mcp-write.js';
import { FILING_STRATEGIES, INFORMATION_PROFILES, JOB_PURPOSES } from '../orchestration/types.js';
import {
  LERNZENTRUM_SCOPE,
  MCP_RESOURCE_SCOPES,
  ensureOAuthGrantResourceSchema,
  lernzentrumResource,
  mcpResource,
  scopesFuerRessource,
} from '../security/oauth-provider.js';
import { LearningService, istBearbeiter } from '../learning/service.js';
import { createLearningTools, lernSchemas } from './learning.js';
import {
  bekannteProtokollversion,
  jsonRpcMethodenname,
  sendeMcpAntwort,
  type McpDiagnoseStand,
} from './http-adapter.js';

/**
 * Leitet die vom kanonischen Connector initial vorgeschlagenen Fachscopes aus
 * den aktivierten Funktionsbereichen ab. Die Anfrage ist nur ein Vorschlag an
 * den Client: Erteilte Rechte bleiben weiterhin von Consent, Rolle und
 * Freigabe im eigentlichen Autorisierungsablauf abhängig.
 */
function kanonischeMcpScopes(config: AppConfig): string {
  const scopes = ['aktenplan.read'];
  if (config.ABLAGE_ENABLED && config.ABLAGE_MCP_SCHREIBEN) scopes.push('aktenplan.verwalten');
  if (config.CLASSIFIER_LEARNING_ENABLED) scopes.push(LERNZENTRUM_SCOPE);
  return scopes.join(' ');
}

/** Ordered bounded map from access token to account for write-tool attribution. */
const tokenAccounts = new Map<string, string>();

const mcpDiagnosen = new WeakMap<FastifyRequest, McpDiagnoseStand>();

function diagnoseFuer(request: FastifyRequest): McpDiagnoseStand {
  let diagnose = mcpDiagnosen.get(request);
  if (!diagnose) {
    diagnose = {};
    mcpDiagnosen.set(request, diagnose);
  }
  return diagnose;
}

function sicherheitsMeta(scope: string): Record<string, unknown> {
  return { securitySchemes: [{ type: 'oauth2', scopes: [scope] }] };
}

function anzahlRegistrierterWerkzeuge(server: McpServer): number {
  const intern = server as unknown as { _registeredTools?: Record<string, unknown> };
  return intern._registeredTools ? Object.keys(intern._registeredTools).length : 0;
}

function erlaubteKanonischeScopes(
  scopes: readonly string[],
  darfLernen: boolean,
  config: AppConfig,
): string[] {
  const erlaubt = new Set<string>();
  if (scopes.includes('aktenplan.read')) erlaubt.add('aktenplan.read');
  if (
    scopes.includes('aktenplan.verwalten') &&
    config.ABLAGE_ENABLED &&
    config.ABLAGE_MCP_SCHREIBEN
  )
    erlaubt.add('aktenplan.verwalten');
  if (scopes.includes(LERNZENTRUM_SCOPE) && darfLernen && config.CLASSIFIER_LEARNING_ENABLED)
    erlaubt.add(LERNZENTRUM_SCOPE);
  return MCP_RESOURCE_SCOPES.filter((scope) => erlaubt.has(scope));
}

/** Übersetzt fehlgeschlagene Tokenprüfung in eine RFC-6750-Antwort. */
async function authentifiziereMcpAnfrage(
  authenticate: (request: Request) => Promise<AuthInfo | Response>,
  request: Request,
  resourceMetadataUrl: string,
  scope: string,
): Promise<AuthInfo | Response> {
  try {
    const ergebnis = await authenticate(request);
    if (!(ergebnis instanceof Response)) return ergebnis;
    // Das SDK baut die Challenge bei ungültigem Token ohne Scope-Vorschlag.
    // Ergänzt werden nur Challenges, die noch keinen Scope enthalten; die
    // engen Legacy-Adapter behalten ihren eigenen Wert unverändert.
    const challenge = ergebnis.headers.get('WWW-Authenticate');
    if (!challenge || /scope="/iu.test(challenge)) return ergebnis;
    const headers = new Headers(ergebnis.headers);
    headers.set('WWW-Authenticate', `${challenge}, scope="${scope}"`);
    return new Response(ergebnis.body, {
      status: ergebnis.status,
      statusText: ergebnis.statusText,
      headers,
    });
  } catch (error) {
    if (!(error instanceof OAuthError)) throw error;
    return new Response(null, {
      status: 401,
      headers: {
        'WWW-Authenticate': `Bearer error="invalid_token", resource_metadata="${resourceMetadataUrl}", scope="${scope}"`,
      },
    });
  }
}

/** MCP-POSTs nehmen ausschließlich application/json mit optionalen Parametern an. */
function hatJsonContentType(request: FastifyRequest): boolean {
  const contentType = request.headers['content-type'];
  return (
    typeof contentType === 'string' && /^application\/json(?:\s*;|$)/iu.test(contentType.trim())
  );
}

/** Registriert die Lernzentrum-Werkzeuge nur für berechtigte Konten. */
function registriereLernwerkzeuge(
  server: McpServer,
  tools: ReturnType<typeof createLearningTools>,
): void {
  const meta = sicherheitsMeta(LERNZENTRUM_SCOPE);
  const lesend = { readOnlyHint: true, destructiveHint: false, openWorldHint: false };
  const schreibend = { readOnlyHint: false, destructiveHint: true, openWorldHint: false };
  server.registerTool(
    'lernvorschlaege_auflisten',
    {
      description: 'Listet Lernvorschläge mit Filtern und Versionen.',
      inputSchema: lernSchemas.lernvorschlaege_auflisten,
      annotations: lesend,
      _meta: meta,
    },
    (input) => tools.lernvorschlaege_auflisten(input),
  );
  server.registerTool(
    'lernvorschlag_details',
    {
      description: 'Liefert Belege, Alternativen und Freigabehindernisse eines Vorschlags.',
      inputSchema: lernSchemas.lernvorschlag_details,
      annotations: lesend,
      _meta: meta,
    },
    (input) => tools.lernvorschlag_details(input),
  );
  server.registerTool(
    'lernvorschlag_bearbeiten',
    {
      description: 'Korrigiert Begriff oder Ziel eines Vorschlags.',
      inputSchema: lernSchemas.lernvorschlag_bearbeiten,
      annotations: schreibend,
      _meta: meta,
    },
    (input) => tools.lernvorschlag_bearbeiten(input),
  );
  server.registerTool(
    'lernvorschlaege_entscheiden',
    {
      description: 'Lehnt Vorschläge ab, ignoriert sie oder öffnet sie wieder.',
      inputSchema: lernSchemas.lernvorschlaege_entscheiden,
      annotations: schreibend,
      _meta: meta,
    },
    (input) => tools.lernvorschlaege_entscheiden(input),
  );
  server.registerTool(
    'lernkonflikt_aufloesen',
    {
      description: 'Löst einen Zielkonflikt ohne Commit auf.',
      inputSchema: lernSchemas.lernkonflikt_aufloesen,
      annotations: schreibend,
      _meta: meta,
    },
    (input) => tools.lernkonflikt_aufloesen(input),
  );
  server.registerTool(
    'lernvorschlaege_vorschau',
    {
      description: 'Zeigt konkrete Änderungen und Blocker ohne zu schreiben.',
      inputSchema: lernSchemas.lernvorschlaege_vorschau,
      annotations: lesend,
      _meta: meta,
    },
    (input) => tools.lernvorschlaege_vorschau(input),
  );
  server.registerTool(
    'lernvorschlaege_uebernehmen',
    {
      description: 'Veröffentlicht explizit ausgewählte freigabefähige Stichwörter.',
      inputSchema: lernSchemas.lernvorschlaege_uebernehmen,
      annotations: schreibend,
      _meta: meta,
    },
    (input) => tools.lernvorschlaege_uebernehmen(input),
  );
}

/** Registriert die OAuth-Discovery-Dokumente und den zunächst fail-closed MCP-Endpunkt. */
export function registerMcpHttp(
  app: FastifyInstance,
  database: Database.Database,
  config: AppConfig,
  getPlan: () => PlanService | null,
  provider: Provider,
): void {
  const issuer = config.APP_URL.replace(/\/$/, '');
  ensureOAuthGrantResourceSchema(database, issuer);
  const resource = mcpResource(issuer);
  const lernResource = lernzentrumResource(issuer);
  /** Audience und Freigabe werden je Endpunkt gegen dessen eigene Ressource geprüft. */
  const verifierFuer = (
    erwarteteRessource: URL,
  ): { verifyAccessToken(token: string): Promise<AuthInfo> } => ({
    async verifyAccessToken(token: string): Promise<AuthInfo> {
      const resourceId = erwarteteRessource.href.replace(/\/$/u, '');
      const accessToken = await provider.AccessToken.find(token);
      const client =
        accessToken?.clientId === undefined
          ? undefined
          : await provider.Client.find(accessToken.clientId);
      if (
        !accessToken ||
        !accessToken.clientId ||
        accessToken.isExpired ||
        (Array.isArray(accessToken.aud)
          ? !accessToken.aud.includes(resourceId)
          : accessToken.aud !== resourceId) ||
        !client
      )
        throw new OAuthError(
          OAuthErrorCode.InvalidToken,
          'Zugriffstoken ungültig oder abgelaufen.',
        );
      const scopes = (accessToken.scope ?? '').split(/\s+/).filter(Boolean);
      const grant = database
        .prepare(
          `SELECT resource_grant.scopes FROM oauth_grant_resources resource_grant
          JOIN oauth_grants grant_row ON grant_row.id=resource_grant.grant_id
          WHERE grant_row.id=? AND grant_row.user_id=? AND grant_row.client_id=?
          AND resource_grant.resource=? AND grant_row.revoked_at IS NULL
          AND EXISTS (SELECT 1 FROM users WHERE id=? AND revoked_at IS NULL)`,
        )
        .get(
          accessToken.grantId,
          accessToken.accountId,
          accessToken.clientId,
          resourceId,
          accessToken.accountId,
        ) as { scopes: string } | undefined;
      if (!grant)
        throw new OAuthError(
          OAuthErrorCode.InvalidToken,
          'OAuth-Freigabe oder Benutzerkonto widerrufen.',
        );
      const allowedScopes = new Set(grant.scopes.split(/\s+/u).filter(Boolean));
      if (scopes.some((scope) => !allowedScopes.has(scope)))
        throw new OAuthError(
          OAuthErrorCode.InvalidToken,
          'Zugriffstoken enthält keine für diese Ressource freigegebenen Scopes.',
        );
      tokenAccounts.delete(token);
      tokenAccounts.set(token, accessToken.accountId);
      if (tokenAccounts.size > 1000) tokenAccounts.delete(tokenAccounts.keys().next().value ?? '');
      return {
        token,
        clientId: accessToken.clientId,
        scopes,
        expiresAt: accessToken.exp ?? Math.floor(Date.now() / 1000) + accessToken.remainingTTL,
        resource: erwarteteRessource,
      };
    },
  });
  const authenticate = requireBearerAuth({
    verifier: verifierFuer(new URL(resource)),
    expectedResource: new URL(resource),
    requiredScopes: [],
    resourceMetadataUrl: `${issuer}/.well-known/oauth-protected-resource/mcp`,
  });
  const missingAuthorization = (
    request: FastifyRequest,
    reply: FastifyReply,
    metadataUrl: string,
    scope: string,
  ): boolean => {
    if (request.headers.authorization) return false;
    reply.header('WWW-Authenticate', `Bearer resource_metadata="${metadataUrl}", scope="${scope}"`);
    reply.code(401).send();
    return true;
  };
  // Fastify parst den Body vor dem Route-Handler. MCP-Clients ohne Token
  // erhalten daher schon vor einer Content-Type-Prüfung die OAuth-Challenge.
  app.addHook('onRequest', async (request, reply) => {
    const pathname = new URL(request.url, issuer).pathname;
    if (!['/mcp', '/mcp/verwaltung', '/mcp/lernzentrum'].includes(pathname)) return;
    if (request.headers.authorization) return;
    const legacyLearning = pathname === '/mcp/lernzentrum';
    const metadata = legacyLearning
      ? `${issuer}/.well-known/oauth-protected-resource/mcp/lernzentrum`
      : `${issuer}/.well-known/oauth-protected-resource/mcp`;
    const scope = legacyLearning
      ? LERNZENTRUM_SCOPE
      : pathname.endsWith('/verwaltung')
        ? 'aktenplan.verwalten'
        : kanonischeMcpScopes(config);
    reply
      .header('WWW-Authenticate', `Bearer resource_metadata="${metadata}", scope="${scope}"`)
      .code(401)
      .send();
  });
  app.addHook('onResponse', (request, reply, done) => {
    const url = new URL(request.url, issuer);
    if (!['/mcp', '/mcp/verwaltung', '/mcp/lernzentrum'].includes(url.pathname)) {
      done();
      return;
    }
    const boundedHeader = (value: string | string[] | number | undefined): string | undefined => {
      if (value === undefined) return undefined;
      const selected = Array.isArray(value) ? value.join(', ') : String(value);
      return selected.replace(/[\u0000-\u001f\u007f]/gu, '').slice(0, 160);
    };
    const diagnose = mcpDiagnosen.get(request);
    const replyHeaders = reply.getHeaders();
    const status = reply.statusCode;
    const mcpProtocolVersion = boundedHeader(request.headers['mcp-protocol-version']);
    const negotiatedProtocolVersion =
      diagnose?.negotiatedProtocolVersion ?? bekannteProtokollversion(mcpProtocolVersion);
    const responseContentType =
      diagnose?.responseContentType ?? boundedHeader(replyHeaders['content-type']);
    request.log.info(
      {
        requestId: request.id,
        method: request.method,
        pathname: url.pathname,
        contentType: boundedHeader(request.headers['content-type']),
        accept: boundedHeader(request.headers.accept),
        mcpProtocolVersion,
        jsonRpcMethod: jsonRpcMethodenname(request.body),
        negotiatedProtocolVersion,
        allowedScopes: diagnose?.allowedScopes,
        toolCount: diagnose?.toolCount,
        status,
        responseContentType,
        jsonRpcResult: diagnose?.jsonRpcResult,
        jsonRpcErrorCode: diagnose?.jsonRpcErrorCode,
        errorCode:
          status === 415
            ? 'unsupported_media_type'
            : status === 401
              ? 'unauthorized'
              : status === 403
                ? 'forbidden'
                : status >= 400
                  ? 'request_failed'
                  : undefined,
        phase:
          status === 415
            ? 'content_type'
            : status === 401 || status === 403
              ? 'authorization'
              : 'mcp',
      },
      'MCP HTTP-Diagnose',
    );
    mcpDiagnosen.delete(request);
    done();
  });
  app.get('/.well-known/oauth-authorization-server', async (_request, reply) =>
    reply.header('Cache-Control', 'public, max-age=300').send({
      issuer,
      authorization_endpoint: `${issuer}/oauth/authorize`,
      token_endpoint: `${issuer}/oauth/token`,
      registration_endpoint: `${issuer}/oauth/register`,
      response_types_supported: ['code'],
      response_modes_supported: ['query'],
      grant_types_supported: ['authorization_code', 'refresh_token'],
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: ['none'],
      scopes_supported: [...MCP_RESOURCE_SCOPES],
      authorization_response_iss_parameter_supported: true,
      client_id_metadata_document_supported: false,
    }),
  );
  app.get('/.well-known/oauth-protected-resource/mcp', async (_request, reply) =>
    reply.header('Cache-Control', 'public, max-age=300').send({
      resource,
      authorization_servers: [issuer],
      bearer_methods_supported: ['header'],
      scopes_supported: [...scopesFuerRessource(issuer, resource)],
    }),
  );
  app.get('/.well-known/oauth-protected-resource/mcp/lernzentrum', async (_request, reply) =>
    reply.header('Cache-Control', 'public, max-age=300').send({
      resource: lernResource,
      authorization_servers: [issuer],
      bearer_methods_supported: ['header'],
      scopes_supported: [...scopesFuerRessource(issuer, lernResource)],
    }),
  );
  app.get('/.well-known/oauth-protected-resource/mcp-lernzentrum', async (_request, reply) =>
    reply.header('Cache-Control', 'public, max-age=300').send({
      resource: lernResource,
      authorization_servers: [issuer],
      bearer_methods_supported: ['header'],
      scopes_supported: [...scopesFuerRessource(issuer, lernResource)],
    }),
  );
  const writeAuthenticate = requireBearerAuth({
    verifier: verifierFuer(new URL(resource)),
    expectedResource: new URL(resource),
    requiredScopes: ['aktenplan.verwalten'],
    resourceMetadataUrl: `${issuer}/.well-known/oauth-protected-resource/mcp`,
  });
  const lernAuthenticate = requireBearerAuth({
    verifier: verifierFuer(new URL(lernResource)),
    expectedResource: new URL(lernResource),
    requiredScopes: [LERNZENTRUM_SCOPE],
    resourceMetadataUrl: `${issuer}/.well-known/oauth-protected-resource/mcp/lernzentrum`,
  });
  app.get('/.well-known/oauth-protected-resource/mcp-verwaltung', async (_request, reply) =>
    reply.header('Cache-Control', 'public, max-age=300').send({
      resource,
      authorization_servers: [issuer],
      bearer_methods_supported: ['header'],
      scopes_supported: ['aktenplan.verwalten'],
    }),
  );
  const handlerFuer = (
    scopes: readonly string[],
    userId: string | null,
    darfLernen: boolean,
    diagnose: McpDiagnoseStand,
  ): ReturnType<typeof createMcpHandler> =>
    createMcpHandler(() => {
      const server = new McpServer({ name: 'aktenplan', version: '0.1.0' });
      const plan = getPlan();
      if (!plan || !scopes.includes('aktenplan.read')) {
        // Fachwerkzeuge für andere explizite Scopes werden weiter unten ergänzt.
      } else {
        const tools = createAktenplanTools(plan);
        const meta = sicherheitsMeta('aktenplan.read');
        const annotations = { readOnlyHint: true, destructiveHint: false, openWorldHint: false };
        server.registerTool(
          'search_aktenplan',
          {
            description: 'Durchsucht Aktenzeichen, Bezeichnungen und zugeordnete Stichwörter.',
            inputSchema: {
              query: z.string().min(1),
              limit: z.number().int().min(1).max(50).optional(),
            },
            annotations,
            _meta: meta,
          },
          ({ query, limit }) => ({
            content: [{ type: 'text', text: JSON.stringify(tools.search_aktenplan(query, limit)) }],
          }),
        );
        server.registerTool(
          'get_aktenzeichen',
          {
            description: 'Liefert einen Aktenplaneintrag und seine Beziehungen.',
            inputSchema: { code: z.string().min(1) },
            annotations,
            _meta: meta,
          },
          ({ code }) => ({
            content: [{ type: 'text', text: JSON.stringify(tools.get_aktenzeichen(code)) }],
          }),
        );
        server.registerTool(
          'list_children',
          {
            description: 'Listet die direkten Untereinträge eines Aktenzeichens.',
            inputSchema: { code: z.string().min(1) },
            annotations,
            _meta: meta,
          },
          ({ code }) => ({
            content: [{ type: 'text', text: JSON.stringify(tools.list_children(code)) }],
          }),
        );
        server.registerTool(
          'get_ancestors',
          {
            description: 'Liefert alle übergeordneten Einträge eines Aktenzeichens.',
            inputSchema: { code: z.string().min(1) },
            annotations,
            _meta: meta,
          },
          ({ code }) => ({
            content: [{ type: 'text', text: JSON.stringify(tools.get_ancestors(code)) }],
          }),
        );
        server.registerTool(
          'search_stichwortverzeichnis',
          {
            description: 'Durchsucht das vollständige alphabetische Stichwortverzeichnis.',
            inputSchema: {
              query: z.string().min(1),
              limit: z.number().int().min(1).max(50).optional(),
            },
            annotations,
            _meta: meta,
          },
          ({ query, limit }) => ({
            content: [
              {
                type: 'text',
                text: JSON.stringify(tools.search_stichwortverzeichnis(query, limit)),
              },
            ],
          }),
        );
        server.registerTool(
          'suggest_aktenzeichen',
          {
            description:
              'Schlägt ausschließlich existierende Aktenzeichen vor und kennzeichnet Mehrdeutigkeiten.',
            inputSchema: {
              query: z.string().min(1),
              limit: z.number().int().min(1).max(20).optional(),
            },
            annotations,
            _meta: meta,
          },
          ({ query, limit }) => ({
            content: [
              { type: 'text', text: JSON.stringify(tools.suggest_aktenzeichen(query, limit)) },
            ],
          }),
        );
        server.registerTool(
          'get_aktenplan_info',
          {
            description: 'Liefert Status und Umfang des aktuell geladenen Aktenplans.',
            inputSchema: z.object({}),
            annotations,
            _meta: meta,
          },
          () => ({
            content: [{ type: 'text', text: JSON.stringify(tools.get_aktenplan_info()) }],
          }),
        );
        if (config.ABLAGE_ENABLED) {
          const auftraege = createOrchestrationTools(database);
          server.registerTool(
            'liste_auftraege',
            {
              description:
                'Listet Ablage-Aufträge mit Status und Fortschritt; nur für autorisierte Clients.',
              inputSchema: { limit: z.number().int().min(1).max(50).optional() },
              annotations,
              _meta: meta,
            },
            ({ limit }) => ({
              content: [{ type: 'text', text: JSON.stringify(auftraege.liste_auftraege(limit)) }],
            }),
          );
          server.registerTool(
            'auftrag_details',
            {
              description: 'Liefert einen Auftrag, seine geplanten Aktionen und seinen Stand.',
              inputSchema: { id: z.string().min(1).max(36) },
              annotations,
              _meta: meta,
            },
            ({ id }) => ({
              content: [{ type: 'text', text: JSON.stringify(auftraege.auftrag_details(id)) }],
            }),
          );
          server.registerTool(
            'auftrag_protokoll',
            {
              description: 'Liefert das revisionssichere Protokoll eines Ablage-Auftrags.',
              inputSchema: {
                id: z.string().min(1).max(36),
                limit: z.number().int().min(1).max(100).optional(),
              },
              annotations,
              _meta: meta,
            },
            ({ id, limit }) => ({
              content: [
                { type: 'text', text: JSON.stringify(auftraege.auftrag_protokoll(id, limit)) },
              ],
            }),
          );
        }
      }
      if (
        scopes.includes(LERNZENTRUM_SCOPE) &&
        userId &&
        darfLernen &&
        config.CLASSIFIER_LEARNING_ENABLED &&
        plan
      ) {
        const learningTools = createLearningTools(new LearningService(database, config, getPlan), {
          id: userId,
          art: 'oauth',
        });
        registriereLernwerkzeuge(server, learningTools);
      }
      if (
        scopes.includes('aktenplan.verwalten') &&
        userId &&
        config.ABLAGE_ENABLED &&
        config.ABLAGE_MCP_SCHREIBEN
      ) {
        const writeTools = createOrchestrationWriteTools(database, userId);
        const meta = sicherheitsMeta('aktenplan.verwalten');
        const annotations = { readOnlyHint: false, destructiveHint: true, openWorldHint: false };
        server.registerTool(
          'auftrag_anlegen',
          {
            description: 'Legt einen Ablage-Auftrag an; Freigaben erfordern Administratorrecht.',
            inputSchema: z.object({
              quellart: z.enum(['paperless', 'gmail', 'imap', 'datei', 'manuell']),
              quellkennung: z.string().min(1).max(64),
              objektkennung: z.string().min(1).max(256),
              profil: z.enum(INFORMATION_PROFILES),
              zweck: z.enum(JOB_PURPOSES),
              strategie: z.enum(FILING_STRATEGIES),
              trockenlauf: z.boolean().optional(),
              freigabe: z.boolean().optional(),
            }),
            annotations,
            _meta: meta,
          },
          (input) => ({
            content: [{ type: 'text', text: JSON.stringify(writeTools.auftrag_anlegen(input)) }],
          }),
        );
        const idSchema = { id: z.string().min(1).max(36) };
        server.registerTool(
          'auftrag_pausieren',
          {
            description: 'Pausiert einen fälligen Ablage-Auftrag.',
            inputSchema: idSchema,
            annotations,
            _meta: meta,
          },
          ({ id }) => ({
            content: [{ type: 'text', text: JSON.stringify(writeTools.auftrag_pausieren(id)) }],
          }),
        );
        server.registerTool(
          'auftrag_fortsetzen',
          {
            description: 'Setzt einen pausierten Ablage-Auftrag fort.',
            inputSchema: idSchema,
            annotations,
            _meta: meta,
          },
          ({ id }) => ({
            content: [{ type: 'text', text: JSON.stringify(writeTools.auftrag_fortsetzen(id)) }],
          }),
        );
        server.registerTool(
          'auftrag_abbrechen',
          {
            description: 'Bricht einen Ablage-Auftrag ab.',
            inputSchema: idSchema,
            annotations,
            _meta: meta,
          },
          ({ id }) => ({
            content: [{ type: 'text', text: JSON.stringify(writeTools.auftrag_abbrechen(id)) }],
          }),
        );
      }
      diagnose.toolCount = anzahlRegistrierterWerkzeuge(server);
      return server;
    });
  app.route({
    method: ['GET', 'POST', 'DELETE'],
    url: '/mcp',
    handler: async (request, reply) => {
      if (
        missingAuthorization(
          request,
          reply,
          `${issuer}/.well-known/oauth-protected-resource/mcp`,
          kanonischeMcpScopes(config),
        )
      )
        return reply;
      const headers = new Headers();
      for (const [name, value] of Object.entries(request.headers)) {
        if (typeof value === 'string') headers.set(name, value);
        else if (Array.isArray(value)) headers.set(name, value.join(', '));
      }
      const body = request.body === undefined ? undefined : JSON.stringify(request.body);
      const webRequest = new Request(new URL(request.url, issuer), {
        method: request.method,
        headers,
        ...(body === undefined || request.method === 'GET' || request.method === 'HEAD'
          ? {}
          : { body }),
      });
      const authInfo = await authentifiziereMcpAnfrage(
        authenticate,
        webRequest,
        `${issuer}/.well-known/oauth-protected-resource/mcp`,
        kanonischeMcpScopes(config),
      );
      if (authInfo instanceof Response) {
        for (const [name, value] of authInfo.headers) reply.header(name, value);
        return reply.code(authInfo.status).send(Buffer.from(await authInfo.arrayBuffer()));
      }
      if (request.method === 'POST' && !hatJsonContentType(request))
        return reply.code(415).send({ error: 'Nicht unterstützter Content-Type.' });
      const scopes = authInfo.scopes.filter((scope) =>
        (MCP_RESOURCE_SCOPES as readonly string[]).includes(scope),
      );
      if (scopes.length === 0)
        return reply
          .header('WWW-Authenticate', 'Bearer error="insufficient_scope"')
          .code(403)
          .send({ error: 'Keine MCP-Berechtigung freigegeben.' });
      const userId = tokenAccounts.get(authInfo.token) ?? null;
      // Ein Lernzentrum-Scope ohne passende Rolle blendet nur die
      // Lernwerkzeuge aus; die übrigen freigegebenen Fachbereiche bleiben nutzbar.
      const darfLernen =
        scopes.includes(LERNZENTRUM_SCOPE) &&
        userId !== null &&
        istBearbeiter(database, config, userId);
      if (scopes.includes('aktenplan.read') && !getPlan())
        return reply.code(503).send({ error: 'Datenbestand nicht verfügbar.' });
      const diagnose = diagnoseFuer(request);
      diagnose.allowedScopes = erlaubteKanonischeScopes(scopes, darfLernen, config);
      const response = await handlerFuer(scopes, userId, darfLernen, diagnose).fetch(webRequest, {
        authInfo,
      });
      await sendeMcpAntwort(reply, response, diagnose);
      return reply;
    },
  });
  app.route({
    method: ['GET', 'POST', 'DELETE'],
    url: '/mcp/verwaltung',
    handler: async (request, reply) => {
      if (!config.ABLAGE_ENABLED || !config.ABLAGE_MCP_SCHREIBEN)
        return reply.code(404).send({ error: 'Nicht gefunden' });
      if (
        missingAuthorization(
          request,
          reply,
          `${issuer}/.well-known/oauth-protected-resource/mcp`,
          'aktenplan.verwalten',
        )
      )
        return reply;
      const headers = new Headers();
      for (const [name, value] of Object.entries(request.headers)) {
        if (typeof value === 'string') headers.set(name, value);
        else if (Array.isArray(value)) headers.set(name, value.join(', '));
      }
      const body = request.body === undefined ? undefined : JSON.stringify(request.body);
      const webRequest = new Request(new URL(request.url, issuer), {
        method: request.method,
        headers,
        ...(body === undefined || request.method === 'GET' || request.method === 'HEAD'
          ? {}
          : { body }),
      });
      const authInfo = await authentifiziereMcpAnfrage(
        writeAuthenticate,
        webRequest,
        `${issuer}/.well-known/oauth-protected-resource/mcp`,
        'aktenplan.verwalten',
      );
      if (authInfo instanceof Response) {
        for (const [name, value] of authInfo.headers) reply.header(name, value);
        return reply.code(authInfo.status).send(Buffer.from(await authInfo.arrayBuffer()));
      }
      if (request.method === 'POST' && !hatJsonContentType(request))
        return reply.code(415).send({ error: 'Nicht unterstützter Content-Type.' });
      const userId = tokenAccounts.get(authInfo.token);
      if (!userId) return reply.code(401).send({ error: 'Benutzerkonto nicht ermittelt.' });
      const diagnose = diagnoseFuer(request);
      diagnose.allowedScopes = ['aktenplan.verwalten'];
      const tools = createOrchestrationWriteTools(database, userId);
      const writeHandler = createMcpHandler(() => {
        const server = new McpServer({ name: 'aktenplan-verwaltung', version: '0.1.0' });
        const meta = sicherheitsMeta('aktenplan.verwalten');
        const annotations = { readOnlyHint: false, destructiveHint: true, openWorldHint: false };
        server.registerTool(
          'auftrag_anlegen',
          {
            description:
              'Legt einen Ablage-Auftrag an. Trockenlauf ist voreingestellt; Freigaben brauchen Administratorrecht.',
            inputSchema: z.object({
              quellart: z.enum(['paperless', 'gmail', 'imap', 'datei', 'manuell']),
              quellkennung: z.string().min(1).max(64),
              objektkennung: z.string().min(1).max(256),
              profil: z.enum(INFORMATION_PROFILES),
              zweck: z.enum(JOB_PURPOSES),
              strategie: z.enum(FILING_STRATEGIES),
              trockenlauf: z.boolean().optional(),
              freigabe: z.boolean().optional(),
            }),
            annotations,
            _meta: meta,
          },
          (input) => ({
            content: [{ type: 'text', text: JSON.stringify(tools.auftrag_anlegen(input)) }],
          }),
        );
        const idSchema = { id: z.string().min(1).max(36) };
        server.registerTool(
          'auftrag_pausieren',
          {
            description: 'Pausiert einen fälligen Ablage-Auftrag.',
            inputSchema: idSchema,
            annotations,
            _meta: meta,
          },
          ({ id }) => ({
            content: [{ type: 'text', text: JSON.stringify(tools.auftrag_pausieren(id)) }],
          }),
        );
        server.registerTool(
          'auftrag_fortsetzen',
          {
            description: 'Setzt einen pausierten Ablage-Auftrag fort.',
            inputSchema: idSchema,
            annotations,
            _meta: meta,
          },
          ({ id }) => ({
            content: [{ type: 'text', text: JSON.stringify(tools.auftrag_fortsetzen(id)) }],
          }),
        );
        server.registerTool(
          'auftrag_abbrechen',
          {
            description: 'Bricht einen Ablage-Auftrag ab.',
            inputSchema: idSchema,
            annotations,
            _meta: meta,
          },
          ({ id }) => ({
            content: [{ type: 'text', text: JSON.stringify(tools.auftrag_abbrechen(id)) }],
          }),
        );
        diagnose.toolCount = anzahlRegistrierterWerkzeuge(server);
        return server;
      });
      const response = await writeHandler.fetch(webRequest, { authInfo });
      await sendeMcpAntwort(reply, response, diagnose);
      return reply;
    },
  });
  app.route({
    method: ['GET', 'POST', 'DELETE'],
    url: '/mcp/lernzentrum',
    handler: async (request, reply) => {
      if (!config.CLASSIFIER_LEARNING_ENABLED)
        return reply.code(404).send({ error: 'Nicht gefunden' });
      if (
        missingAuthorization(
          request,
          reply,
          `${issuer}/.well-known/oauth-protected-resource/mcp/lernzentrum`,
          LERNZENTRUM_SCOPE,
        )
      )
        return reply;
      const headers = new Headers();
      for (const [name, value] of Object.entries(request.headers)) {
        if (typeof value === 'string') headers.set(name, value);
        else if (Array.isArray(value)) headers.set(name, value.join(', '));
      }
      const body = request.body === undefined ? undefined : JSON.stringify(request.body);
      const webRequest = new Request(new URL(request.url, issuer), {
        method: request.method,
        headers,
        ...(body === undefined || request.method === 'GET' || request.method === 'HEAD'
          ? {}
          : { body }),
      });
      const authInfo = await authentifiziereMcpAnfrage(
        lernAuthenticate,
        webRequest,
        `${issuer}/.well-known/oauth-protected-resource/mcp/lernzentrum`,
        LERNZENTRUM_SCOPE,
      );
      if (authInfo instanceof Response) {
        for (const [name, value] of authInfo.headers) reply.header(name, value);
        return reply.code(authInfo.status).send(Buffer.from(await authInfo.arrayBuffer()));
      }
      if (request.method === 'POST' && !hatJsonContentType(request))
        return reply.code(415).send({ error: 'Nicht unterstützter Content-Type.' });
      const userId = tokenAccounts.get(authInfo.token);
      if (!userId) return reply.code(401).send({ error: 'Benutzerkonto nicht ermittelt.' });
      if (!istBearbeiter(database, config, userId))
        return reply.code(403).send({ error: 'Keine Berechtigung für das Lernzentrum.' });
      if (!getPlan()) return reply.code(503).send({ error: 'Datenbestand nicht verfügbar.' });
      const diagnose = diagnoseFuer(request);
      diagnose.allowedScopes = [LERNZENTRUM_SCOPE];
      const tools = createLearningTools(new LearningService(database, config, getPlan), {
        id: userId,
        art: 'oauth',
      });
      const handler = createMcpHandler(() => {
        const server = new McpServer({ name: 'aktenplan-lernzentrum', version: '0.1.0' });
        const meta = sicherheitsMeta(LERNZENTRUM_SCOPE);
        const lesend = { readOnlyHint: true, destructiveHint: false, openWorldHint: false };
        const schreibend = { readOnlyHint: false, destructiveHint: true, openWorldHint: false };
        server.registerTool(
          'lernvorschlaege_auflisten',
          {
            description:
              'Listet Lernvorschläge stabil mit Gesamtzahl, Filtern und Versionen; offene Konflikte sind auffindbar.',
            inputSchema: lernSchemas.lernvorschlaege_auflisten,
            annotations: lesend,
            _meta: meta,
          },
          (input) => tools.lernvorschlaege_auflisten(input),
        );
        server.registerTool(
          'lernvorschlag_details',
          {
            description:
              'Liefert Begriff, Ziel, Alternativen, Stichwortzuordnungen, Belege, Konfliktgrund und Freigabehindernisse.',
            inputSchema: lernSchemas.lernvorschlag_details,
            annotations: lesend,
            _meta: meta,
          },
          (input) => tools.lernvorschlag_details(input),
        );
        server.registerTool(
          'lernvorschlag_bearbeiten',
          {
            description: 'Korrigiert Begriff oder Ziel eines Vorschlags unter erneuter Prüfung.',
            inputSchema: lernSchemas.lernvorschlag_bearbeiten,
            annotations: schreibend,
            _meta: meta,
          },
          (input) => tools.lernvorschlag_bearbeiten(input),
        );
        server.registerTool(
          'lernvorschlaege_entscheiden',
          {
            description:
              'Lehnt Vorschläge ab, ignoriert sie dauerhaft oder öffnet sie atomar mit Begründung wieder.',
            inputSchema: lernSchemas.lernvorschlaege_entscheiden,
            annotations: schreibend,
            _meta: meta,
          },
          (input) => tools.lernvorschlaege_entscheiden(input),
        );
        server.registerTool(
          'lernkonflikt_aufloesen',
          {
            description:
              'Löst einen Zielkonflikt fachlich auf und meldet verbleibende Alternativen und Freigabefähigkeit; ohne Commit.',
            inputSchema: lernSchemas.lernkonflikt_aufloesen,
            annotations: schreibend,
            _meta: meta,
          },
          (input) => tools.lernkonflikt_aufloesen(input),
        );
        server.registerTool(
          'lernvorschlaege_vorschau',
          {
            description:
              'Zeigt konkrete Änderungen und Blocker für explizit ausgewählte Vorschläge, ohne zu schreiben.',
            inputSchema: lernSchemas.lernvorschlaege_vorschau,
            annotations: lesend,
            _meta: meta,
          },
          (input) => tools.lernvorschlaege_vorschau(input),
        );
        server.registerTool(
          'lernvorschlaege_uebernehmen',
          {
            description:
              'Veröffentlicht freigabefähige Stichwörter explizit ausgewählter IDs in genau einem Commit über den bestehenden Publisher.',
            inputSchema: lernSchemas.lernvorschlaege_uebernehmen,
            annotations: schreibend,
            _meta: meta,
          },
          (input) => tools.lernvorschlaege_uebernehmen(input),
        );
        diagnose.toolCount = anzahlRegistrierterWerkzeuge(server);
        return server;
      });
      const response = await handler.fetch(webRequest, { authInfo });
      await sendeMcpAntwort(reply, response, diagnose);
      return reply;
    },
  });
}
