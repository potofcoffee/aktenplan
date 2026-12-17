import type { FastifyInstance, FastifyRequest } from 'fastify';
import type Database from 'better-sqlite3';
import { z } from 'zod';
import type { AppConfig } from '../config/env.js';
import type { PlanService } from '../data/index.js';
import { getUserSession, type UserSession } from '../security/auth.js';
import {
  createInteractionCsrfToken,
  isSameOrigin,
  verifyInteractionCsrfToken,
} from '../security/origin.js';
import { renderLayout } from '../ui/layout.js';
import type { ManuelleQuelle } from './adapters.js';
import type { GmailOAuth } from './gmail.js';
import { parseInformationObject } from './normalize.js';
import {
  cancelJob,
  createJob,
  getJob,
  jobCounts,
  listActions,
  listAudit,
  listIndex,
  listJobs,
  pauseJob,
  resumeJob,
} from './store.js';
import { FILING_STRATEGIES, INFORMATION_PROFILES, JOB_PURPOSES, SOURCE_KINDS } from './types.js';

const CSRF_CONTEXT = 'auftraege';

const escapeHtml = (value: string): string =>
  value.replace(
    /[&<>"']/gu,
    (character) =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character] ??
      character,
  );

const createSchema = z
  .object({
    quellart: z.enum(SOURCE_KINDS),
    quellkennung: z
      .string()
      .min(1)
      .max(64)
      .regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/u),
    objektkennung: z.string().min(1).max(256),
    profil: z.enum(INFORMATION_PROFILES),
    zweck: z.enum(JOB_PURPOSES),
    strategie: z.enum(FILING_STRATEGIES),
    trockenlauf: z.string().optional(),
    freigabe: z.string().optional(),
    titel: z.string().max(500).optional(),
    inhalt: z.string().max(700_000).optional(),
    csrf: z.string().max(200).optional(),
  })
  .strict();

const actionSchema = z
  .object({
    aktion: z.enum(['pausieren', 'fortsetzen', 'abbrechen']),
    csrf: z.string().max(200).optional(),
  })
  .strict();

function allowed(
  request: FastifyRequest,
  csrf: string | undefined,
  user: UserSession,
  config: AppConfig,
): boolean {
  if (isSameOrigin(request.headers, config.APP_URL)) return true;
  return (
    csrf !== undefined && verifyInteractionCsrfToken(csrf, CSRF_CONTEXT, user.id, config.APP_SECRET)
  );
}

function wantsJson(request: FastifyRequest): boolean {
  return (request.headers.accept ?? '').includes('application/json');
}

function page(content: string, user: UserSession, config: AppConfig): string {
  return renderLayout({ title: 'Ablage-Aufträge', active: 'auftraege', user, config, content });
}

function statusBadge(status: string): string {
  return `<span class="badge text-bg-secondary">${escapeHtml(status)}</span>`;
}

