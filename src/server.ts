import { randomUUID } from 'node:crypto';
import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import helmet from '@fastify/helmet';
import formbody from '@fastify/formbody';
import rateLimit from '@fastify/rate-limit';
import middie from '@fastify/middie';
import { config, learningIntervalSeconds } from './config/env.js';
import { DataRepository } from './data/git.js';
import { createPlanService, type PlanService } from './data/index.js';
import type { PlanSnapshot } from './data/types.js';
import { openDatabase } from './security/database.js';
import { registerRoutes } from './http/routes.js';
import { registerClassifierRoutes } from './classifier/routes.js';
import { registerPlaygroundRoutes } from './classifier/playground.js';
import { validatePushPayload, verifyGithubSignature } from './security/webhook.js';
import { registerMcpHttp } from './mcp/http.js';
import { withSyncLock } from './security/sync-lock.js';
import { createOAuthProvider, pruefeMcpAutorisierung } from './security/oauth-provider.js';
import { oauthDcrDiagnose } from './security/oauth-diagnostics.js';
import { registerOAuthInteractionRoutes } from './security/auth.js';
import { registerLearningRoutes } from './learning/routes.js';
import { registerAsnRoutes } from './asn/routes.js';
import { LearningStore } from './learning/store.js';
import { createOrchestration } from './orchestration/index.js';
import { createAutoArchivierung } from './autoarchive/index.js';
import { automaticKeywordChanges, publishLearningChange } from './learning/publisher.js';
import { normalizeTerm } from './learning/normalize.js';
import {
  claimPendingSyncJobs,
  finishSyncJobs,
  recoverInterruptedSyncJobs,
} from './security/sync-queue.js';

const app = Fastify({
  logger: {
    level: config.NODE_ENV === 'production' ? 'info' : 'debug',
    redact: [
      'req.url',
      'req.headers.cookie',
      'req.headers.authorization',
      'req.headers.x-hub-signature-256',
    ],
  },
  bodyLimit: 256 * 1024,
  trustProxy: config.NODE_ENV === 'production',
});
await app.register(cookie);
await app.register(formbody);
await app.register(helmet, {
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      styleSrc: ["'self'"],
      scriptSrc: ["'self'"],
      imgSrc: ["'self'", 'data:'],
      objectSrc: ["'none'"],
      frameAncestors: ["'none'"],
    },
  },
});
await app.register(rateLimit, { max: config.AKTENPLAN_RATE_LIMIT_MAX, timeWindow: '1 minute' });
await app.register(middie);
const database = await openDatabase(config.DATA_DIR);
const recoveredSyncJobs = recoverInterruptedSyncJobs(database);
const repository = new DataRepository(config);
const oauthProvider = await createOAuthProvider(database, config);
oauthProvider.on('registration_create.error', (context, error) => {
  const issuer = config.APP_URL.replace(/\/$/u, '');
  const url = new URL(context.url, issuer);
  const rawCode = 'error' in error ? error.error : undefined;
  const rawDescription = 'error_description' in error ? error.error_description : undefined;
  const diagnose = oauthDcrDiagnose(rawDescription, context.oidc.body);
  const incomingRequestId = context.req.headers['x-request-id'];
  const requestId =
    typeof incomingRequestId === 'string' && /^[A-Za-z0-9._-]{1,128}$/u.test(incomingRequestId)
      ? incomingRequestId
      : randomUUID();
  context.set('x-request-id', requestId);
  const errorCode =
    typeof rawCode === 'string' && /^[a-z0-9_]{1,48}$/u.test(rawCode)
      ? rawCode
      : 'registration_rejected';
  const header = (value: string | string[] | undefined): string | undefined => {
    const selected = Array.isArray(value) ? value.join(', ') : value;
    return selected?.replace(/[\u0000-\u001f\u007f]/gu, '').slice(0, 160);
  };
  app.log.warn(
    {
      requestId,
      method: context.req.method,
      pathname: url.pathname,
      contentType: header(context.req.headers['content-type']),
      accept: header(context.req.headers.accept),
      status:
        'statusCode' in error && typeof error.statusCode === 'number' ? error.statusCode : 400,
      errorCode,
      dcrReason: diagnose.reason,
      dcrField: diagnose.field,
      grantTypes: diagnose.grantTypes,
      responseTypes: diagnose.responseTypes,
      tokenEndpointAuthMethods: diagnose.tokenEndpointAuthMethods,
      scopes: diagnose.scopes,
      redirectUris: diagnose.redirectUris,
      phase: 'dynamic_client_registration',
    },
    'OAuth-Clientregistrierung abgelehnt',
  );
});
const oauthMiddleware = oauthProvider.callback();
app.use('/oauth', (request, response, next) => {
  const issuer = config.APP_URL.replace(/\/$/u, '');
  const oauthUrl = new URL(request.url ?? '/', issuer);
  if (oauthUrl.pathname.endsWith('/authorize')) {
    const fehler = pruefeMcpAutorisierung(
      issuer,
      oauthUrl.searchParams.getAll('resource'),
      oauthUrl.searchParams.get('scope'),
    );
    if (fehler) {
      const requestId = randomUUID();
      const boundedHeader = (value: string | string[] | undefined): string | undefined => {
        const selected = Array.isArray(value) ? value.join(', ') : value;
        return selected?.replace(/[\u0000-\u001f\u007f]/gu, '').slice(0, 160);
      };
      app.log.warn(
        {
          requestId,
          method: request.method,
          pathname: oauthUrl.pathname,
          contentType: boundedHeader(request.headers['content-type']),
          accept: boundedHeader(request.headers.accept),
          status: 400,
          errorCode: fehler,
          phase: 'authorization_precheck',
        },
        'OAuth-Autorisierungsanfrage abgelehnt',
      );
      response.statusCode = 400;
      response.setHeader('x-request-id', requestId);
      response.setHeader('content-type', 'application/json; charset=utf-8');
      response.end(JSON.stringify({ error: fehler }));
      return;
    }
  }
  void oauthMiddleware(request, response).catch(next);
});

