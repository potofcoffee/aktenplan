import {
  createMcpHandler,
  McpServer,
  OAuthError,
  OAuthErrorCode,
  requireBearerAuth,
} from '@modelcontextprotocol/server';
import { z } from 'zod';
import { once } from 'node:events';
import type { FastifyInstance } from 'fastify';
import type { AppConfig } from '../config/env.js';
import type { PlanService } from '../data/index.js';
import { createOrchestrationTools } from '../orchestration/mcp.js';
import { createAktenplanTools } from './tools.js';
import type Database from 'better-sqlite3';
import type Provider from 'oidc-provider';
import type { AuthInfo } from '@modelcontextprotocol/server';

/** Registriert die OAuth-Discovery-Dokumente und den zunächst fail-closed MCP-Endpunkt. */
export function registerMcpHttp(
  app: FastifyInstance,
  database: Database.Database,
  config: AppConfig,
  getPlan: () => PlanService | null,
  provider: Provider,
): void {
  const issuer = config.APP_URL.replace(/\/$/, '');
  const resource = `${issuer}/mcp`;
  const verifier = {
    async verifyAccessToken(token: string): Promise<AuthInfo> {
      const accessToken = await provider.AccessToken.find(token);
      if (
        !accessToken ||
        accessToken.isExpired ||
        (Array.isArray(accessToken.aud)
          ? !accessToken.aud.includes(resource)
          : accessToken.aud !== resource) ||
        !accessToken.client
      )
        throw new OAuthError(
          OAuthErrorCode.InvalidToken,
          'Zugriffstoken ungültig oder abgelaufen.',
        );
      const scopes = (accessToken.scope ?? '').split(/\s+/).filter(Boolean);
      const grant = database
        .prepare(
          `SELECT 1 FROM oauth_grants WHERE id=? AND user_id=? AND client_id=? AND resource=?
          AND revoked_at IS NULL AND EXISTS (SELECT 1 FROM users WHERE id=? AND revoked_at IS NULL)`,
        )
        .get(
          accessToken.grantId,
          accessToken.accountId,
          accessToken.client.clientId,
          resource,
          accessToken.accountId,
        );
      if (!grant)
        throw new OAuthError(
          OAuthErrorCode.InvalidToken,
          'OAuth-Freigabe oder Benutzerkonto widerrufen.',
        );
      return {
        token,
        clientId: accessToken.client.clientId,
        scopes,
        expiresAt: accessToken.exp ?? Math.floor(Date.now() / 1000) + accessToken.remainingTTL,
        resource: new URL(resource),
      };
    },
  };
  const authenticate = requireBearerAuth({
    verifier,
    expectedResource: new URL(resource),
    requiredScopes: ['aktenplan.read'],
    resourceMetadataUrl: `${issuer}/.well-known/oauth-protected-resource/mcp`,
  });
  app.get('/.well-known/oauth-authorization-server', async (_request, reply) =>
    reply.header('Cache-Control', 'public, max-age=300').send({
      issuer,
      authorization_endpoint: `${issuer}/oauth/authorize`,
      token_endpoint: `${issuer}/oauth/token`,
      registration_endpoint: `${issuer}/oauth/register`,
      response_types_supported: ['code'],
      response_modes_supported: ['query'],
      grant_types_supported: ['authorization_code'],
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: ['none'],
      scopes_supported: ['aktenplan.read'],
      client_id_metadata_document_supported: false,
    }),
  );
  app.get('/.well-known/oauth-protected-resource/mcp', async (_request, reply) =>
    reply.header('Cache-Control', 'public, max-age=300').send({
      resource,
      authorization_servers: [issuer],
      bearer_methods_supported: ['header'],
      scopes_supported: ['aktenplan.read'],
    }),
  );
  const handler = createMcpHandler(() => {
    const server = new McpServer({ name: 'aktenplan', version: '0.1.0' });
    const plan = getPlan();
    if (!plan) return server;
    const tools = createAktenplanTools(plan);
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
      },
      ({ query, limit }) => ({
        content: [
          { type: 'text', text: JSON.stringify(tools.search_stichwortverzeichnis(query, limit)) },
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
      },
      ({ query, limit }) => ({
        content: [{ type: 'text', text: JSON.stringify(tools.suggest_aktenzeichen(query, limit)) }],
      }),
    );
    server.registerTool(
      'get_aktenplan_info',
      {
        description: 'Liefert Status und Umfang des aktuell geladenen Aktenplans.',
        inputSchema: z.object({}),
        annotations,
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
        },
        ({ id, limit }) => ({
          content: [{ type: 'text', text: JSON.stringify(auftraege.auftrag_protokoll(id, limit)) }],
        }),
      );
    }
    return server;
  });
  app.route({
    method: ['GET', 'POST', 'DELETE'],
    url: '/mcp',
    handler: async (request, reply) => {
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
      const authInfo = await authenticate(webRequest);
      if (authInfo instanceof Response) {
        for (const [name, value] of authInfo.headers) reply.header(name, value);
        return reply.code(authInfo.status).send(Buffer.from(await authInfo.arrayBuffer()));
      }
      if (!getPlan()) return reply.code(503).send({ error: 'Datenbestand nicht verfügbar.' });
      const response = await handler.fetch(webRequest, { authInfo });
      for (const [name, value] of response.headers) reply.header(name, value);
      reply.hijack();
      reply.raw.writeHead(response.status);
      if (response.body) {
        for await (const chunk of response.body) {
          if (!reply.raw.write(Buffer.from(chunk))) await once(reply.raw, 'drain');
        }
      }
      reply.raw.end();
      return reply;
    },
  });
}