function renderJobsPage(
  database: Database.Database,
  config: AppConfig,
  user: UserSession,
  gmail: boolean,
): string {
  const counts = jobCounts(database);
  const jobs = listJobs(database, 100);
  const token = createInteractionCsrfToken(CSRF_CONTEXT, user.id, config.APP_SECRET);
  const summary = Object.entries(counts)
    .map(([status, count]) => `<li><strong>${escapeHtml(status)}:</strong> ${count}</li>`)
    .join('');
  const rows = jobs
    .map(
      (job) =>
        `<tr><td class="font-monospace">${escapeHtml(job.id.slice(0, 8))}</td><td>${escapeHtml(job.reference.kind)}:${escapeHtml(job.reference.sourceId)}</td><td>${escapeHtml(job.purpose)}</td><td>${statusBadge(job.status)}</td><td>${escapeHtml(job.progress || '—')}</td><td>${job.attempts}/${job.maxAttempts}</td><td>${job.costEuro.toFixed(4)} €</td><td>${escapeHtml(job.classificationCode ?? '—')}</td><td>${escapeHtml(job.reviewReason ?? job.lastError ?? '')}</td><td><form method="post" action="/auftraege/${encodeURIComponent(job.id)}/aktion" class="d-flex gap-1 flex-wrap"><input type="hidden" name="csrf" value="${escapeHtml(token)}"><button class="btn btn-sm btn-outline-secondary" type="submit" name="aktion" value="pausieren" ${job.status === 'pausiert' || job.status === 'erledigt' ? 'disabled' : ''}>Pausieren</button><button class="btn btn-sm btn-outline-secondary" type="submit" name="aktion" value="fortsetzen" ${job.status !== 'pausiert' ? 'disabled' : ''}>Fortsetzen</button><button class="btn btn-sm btn-outline-danger" type="submit" name="aktion" value="abbrechen" ${['erledigt', 'abgebrochen', 'fehlgeschlagen'].includes(job.status) ? 'disabled' : ''}>Abbrechen</button></form></td></tr>`,
    )
    .join('');
  const options = (values: readonly string[]): string =>
    values
      .map((value) => `<option value="${escapeHtml(value)}">${escapeHtml(value)}</option>`)
      .join('');
  return page(
    `<section class="card mb-4" aria-labelledby="auftraege-heading"><div class="card-body"><h1 class="h3" id="auftraege-heading">Ablage-Aufträge</h1><p class="text-body-secondary">Klassifikation und Ablage laufen unabhängig von der Browser-Sitzung. Ein Trockenlauf verändert keine Zielsysteme; Änderungen brauchen eine ausdrückliche Freigabe.</p><ul class="list-unstyled d-flex flex-wrap gap-3">${summary}</ul></div></section>
    ${
      gmail && user.isAdmin
        ? `<section class="card mb-4" aria-labelledby="gmail-heading"><div class="card-body"><h2 class="h4" id="gmail-heading">Gmail-Postfach</h2><p class="text-body-secondary">Die Freigabe erfolgt über Google OAuth mit PKCE. Zugangsdaten werden verschlüsselt gespeichert und können jederzeit getrennt werden.</p><a class="btn btn-outline-primary" href="/auftraege/quellen/gmail/verbinden">Postfach verbinden</a><form method="post" action="/auftraege/quellen/gmail/trennen" class="d-inline"><input type="hidden" name="csrf" value="${escapeHtml(token)}"><button class="btn btn-outline-danger" type="submit">Freigabe trennen</button></form></div></section>`
        : ''
    }
    <section class="card mb-4" aria-labelledby="auftrag-neu-heading"><div class="card-body"><h2 class="h4" id="auftrag-neu-heading">Auftrag anlegen</h2><form method="post" action="/auftraege" class="row g-3"><input type="hidden" name="csrf" value="${escapeHtml(token)}"><div class="col-md-4"><label class="form-label" for="quellart">Quellart</label><select class="form-select" id="quellart" name="quellart" required>${options(SOURCE_KINDS)}</select></div><div class="col-md-4"><label class="form-label" for="quellkennung">Quellkennung</label><input class="form-control" id="quellkennung" name="quellkennung" maxlength="64" required></div><div class="col-md-4"><label class="form-label" for="objektkennung">Objektkennung</label><input class="form-control" id="objektkennung" name="objektkennung" maxlength="256" required></div><div class="col-md-4"><label class="form-label" for="profil">Profil</label><select class="form-select" id="profil" name="profil" required>${options(INFORMATION_PROFILES)}</select></div><div class="col-md-4"><label class="form-label" for="zweck">Zweck</label><select class="form-select" id="zweck" name="zweck" required>${options(JOB_PURPOSES)}</select></div><div class="col-md-4"><label class="form-label" for="strategie">Strategie</label><select class="form-select" id="strategie" name="strategie" required>${options(FILING_STRATEGIES)}</select></div><div class="col-md-6"><label class="form-label" for="titel">Titel (nur manuelle Quelle)</label><input class="form-control" id="titel" name="titel" maxlength="500"></div><div class="col-md-6"><label class="form-label" for="inhalt">Text (nur manuelle Quelle)</label><textarea class="form-control" id="inhalt" name="inhalt" rows="2" maxlength="700000"></textarea></div><div class="col-12 form-check"><input class="form-check-input" type="checkbox" id="trockenlauf" name="trockenlauf" value="1" checked><label class="form-check-label" for="trockenlauf">Trockenlauf (keine Änderungen an Zielsystemen)</label></div><div class="col-12 form-check"><input class="form-check-input" type="checkbox" id="freigabe" name="freigabe" value="1"><label class="form-check-label" for="freigabe">Änderungen an Zielsystemen ausdrücklich freigeben (nur Administration)</label></div><div class="col-12"><button class="btn btn-primary" type="submit">Auftrag vormerken</button></div></form></div></section>
    <section class="card" aria-labelledby="auftraege-liste-heading"><div class="card-body"><h2 class="h4" id="auftraege-liste-heading">Aufträge</h2><div class="table-responsive"><table class="table table-striped align-middle"><thead><tr><th scope="col">Kennung</th><th scope="col">Quelle</th><th scope="col">Zweck</th><th scope="col">Status</th><th scope="col">Fortschritt</th><th scope="col">Versuche</th><th scope="col">Kosten (Schätzung)</th><th scope="col">Aktenzeichen</th><th scope="col">Hinweis</th><th scope="col">Aktionen</th></tr></thead><tbody>${rows || '<tr><td colspan="10">Noch keine Aufträge vorhanden.</td></tr>'}</tbody></table></div></div></section>`,
    user,
    config,
  );
}