app.get('/health', async (_request, reply) =>
  reply
    .header('Cache-Control', 'no-store')
    .send({ status: 'ok', datenstand: repository.snapshot?.commit ?? null }),
);
app.decorateRequest('rawBody', null);
app.addContentTypeParser('application/json', { parseAs: 'buffer' }, (request, body, done) => {
  const rawBody = Buffer.isBuffer(body) ? body : Buffer.from('');
  request.rawBody = rawBody;
  try {
    done(null, JSON.parse(rawBody.toString('utf8')) as unknown);
  } catch {
    done(new Error('Ungültiges JSON'));
  }
});
app.post('/webhooks/github', async (request, reply) => {
  if (!config.AKTENPLAN_WEBHOOK_ENABLED || !config.AKTENPLAN_WEBHOOK_SECRET)
    return reply.code(404).send({ fehler: 'Nicht gefunden' });
  const rawBody = request.rawBody ?? Buffer.from('');
  if (
    !verifyGithubSignature(
      rawBody,
      typeof request.headers['x-hub-signature-256'] === 'string'
        ? request.headers['x-hub-signature-256']
        : undefined,
      config.AKTENPLAN_WEBHOOK_SECRET,
    )
  )
    return reply.code(401).send({ fehler: 'Ungültige Signatur' });
  const event = request.headers['x-github-event'];
  if (event === 'ping') return reply.code(200).send({ status: 'ok' });
  if (event !== 'push') return reply.code(202).send({ status: 'ignoriert' });
  let payload: unknown;
  try {
    payload = JSON.parse(rawBody.toString('utf8')) as unknown;
  } catch {
    return reply.code(400).send({ fehler: 'Ungültige Nutzdaten' });
  }
  if (!validatePushPayload(payload, config.AKTENPLAN_REPOSITORY_ID, config.AKTENPLAN_BRANCH))
    return reply.code(202).send({ status: 'ignoriert' });
  const deliveryId = request.headers['x-github-delivery'];
  if (typeof deliveryId !== 'string' || deliveryId.length > 128)
    return reply.code(400).send({ fehler: 'Ungültige Zustellungskennung' });
  const inserted = database
    .prepare('INSERT OR IGNORE INTO sync_jobs(delivery_id, requested_at) VALUES (?, ?)')
    .run(deliveryId, new Date().toISOString());
  return reply
    .code(inserted.changes === 1 ? 202 : 200)
    .send({ status: inserted.changes === 1 ? 'vorgemerkt' : 'bereits bekannt' });
});

