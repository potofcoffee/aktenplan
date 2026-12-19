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
import { listAudit, listJobs, listReview, markReviewDone, recordAudit } from './store.js';
import { enqueueFailedReclassifications, enqueueReclassifications } from './reclassify.js';
import type { AutoArchiveConfig } from './types.js';

const CSRF_CONTEXT = 'autoarchivierung';

export interface AutoArchiveRoutesOptions {
  readonly enqueue: () => Promise<number>;
}

const escapeHtml = (value: string): string =>
  value.replace(
    /[&<>"']/gu,
    (character) =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character] ??
      character,
  );

const aktionSchema = z
  .object({
    aktion: z.enum([
      'pruefen',
      'reklassifizieren',
      'fehlgeschlagene-reklassifizieren',
      'review-erledigt',
    ]),
    eintrag: z.string().max(80).optional(),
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

function page(content: string, user: UserSession, config: AppConfig): string {
  return renderLayout({
    title: 'Autoarchivierung',
    active: 'autoarchivierung',
    user,
    config,
    content,
  });
}

/** Passkey-Sitzung und Administration; die Seite enthält keine Dokumentinhalte. */
export function createAutoArchiveRoutes(
  app: FastifyInstance,
  database: Database.Database,
  config: AppConfig,
  settings: AutoArchiveConfig,
  getPlan: () => PlanService | null,
  steuerung: AutoArchiveRoutesOptions,
): void {
  app.get('/autoarchivierung', async (request, reply) => {
    if (!config.AUTOARCHIVE_ENABLED) return reply.code(404).send({ fehler: 'Nicht gefunden' });
    const user = getUserSession(database, request, config.NODE_ENV === 'production');
    if (!user || !user.isAdmin)
      return reply
        .code(403)
        .header('Cache-Control', 'no-store')
        .send({ fehler: 'Nicht berechtigt' });
    const jobs = listJobs(database, 100);
    const review = listReview(database, 100);
    const audit = listAudit(database, undefined, 40);
    const token = createInteractionCsrfToken(CSRF_CONTEXT, user.id, config.APP_SECRET);
    const jobZeilen = jobs
      .map(
        (job) =>
          `<tr><td class="font-monospace">${escapeHtml(job.id.slice(0, 8))}</td><td>${escapeHtml(String(job.documentId))}</td><td>${escapeHtml(job.zweck)}</td><td>${escapeHtml(job.status)}</td><td>${escapeHtml(job.phase)}</td><td>${job.attempts}/${job.maxAttempts}</td><td>${escapeHtml(job.code ?? '—')}</td><td>${escapeHtml(job.aclDecision)}</td><td>${escapeHtml(job.lastError ?? job.reviewReason ?? '')}</td></tr>`,
      )
      .join('');
    const reviewZeilen = review
      .map(
        (eintrag) =>
          `<tr><td class="font-monospace">${escapeHtml(eintrag.id.slice(0, 8))}</td><td>${escapeHtml(String(eintrag.documentId))}</td><td>${escapeHtml(eintrag.grund)}</td><td>${escapeHtml(eintrag.createdAt)}</td><td><form method="post" action="/autoarchivierung/aktion" class="d-flex gap-1"><input type="hidden" name="csrf" value="${escapeHtml(token)}"><input type="hidden" name="aktion" value="review-erledigt"><input type="hidden" name="eintrag" value="${escapeHtml(eintrag.id)}"><button class="btn btn-sm btn-outline-secondary" type="submit">Erledigt</button></form></td></tr>`,
      )
      .join('');
    const auditZeilen = audit
      .map(
        (eintrag) =>
          `<tr><td>${escapeHtml(eintrag.at)}</td><td>${escapeHtml(String(eintrag.documentId))}</td><td>${escapeHtml(eintrag.aktion)}</td><td>${escapeHtml(eintrag.detail)}</td></tr>`,
      )
      .join('');
    const content = page(
      `<section class="card mb-4" aria-labelledby="auto-heading"><div class="card-body"><h1 class="h3" id="auto-heading">Autoarchivierung</h1><p class="text-body-secondary">Abschlussmechanismus für den Paperless-Posteingang. Metadaten und Rechte werden vor dem Entfernen von <code>${escapeHtml(settings.triggerTag)}</code> per Readback geprüft. Der Erfolgsmarker <code>${escapeHtml(settings.successTag)}</code> wird erst nach erfolgreichem Abschluss gesetzt.</p><p class="text-body-secondary">Modus: ${settings.trockenlauf ? 'Trockenlauf – keine Zieländerungen' : 'Freigegeben'}; Klassifikation: ${settings.selbstKlassifizieren ? 'durch Aktenplan' : 'durch Paperless-AI'}; Intervall: ${settings.intervallSekunden}s.</p><form method="post" action="/autoarchivierung/aktion" class="d-flex flex-wrap gap-2"><input type="hidden" name="csrf" value="${escapeHtml(token)}"><button class="btn btn-outline-primary" type="submit" name="aktion" value="pruefen">Posteingang prüfen</button><button class="btn btn-outline-primary" type="submit" name="aktion" value="reklassifizieren">Betroffene Dokumente ermitteln</button><button class="btn btn-outline-secondary" type="submit" name="aktion" value="fehlgeschlagene-reklassifizieren">Fehlgeschlagene gezielt erneut vormerken</button></form></div></section>
      <section class="card mb-4" aria-labelledby="auto-review-heading"><div class="card-body"><h2 class="h4" id="auto-review-heading">Prüfwarteschlange</h2><div class="table-responsive"><table class="table table-striped"><thead><tr><th scope="col">Kennung</th><th scope="col">Dokument</th><th scope="col">Grund</th><th scope="col">Zeit</th><th scope="col">Aktion</th></tr></thead><tbody>${reviewZeilen || '<tr><td colspan="5">Keine offenen Prüfungen.</td></tr>'}</tbody></table></div></div></section>
      <section class="card mb-4" aria-labelledby="auto-jobs-heading"><div class="card-body"><h2 class="h4" id="auto-jobs-heading">Aufträge</h2><div class="table-responsive"><table class="table table-striped"><thead><tr><th scope="col">Kennung</th><th scope="col">Dokument</th><th scope="col">Zweck</th><th scope="col">Status</th><th scope="col">Phase</th><th scope="col">Versuche</th><th scope="col">Aktenzeichen</th><th scope="col">ACL</th><th scope="col">Hinweis</th></tr></thead><tbody>${jobZeilen || '<tr><td colspan="9">Noch keine Aufträge.</td></tr>'}</tbody></table></div></div></section>
      <section class="card" aria-labelledby="auto-audit-heading"><div class="card-body"><h2 class="h4" id="auto-audit-heading">Protokoll</h2><div class="table-responsive"><table class="table table-sm"><thead><tr><th scope="col">Zeit</th><th scope="col">Dokument</th><th scope="col">Aktion</th><th scope="col">Detail</th></tr></thead><tbody>${auditZeilen || '<tr><td colspan="4">Noch keine Einträge.</td></tr>'}</tbody></table></div></div></section>`,
      user,
      config,
    );
    return reply.header('Cache-Control', 'no-store').type('text/html; charset=utf-8').send(content);
  });

  app.post('/autoarchivierung/aktion', async (request, reply) => {
    if (!config.AUTOARCHIVE_ENABLED) return reply.code(404).send({ fehler: 'Nicht gefunden' });
    const user = getUserSession(database, request, config.NODE_ENV === 'production');
    if (!user || !user.isAdmin)
      return reply
        .code(403)
        .header('Cache-Control', 'no-store')
        .send({ fehler: 'Nicht berechtigt' });
    const parsed = aktionSchema.safeParse(request.body);
    if (!parsed.success)
      return reply
        .code(400)
        .header('Cache-Control', 'no-store')
        .send({ fehler: 'Ungültige Anfrage' });
    if (!allowed(request, parsed.data.csrf, user, config))
      return reply
        .code(403)
        .header('Cache-Control', 'no-store')
        .send({ fehler: 'Ungültige Herkunft' });
    const { aktion, eintrag } = parsed.data;
    if (aktion === 'review-erledigt') {
      if (!eintrag) return reply.code(400).send({ fehler: 'Eintrag fehlt' });
      markReviewDone(database, eintrag);
      recordAudit(database, {
        actor: user.id,
        documentId: 0,
        aktion: 'review_erledigt',
        detail: 'Prüfeintrag geschlossen',
      });
    } else if (aktion === 'pruefen') {
      await steuerung.enqueue();
    } else if (aktion === 'reklassifizieren') {
      const ergebnis = enqueueReclassifications(database, settings, getPlan);
      recordAudit(database, {
        actor: user.id,
        documentId: 0,
        aktion: 'reklassifizierung_manuell',
        detail: `Geprüft ${ergebnis.geprueft}; vorgemerkt ${ergebnis.vorgemerkt}`,
      });
    } else {
      const ergebnis = enqueueFailedReclassifications(database, settings, getPlan);
      recordAudit(database, {
        actor: user.id,
        documentId: 0,
        aktion: 'fehlgeschlagene_reklassifizierung_manuell',
        detail: `Geprüft ${ergebnis.geprueft}; vorgemerkt ${ergebnis.vorgemerkt}`,
      });
    }
    return reply.code(303).header('Location', '/autoarchivierung').send();
  });

  app.get('/autoarchivierung/status', async (request, reply) => {
    if (!config.AUTOARCHIVE_ENABLED) return reply.code(404).send({ fehler: 'Nicht gefunden' });
    const user = getUserSession(database, request, config.NODE_ENV === 'production');
    if (!user || !user.isAdmin)
      return reply
        .code(403)
        .header('Cache-Control', 'no-store')
        .send({ fehler: 'Nicht berechtigt' });
    return reply.header('Cache-Control', 'no-store').send({
      trockenlauf: settings.trockenlauf,
      klassifikation: settings.selbstKlassifizieren ? 'aktenplan' : 'paperless-ai',
      jobs: listJobs(database, 500),
      pruefungen: listReview(database, 500),
    });
  });
}