export function registerOrchestrationRoutes(
  app: FastifyInstance,
  database: Database.Database,
  config: AppConfig,
  getPlan: () => PlanService | null,
  manualSource: ManuelleQuelle,
  gmailOAuth: GmailOAuth | null,
): void {
  app.get('/aktenansicht', async (request, reply) => {
    if (!config.ABLAGE_ENABLED || !config.ABLAGE_INDEX_ENABLED)
      return reply.code(404).send({ fehler: 'Nicht gefunden' });
    const user = getUserSession(database, request, config.NODE_ENV === 'production');
    if (!user)
      return reply
        .header('Cache-Control', 'no-store')
        .code(403)
        .send({ fehler: 'Nicht berechtigt' });
    const query = request.query as Record<string, unknown>;
    const code =
      typeof query['code'] === 'string' && query['code'].length <= 40 ? query['code'] : '';
    const entries = listIndex(database, {
      includeRestricted: user.isAdmin,
      limit: 100,
      ...(code ? { code } : {}),
    });
    const rows = entries
      .map((entry) => {
        const safeLink =
          /^https:\/\//u.test(entry.link) || entry.link.startsWith('/') ? entry.link : '';
        const source = `${entry.sourceKind}:${entry.sourceId}`;
        const link = safeLink
          ? `<a href="${escapeHtml(safeLink)}" rel="noopener noreferrer">Original öffnen</a>`
          : 'Kein Direktlink';
        return `<tr><td><a href="/az/${encodeURIComponent(entry.code)}">${escapeHtml(entry.code)}</a></td><td>${escapeHtml(entry.titel)}</td><td>${escapeHtml(entry.datum ?? '—')}</td><td>${escapeHtml(source)}</td><td>${entry.restricted ? '<span class="badge text-bg-warning">Zugriffsbeschränkt</span>' : ''}</td><td>${link}</td></tr>`;
      })
      .join('');
    const content = page(
      `<section class="card" aria-labelledby="aktenansicht-heading"><div class="card-body"><h1 class="h3" id="aktenansicht-heading">Aktenansicht</h1><p class="text-body-secondary">Quellenübergreifender Überblick über klassifizierte Informationsobjekte. Zugriffsbeschränkte Einträge sind nur für die Administration sichtbar.</p><form class="row g-2 mb-3" method="get"><div class="col-auto"><label class="visually-hidden" for="az-filter">Aktenzeichen</label><input class="form-control" id="az-filter" name="code" maxlength="40" placeholder="Aktenzeichen" value="${escapeHtml(code)}"></div><div class="col-auto"><button class="btn btn-outline-primary" type="submit">Filtern</button></div></form><div class="table-responsive"><table class="table table-striped"><thead><tr><th scope="col">Aktenzeichen</th><th scope="col">Titel</th><th scope="col">Datum</th><th scope="col">Quelle</th><th scope="col">Zugriff</th><th scope="col">Original</th></tr></thead><tbody>${rows || '<tr><td colspan="6">Keine Einträge vorhanden.</td></tr>'}</tbody></table></div></div></section>`,
      user,
      config,
    );
    return reply.header('Cache-Control', 'no-store').type('text/html; charset=utf-8').send(content);
  });

  app.get('/auftraege/quellen/gmail/verbinden', async (request, reply) => {
    if (!config.ABLAGE_ENABLED || !gmailOAuth)
      return reply.code(404).send({ fehler: 'Nicht gefunden' });
    const user = getUserSession(database, request, config.NODE_ENV === 'production');
    if (!user || !user.isAdmin)
      return reply
        .header('Cache-Control', 'no-store')
        .code(403)
        .send({ fehler: 'Nicht berechtigt' });
    const { url } = gmailOAuth.authorizationUrl(user.id);
    return reply.header('Cache-Control', 'no-store').redirect(url, 302);
  });

  app.get('/oauth/gmail/callback', async (request, reply) => {
    if (!gmailOAuth) return reply.code(404).send({ fehler: 'Nicht gefunden' });
    const query = request.query as Record<string, unknown>;
    const state = typeof query['state'] === 'string' ? query['state'] : '';
    const code = typeof query['code'] === 'string' ? query['code'] : '';
    if (!state || !code || state.length > 128 || code.length > 512)
      return reply.code(400).send({ fehler: 'Ungültiger OAuth-Rückruf.' });
    const connected = await gmailOAuth.complete(state, code);
    return reply.redirect(`/auftraege?gmail=${connected ? 'verbunden' : 'fehlgeschlagen'}`, 303);
  });

  app.post('/auftraege/quellen/gmail/trennen', async (request, reply) => {
    if (!config.ABLAGE_ENABLED || !gmailOAuth)
      return reply.code(404).send({ fehler: 'Nicht gefunden' });
    const user = getUserSession(database, request, config.NODE_ENV === 'production');
    const body = request.body as Record<string, unknown> | undefined;
    const csrf = typeof body?.['csrf'] === 'string' ? body['csrf'] : undefined;
    if (!user || !user.isAdmin || !allowed(request, csrf, user, config))
      return reply.code(403).send({ fehler: 'Nicht berechtigt' });
    gmailOAuth.revoke();
    return reply.redirect('/auftraege', 303);
  });

  app.get('/auftraege', async (request, reply) => {
    if (!config.ABLAGE_ENABLED) return reply.code(404).send({ fehler: 'Nicht gefunden' });
    const user = getUserSession(database, request, config.NODE_ENV === 'production');
    if (!user)
      return reply
        .header('Cache-Control', 'no-store')
        .code(403)
        .send({ fehler: 'Nicht berechtigt' });
    return reply
      .header('Cache-Control', 'no-store')
      .type('text/html; charset=utf-8')
      .send(renderJobsPage(database, config, user, gmailOAuth !== null));
  });

  app.post('/auftraege', async (request, reply) => {
    if (!config.ABLAGE_ENABLED) return reply.code(404).send({ fehler: 'Nicht gefunden' });
    const user = getUserSession(database, request, config.NODE_ENV === 'production');
    if (!user)
      return reply
        .header('Cache-Control', 'no-store')
        .code(403)
        .send({ fehler: 'Nicht berechtigt' });
    const parsed = createSchema.safeParse(request.body);
    if (!parsed.success || !allowed(request, parsed.data?.csrf, user, config))
      return reply.code(400).send({ fehler: 'Ungültige Auftragsangaben.' });
    const body = parsed.data;
    const wantsApproval = body.freigabe === '1' || body.freigabe === 'on';
    if (wantsApproval && !user.isAdmin)
      return reply
        .header('Cache-Control', 'no-store')
        .code(403)
        .send({ fehler: 'Nur Administratoren dürfen Änderungen an Zielsystemen freigeben.' });
    if (body.quellart === 'manuell') {
      if (!body.titel || body.inhalt === undefined)
        return reply
          .code(400)
          .send({ fehler: 'Für die manuelle Quelle werden Titel und Text benötigt.' });
      const object = parseInformationObject({
        reference: {
          kind: 'manuell',
          sourceId: body.quellkennung,
          objectId: body.objektkennung,
        },
        profile: body.profil,
        title: body.titel,
        content: body.inhalt,
        metadata: {},
        receivedAt: new Date().toISOString(),
        alreadyClassified: false,
        restricted: false,
      });
      if (!object) return reply.code(400).send({ fehler: 'Das Informationsobjekt ist ungültig.' });
      manualSource.register(object);
    }
    const result = createJob(database, {
      reference: {
        kind: body.quellart,
        sourceId: body.quellkennung,
        objectId: body.objektkennung,
      },
      purpose: body.zweck,
      profile: body.profil,
      strategy: body.strategie,
      dryRun: body.trockenlauf === '1' || body.trockenlauf === 'on',
      approvedBy: wantsApproval ? user.id : null,
      requestedBy: user.id,
      snapshotCommit: getPlan()?.snapshot.commit ?? null,
    });
    if (wantsJson(request))
      return reply
        .header('Cache-Control', 'no-store')
        .code(result.created ? 201 : 200)
        .send({
          id: result.id,
          bereitsVorhanden: !result.created,
        });
    return reply.redirect('/auftraege', 303);
  });

  app.post('/auftraege/:id/aktion', async (request, reply) => {
    if (!config.ABLAGE_ENABLED) return reply.code(404).send({ fehler: 'Nicht gefunden' });
    const user = getUserSession(database, request, config.NODE_ENV === 'production');
    if (!user)
      return reply
        .header('Cache-Control', 'no-store')
        .code(403)
        .send({ fehler: 'Nicht berechtigt' });
    const parsed = actionSchema.safeParse(request.body);
    if (!parsed.success || !allowed(request, parsed.data?.csrf, user, config))
      return reply.code(400).send({ fehler: 'Ungültige Aktion.' });
    const { id } = request.params as { id: string };
    if (!/^[a-f0-9-]{36}$/u.test(id)) return reply.code(400).send({ fehler: 'Ungültige Kennung.' });
    const changed =
      parsed.data.aktion === 'pausieren'
        ? pauseJob(database, id, user.id)
        : parsed.data.aktion === 'fortsetzen'
          ? resumeJob(database, id, user.id)
          : cancelJob(database, id, user.id);
    if (!changed)
      return reply.code(409).send({ fehler: 'Der Auftrag kann nicht geändert werden.' });
    if (wantsJson(request))
      return reply
        .header('Cache-Control', 'no-store')
        .send({ id, status: getJob(database, id)?.status });
    return reply.redirect('/auftraege', 303);
  });

  app.get('/auftraege/:id', async (request, reply) => {
    if (!config.ABLAGE_ENABLED) return reply.code(404).send({ fehler: 'Nicht gefunden' });
    const user = getUserSession(database, request, config.NODE_ENV === 'production');
    if (!user)
      return reply
        .header('Cache-Control', 'no-store')
        .code(403)
        .send({ fehler: 'Nicht berechtigt' });
    const { id } = request.params as { id: string };
    const job = /^[a-f0-9-]{36}$/u.test(id) ? getJob(database, id) : null;
    if (!job) return reply.code(404).send({ fehler: 'Auftrag nicht gefunden.' });
    return reply.header('Cache-Control', 'no-store').send({
      auftrag: job,
      aktionen: listActions(database, job.id),
      protokoll: listAudit(database, job.id),
    });
  });
}