let cachedSnapshot: PlanSnapshot | null = null;
let activePlan: PlanService | null = null;
const currentPlan = (): PlanService | null => {
  const snapshot = repository.snapshot;
  if (!snapshot) return null;
  if (snapshot !== cachedSnapshot) {
    cachedSnapshot = snapshot;
    activePlan = createPlanService(snapshot);
  }
  return activePlan;
};
registerRoutes(app, database, config, currentPlan);
registerClassifierRoutes(app, config, currentPlan, database);
registerPlaygroundRoutes(app, database, config, currentPlan);
registerLearningRoutes(app, database, config, currentPlan);
registerAsnRoutes(app, database, config);
const orchestration = createOrchestration(config, database, currentPlan);
orchestration?.registerRoutes(app);
const recoveredOrchestrationJobs = orchestration?.recover() ?? 0;
const autoarchivierung = createAutoArchivierung(config, database, currentPlan);
autoarchivierung?.registerRoutes(app);
const recoveredAutoArchiveJobs = autoarchivierung?.recover() ?? 0;
registerOAuthInteractionRoutes(app, database, config, oauthProvider);
registerMcpHttp(app, database, config, currentPlan, oauthProvider);

app.setNotFoundHandler((_request, reply) =>
  reply.code(404).header('Cache-Control', 'no-store').send({ fehler: 'Nicht gefunden' }),
);
app.setErrorHandler((error, request, reply) => {
  request.log.error({ err: error }, 'Anfrage fehlgeschlagen');
  const statusCodeValue: unknown = (error as { statusCode?: unknown }).statusCode;
  const statusCode =
    typeof statusCodeValue === 'number' &&
    Number.isInteger(statusCodeValue) &&
    statusCodeValue >= 400 &&
    statusCodeValue < 600
      ? statusCodeValue
      : 500;
  const fehler =
    statusCode === 429 ? 'Zu viele Anfragen. Bitte später erneut versuchen.' : 'Interner Fehler';
  void reply.code(statusCode).header('Cache-Control', 'no-store').send({ fehler });
});

let syncRunning = false;
let learningRunning = false;
const learningRepoId = (
  config.AKTENPLAN_REPOSITORY_ID || config.AKTENPLAN_REPOSITORY
).toLocaleLowerCase('en');
async function runLearningBatch(): Promise<void> {
  if (
    !config.CLASSIFIER_LEARNING_ENABLED ||
    !config.CLASSIFIER_LEARNING_AUTO_COMMIT ||
    !learningRepoId ||
    learningRunning
  )
    return;
  const plan = currentPlan();
  if (!plan) return;
  learningRunning = true;
  const store = new LearningStore(database, learningRepoId);
  try {
    const state = store.state();
    const interval = learningIntervalSeconds(config.CLASSIFIER_LEARNING_COMMIT_INTERVAL) * 1000;
    if (!Number.isFinite(interval) || interval < 60_000) return;
    if (!state.lastBatchAt) {
      store.setState(null, true);
      return;
    }
    if (Date.now() - Date.parse(state.lastBatchAt) < interval) return;
    const proposals = store.list({ status: 'offen', haeufigkeit: '3+' });
    const changes = automaticKeywordChanges(
      plan.snapshot,
      proposals,
      config.CLASSIFIER_LEARNING_MIN_EVIDENCE,
    );
    if (changes.length === 0) {
      store.setState(null, true);
      return;
    }
    const eligible = new Set(
      changes
        .filter(
          (change): change is Extract<typeof change, { kind: 'stichwort' }> =>
            change.kind === 'stichwort',
        )
        .map((change) => `${normalizeTerm(change.term)}\0${change.targetCode}`),
    );
    const ids = proposals
      .filter((proposal) =>
        eligible.has(`${normalizeTerm(proposal.termLabel)}\0${proposal.targetCode}`),
      )
      .map((proposal) => proposal.id);
    const sha = await publishLearningChange(config, changes, true);
    store.markCommitted(ids, sha);
    store.setState(null, true);
  } catch {
    store.setState('Git-Übernahme fehlgeschlagen; Vorschläge bleiben erhalten.');
  } finally {
    learningRunning = false;
  }
}

setInterval(() => {
  void runLearningBatch();
}, 60_000).unref();

async function runSyncJob(): Promise<void> {
  if (syncRunning) return;
  syncRunning = true;
  try {
    try {
      await withSyncLock(database, async () => {
        const deliveries = claimPendingSyncJobs(database);
        if (deliveries.length === 0) return;
        try {
          await repository.synchronize();
          finishSyncJobs(database, deliveries);
        } catch (error) {
          finishSyncJobs(
            database,
            deliveries,
            error instanceof Error ? error.message : 'Synchronisationsfehler',
          );
          app.log.error({ deliveryCount: deliveries.length }, 'Synchronisation fehlgeschlagen');
        }
      });
    } catch (error) {
      app.log.error({ err: error }, 'Synchronisationssperre fehlgeschlagen');
    }
  } finally {
    syncRunning = false;
  }
}

await app.listen({ host: '0.0.0.0', port: config.APP_PORT });
if (recoveredSyncJobs > 0)
  app.log.info({ count: recoveredSyncJobs }, 'Unterbrochene Synchronisationsaufträge vorgemerkt.');
if (recoveredOrchestrationJobs > 0)
  app.log.info(
    { count: recoveredOrchestrationJobs },
    'Unterbrochene Ablage-Aufträge wieder aufgenommen.',
  );
if (recoveredAutoArchiveJobs > 0)
  app.log.info(
    { count: recoveredAutoArchiveJobs },
    'Unterbrochene Autoarchivierungs-Aufträge wieder aufgenommen.',
  );
try {
  await repository.initialize();
  if (config.AKTENPLAN_SYNC_INTERVAL > 0)
    setInterval(() => {
      void runSyncJob();
    }, config.AKTENPLAN_SYNC_INTERVAL * 1000).unref();
} catch {
  app.log.error(
    'Initialer Datenabgleich fehlgeschlagen; es werden keine Fachinhalte ausgeliefert.',
  );
}
setInterval(() => {
  void runSyncJob();
}, 2_000).unref();

if (orchestration) {
  setInterval(() => {
    void orchestration.tick();
  }, 2_000).unref();
  setInterval(() => {
    void orchestration.scanMailboxes();
  }, 10_000).unref();
  if (config.ABLAGE_SCHEDULER_INTERVALL > 0)
    setInterval(() => {
      void orchestration.enqueue();
    }, config.ABLAGE_SCHEDULER_INTERVALL * 1000).unref();
}

if (autoarchivierung) {
  const intervall = Math.max(autoarchivierung.config.intervallSekunden, 60) * 1000;
  setInterval(() => {
    void autoarchivierung.enqueue().catch(() => undefined);
  }, intervall).unref();
  setInterval(() => {
    void autoarchivierung.tick().catch(() => undefined);
  }, 2_000).unref();
  setInterval(() => {
    autoarchivierung.reclassify();
  }, intervall).unref();
}

const stop = async (): Promise<void> => {
  database.close();
  await app.close();
  process.exit(0);
};
process.on('SIGINT', () => {
  void stop();
});
process.on('SIGTERM', () => {
  void stop();
});

declare module 'fastify' {
  interface FastifyRequest {
    rawBody: Buffer | null;
  }
}
