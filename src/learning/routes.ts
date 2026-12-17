import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type Database from 'better-sqlite3';
import { z } from 'zod';
import type { AppConfig } from '../config/env.js';
import type { PlanService } from '../data/index.js';
import { getUserSession, type UserSession } from '../security/auth.js';
import { renderLayout } from '../ui/layout.js';
import {
  createInteractionCsrfToken,
  isSameOrigin,
  verifyInteractionCsrfToken,
} from '../security/origin.js';
import { LearningStore } from './store.js';
import { publishLearningChange } from './publisher.js';
import { isLikelyPersonalName, isSpecificTerm, normalizeTerm } from './normalize.js';
import type { SuggestionRow } from './types.js';

const escapeHtml = (value: string): string =>
  value.replace(
    /[&<>"']/gu,
    (character) =>
      ({
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;',
        "'": '&#39;',
      })[character] ?? character,
  );

const actionSchema = z.object({
  id: z.string().regex(/^[a-f0-9]{32}$/u),
  aktion: z.enum([
    'annehmen',
    'ablehnen',
    'ignorieren',
    'wiedereroeffnen',
    'zuruecknehmen',
    'bearbeiten',
    'zuordnen',
  ]),
  term: z.string().max(80).optional(),
  hinweis: z.string().max(2000).optional(),
  code: z.string().max(40).optional(),
  titel: z.string().max(200).optional(),
  zieltyp: z.enum(['einzelakte', 'position']).optional(),
  csrf: z.string().max(200).optional(),
});
const batchSchema = z.object({
  ids: z
    .array(z.string().regex(/^[a-f0-9]{32}$/u))
    .min(1)
    .max(50)
    .optional(),
  aktion: z.enum(['annehmen', 'ablehnen', 'ignorieren', 'wiedereroeffnen']).default('annehmen'),
  alleOffen: z.union([z.boolean(), z.enum(['true', 'false'])]).optional(),
  csrf: z.string().max(200).optional(),
});

const CSRF_CONTEXT = 'lernzentrum';

/** Formular-Token als Alternative, wenn Browser oder Proxy Herkunftsheader auslassen. */
function formAllowed(
  headers: Parameters<typeof isSameOrigin>[0],
  csrf: string | undefined,
  user: UserSession,
  config: AppConfig,
): boolean {
  if (isSameOrigin(headers, config.APP_URL)) return true;
  return (
    csrf !== undefined && verifyInteractionCsrfToken(csrf, CSRF_CONTEXT, user.id, config.APP_SECRET)
  );
}

/** Formular-POSTs leiten um; AJAX-Aufrufe erhalten JSON ohne Seitenwechsel. */
function wantsJson(request: FastifyRequest): boolean {
  return (request.headers.accept ?? '').includes('application/json');
}

function repoId(config: AppConfig): string {
  return (config.AKTENPLAN_REPOSITORY_ID || config.AKTENPLAN_REPOSITORY).toLocaleLowerCase('en');
}

function authorizedEditor(
  request: FastifyRequest,
  database: Database.Database,
  config: AppConfig,
): UserSession | null {
  const user = getUserSession(database, request, config.NODE_ENV === 'production');
  if (!user) return null;
  const editors = config.CLASSIFIER_LEARNING_EDITORS.split(',')
    .map((value) => value.trim())
    .filter(Boolean);
  return user.isAdmin || editors.includes(user.id) ? user : null;
}

function page(content: string, user: UserSession, config: AppConfig): string {
  return renderLayout({
    title: 'Lernzentrum',
    active: 'lernzentrum',
    user,
    config,
    content,
    headScripts: '<script type="module" src="/learning.js"></script>',
  });
}

function queryValue(request: FastifyRequest, key: string, allowed: readonly string[]): string {
  const query = request.query;
  if (typeof query !== 'object' || query === null || !(key in query)) return 'alle';
  const value = String((query as Record<string, unknown>)[key]);
  return allowed.includes(value) ? value : 'alle';
}

function preview(row: ReturnType<LearningStore['list']>[number]): string {
  if (row.kind === 'stichwort') return `stichwoerter:\n  ${row.termLabel}: [${row.targetCode}]`;
  if (row.kind === 'hinweis')
    return `classification_hint für ${row.targetCode}: <manuell zu formulieren>`;
  return `aktenplaene/*.yaml oder register/einzelakten.yaml unter ${row.parentCode ?? '<Elternposition>'}`;
}

export function registerLearningRoutes(
  app: FastifyInstance,
  database: Database.Database,
  config: AppConfig,
  getPlan: () => PlanService | null,
): void {
  app.get('/learning.js', async (_request, reply) =>
    reply
      .header('Cache-Control', 'no-store')
      .type('text/javascript; charset=utf-8')
      .send(await readFile(resolve('public/learning.js'))),
  );
  app.get('/lernzentrum', async (request, reply) => {
    if (!config.CLASSIFIER_LEARNING_ENABLED)
      return reply.code(404).send({ fehler: 'Nicht gefunden' });
    const user = authorizedEditor(request, database, config);
    if (!user)
      return reply
        .header('Cache-Control', 'no-store')
        .code(403)
        .send({ fehler: 'Keine Berechtigung für das Lernzentrum.' });
    const store = new LearningStore(database, repoId(config));
    const csrfToken = createInteractionCsrfToken(CSRF_CONTEXT, user.id, config.APP_SECRET);
    const status = queryValue(request, 'status', [
      'alle',
      'offen',
      'konflikt',
      'automatisch',
      'angenommen',
      'abgelehnt',
      'ignoriert',
      'zurueckgenommen',
    ]);
    const art = queryValue(request, 'art', ['alle', 'stichwort', 'hinweis', 'neue_position']);
    const haeufigkeit = queryValue(request, 'haeufigkeit', ['alle', '1-2', '3+']);
    const az =
      typeof request.query === 'object' && request.query !== null && 'az' in request.query
        ? String((request.query as Record<string, unknown>)['az']).slice(0, 40)
        : '';
    const rows = store.list({ status, art, haeufigkeit, az });
    const stats = store.stats();
    const state = store.state();
    const plan = getPlan();
    const sync = database
      .prepare('SELECT status, requested_at FROM sync_jobs ORDER BY requested_at DESC LIMIT 1')
      .get() as { status: string; requested_at: string } | undefined;
    const syncLabel = sync
      ? ({
          pending: 'vorgemerkt',
          running: 'läuft',
          done: 'abgeschlossen',
          failed: 'fehlgeschlagen',
        }[sync.status] ?? 'unbekannt')
      : 'noch kein Webhook-Abgleich';
    const commits = store.commits();
    const alert = state.lastError
      ? `<div class="alert alert-warning" role="status">Letzter Git-Abgleich fehlgeschlagen: ${escapeHtml(state.lastError)}</div>`
      : '';
    const list =
      rows.length === 0
        ? '<p>Keine passenden Vorschläge vorhanden.</p>'
        : `<div class="row g-3" data-learning-list>${rows
            .map((row) => {
              const targetNode = row.targetCode
                ? plan?.snapshot.byCode.get(row.targetCode)
                : undefined;
              const targetPath = targetNode
                ? plan?.snapshot.sourceFiles.find(
                    (file) =>
                      file.path.startsWith('aktenplaene/') &&
                      file.document['prefix'] === targetNode.prefix,
                  )?.path
                : undefined;
              const targetExists = !row.targetCode || Boolean(targetNode);
              const targetLabel = row.targetCode
                ? `${row.targetCode}${targetNode?.title ? ` – ${targetNode.title}` : ''}`
                : 'manuelle Vergabe erforderlich';
              const actionButtons = ['abgelehnt', 'ignoriert', 'angenommen'].includes(row.status)
                ? `<button class="btn btn-outline-primary" name="aktion" value="wiedereroeffnen">Wieder öffnen</button>`
                : row.status === 'automatisch'
                  ? row.kind === 'stichwort'
                    ? '<button class="btn btn-outline-danger" name="aktion" value="zuruecknehmen">Einzelne Übernahme zurücknehmen</button>'
                    : ''
                  : `<button class="btn btn-primary" name="aktion" value="annehmen">Prüfen und übernehmen</button><button class="btn btn-outline-secondary" name="aktion" value="ablehnen">Ablehnen</button><button class="btn btn-outline-secondary" name="aktion" value="ignorieren">Dauerhaft ignorieren</button>`;
              const conflict = row.conflictingCodes.length
                ? `<div class="mb-3"><label class="form-label" for="code-${row.id}">Konflikt manuell auflösen</label><select class="form-select" id="code-${row.id}" name="code"><option value="">Ziel-Aktenzeichen wählen</option>${[
                    row.targetCode,
                    ...row.conflictingCodes,
                  ]
                    .filter(Boolean)
                    .map((code) => {
                      const title = plan?.snapshot.byCode.get(code)?.title;
                      return `<option value="${escapeHtml(code)}">${escapeHtml(code)}${title ? ` – ${escapeHtml(title)}` : ''}</option>`;
                    })
                    .join(
                      '',
                    )}</select><button class="btn btn-outline-primary mt-2" name="aktion" value="zuordnen">Zuordnung festlegen</button></div>`
                : '';
              const batchSelect = `<span class="app-learning-select form-check" data-learning-select><input class="form-check-input" type="checkbox" id="batch-${row.id}" name="ids" value="${escapeHtml(row.id)}" form="batch-accept" aria-label="Vorschlag ${escapeHtml(row.termLabel || row.kind)} für Stapelaktionen markieren"><label class="form-check-label" for="batch-${row.id}">Markieren</label></span>`;
              return `<article class="col-12" data-learning-id="${escapeHtml(row.id)}"><details class="card app-learning-item" name="lernzentrum"><summary class="app-learning-summary card-header">${batchSelect}<h2 class="h5 mb-0 app-learning-title">${escapeHtml(row.termLabel || row.kind)} <span class="badge text-bg-secondary">${escapeHtml(row.status)}</span></h2><span class="app-learning-meta">${escapeHtml(row.kind)} · <code>${escapeHtml(targetLabel)}</code> · ${row.qualifiedObservations} unabhängige Belege</span></summary><div class="card-body"><dl class="row"><dt class="col-sm-3">Art</dt><dd class="col-sm-9">${escapeHtml(row.kind)}</dd><dt class="col-sm-3">Ziel-Aktenzeichen</dt><dd class="col-sm-9">${row.targetCode && targetNode?.title ? `<code>${escapeHtml(row.targetCode)}</code> – ${escapeHtml(targetNode.title)}` : escapeHtml(targetLabel)}</dd><dt class="col-sm-3">Datenpfad</dt><dd class="col-sm-9"><code>${escapeHtml(targetPath ?? (row.kind === 'neue_position' ? 'aktenplaene/*.yaml oder register/einzelakten.yaml' : 'nicht verfügbar'))}</code></dd><dt class="col-sm-3">Belege</dt><dd class="col-sm-9">${row.qualifiedObservations} unabhängige qualifizierte Dokumente; ${row.observations} Beobachtungen gesamt</dd><dt class="col-sm-3">Freigabekriterien</dt><dd class="col-sm-9">${row.conflictingCodes.length ? `Konflikt mit ${escapeHtml(row.conflictingCodes.join(', '))}` : 'kein Zuordnungskonflikt'}; ${targetExists ? 'Ziel vorhanden' : 'Ziel fehlt'}; ${row.qualifiedObservations >= 3 ? 'mindestens drei Belege' : 'manuelle Prüfung erforderlich'}</dd><dt class="col-sm-3">Modellvorschlag</dt><dd class="col-sm-9">${row.proposedByModel ? 'Ja; nicht als menschliche Bestätigung gewertet' : 'Nein'}</dd><dt class="col-sm-3">Begründung</dt><dd class="col-sm-9">${escapeHtml(row.rationale)}</dd><dt class="col-sm-3">Git-Commit</dt><dd class="col-sm-9"><code>${escapeHtml(row.commitSha ?? 'noch nicht übernommen')}</code></dd><dt class="col-sm-3">Aktiver Snapshot</dt><dd class="col-sm-9"><code>${escapeHtml(plan?.snapshot.commit ?? 'nicht verfügbar')}</code></dd></dl><details class="mb-3"><summary>Änderungsvorschau</summary><pre class="mt-2 p-3 bg-body-tertiary"><code>${escapeHtml(preview(row))}</code></pre></details>${!targetExists ? '<p class="text-danger">Das Ziel ist im aktiven Snapshot nicht vorhanden; Freigabe gesperrt.</p>' : ''}<form method="post" action="/lernzentrum/aktion" class="d-flex flex-column gap-2" data-learning-form><input type="hidden" name="csrf" value="${csrfToken}"><input type="hidden" name="id" value="${escapeHtml(row.id)}"><label class="form-label" for="term-${row.id}">Begriff oder Titel bearbeiten</label><input class="form-control" id="term-${row.id}" name="term" maxlength="80" value="${escapeHtml(row.termLabel)}"><label class="form-label" for="hint-${row.id}">classification_hint / Begründung zur Position</label><textarea class="form-control" id="hint-${row.id}" name="hinweis" rows="2" maxlength="2000"></textarea>${row.kind === 'neue_position' ? `<label class="form-label" for="target-type-${row.id}">Art der manuellen Ergänzung</label><select class="form-select" id="target-type-${row.id}" name="zieltyp"><option value="position">Neue Sach- oder Untergruppe</option><option value="einzelakte">Einzelakte</option></select><label class="form-label" for="new-code-${row.id}">Von der Fachredaktion vergebenes Aktenzeichen</label><input class="form-control" id="new-code-${row.id}" name="code" maxlength="40"><label class="form-label" for="title-${row.id}">Titel oder Objektbezug</label><input class="form-control" id="title-${row.id}" name="titel" maxlength="200">` : ''}<div class="d-flex flex-wrap gap-2">${targetExists ? actionButtons : ''}<button class="btn btn-outline-secondary" name="aktion" value="bearbeiten">Änderung speichern</button></div>${conflict}</form></div></details></article>`;
            })
            .join('')}</div>`;
    const commitHistory = commits.length
      ? `<section class="mt-4" aria-labelledby="commits-heading"><h2 class="h4" id="commits-heading">Übernahmen</h2><ul class="list-group">${commits.map((commit) => `<li class="list-group-item"><code>${escapeHtml(commit.sha)}</code> · ${escapeHtml(commit.kind)} · ${escapeHtml(commit.createdAt)}</li>`).join('')}</ul></section>`
      : '';
    const content = `<h1>Lernzentrum</h1><p>Vorschläge aus Klassifikationen. OCR-Texte und Dokumentauszüge werden nicht gespeichert. Häufigkeit ist keine Trefferquote.</p><p class="app-learning-status" data-learning-status role="status" aria-live="polite" tabindex="-1"></p><div class="row row-cols-2 row-cols-lg-4 g-2 mb-4"><div class="col"><div class="p-3 border rounded"><strong data-stat="beobachtungen">${stats.beobachtungen}</strong><br>Beobachtungen</div></div><div class="col"><div class="p-3 border rounded"><strong data-stat="konflikte">${stats.konflikte}</strong><br>Konflikte</div></div><div class="col"><div class="p-3 border rounded"><strong data-stat="angenommen">${stats.angenommen}</strong><br>Manuell angenommen</div></div><div class="col"><div class="p-3 border rounded"><strong data-stat="automatisch">${stats.automatisch}</strong><br>Automatisch übernommen</div></div></div>${alert}<form method="get" class="row g-2 mb-4" aria-label="Vorschläge filtern"><div class="col-12 col-md-3"><label class="form-label" for="filter-status">Status</label><select class="form-select" id="filter-status" name="status">${['alle', 'offen', 'konflikt', 'automatisch', 'angenommen', 'abgelehnt', 'ignoriert', 'zurueckgenommen'].map((value) => `<option${status === value ? ' selected' : ''}>${value}</option>`).join('')}</select></div><div class="col-12 col-md-3"><label class="form-label" for="filter-art">Art</label><select class="form-select" id="filter-art" name="art">${['alle', 'stichwort', 'hinweis', 'neue_position'].map((value) => `<option${art === value ? ' selected' : ''}>${value}</option>`).join('')}</select></div><div class="col-12 col-md-3"><label class="form-label" for="filter-häufigkeit">Unabhängige Belege</label><select class="form-select" id="filter-häufigkeit" name="haeufigkeit">${['alle', '1-2', '3+'].map((value) => `<option${haeufigkeit === value ? ' selected' : ''}>${value}</option>`).join('')}</select></div><div class="col-12 col-md-3"><label class="form-label" for="filter-az">Aktenzeichen</label><input class="form-control" id="filter-az" name="az" maxlength="40" value="${escapeHtml(az)}"></div><div class="col-12"><button class="btn btn-outline-primary">Filtern</button></div></form>${list}<p class="mt-4 small text-body-secondary">Aktiver Snapshot: <code>${escapeHtml(plan?.snapshot.commit ?? 'nicht verfügbar')}</code>. Letzter Webhook-Abgleich: ${escapeHtml(syncLabel)}${sync ? ` (${escapeHtml(sync.requested_at)})` : ''}. Letzter Prüfzeitpunkt: ${escapeHtml(state.lastBatchAt ?? 'noch nicht gelaufen')}.</p>${commitHistory}`;
    const batchForm = `<form method="post" action="/lernzentrum/sammel-aktion" id="batch-accept" class="mb-3" data-learning-form><input type="hidden" name="csrf" value="${csrfToken}"><div class="d-flex flex-wrap gap-2 align-items-center mb-2"><button class="btn btn-outline-secondary" type="button" id="batch-select-all">Alle sichtbaren markieren</button><div class="form-check"><input class="form-check-input" type="checkbox" id="batch-all-open" name="alleOffen" value="true"><label class="form-check-label" for="batch-all-open">Alle offenen Vorschläge zusätzlich einbeziehen</label></div></div><div class="d-flex flex-wrap gap-2"><button class="btn btn-primary" type="submit" name="aktion" value="annehmen">Markierte Stichwörter übernehmen</button><button class="btn btn-outline-secondary" type="submit" name="aktion" value="ablehnen">Markierte ablehnen</button><button class="btn btn-outline-secondary" type="submit" name="aktion" value="ignorieren">Markierte ignorieren</button><button class="btn btn-outline-secondary" type="submit" name="aktion" value="wiedereroeffnen">Markierte wieder öffnen</button></div><p class="form-text">Ablehnen, Ignorieren und Wieder öffnen ändern nur die Prüfentscheidung. Übernehmen veröffentlicht einen Git-Commit und ist nur für markierte offene, konfliktfreie Stichwörter mit vorhandenem Ziel möglich.</p></form>`;
    return reply
      .header('Cache-Control', 'no-store')
      .type('text/html; charset=utf-8')
      .send(
        page(content.replace('<form method="get"', `${batchForm}<form method="get"`), user, config),
      );
  });

  app.post<{ Body: unknown }>('/lernzentrum/sammel-aktion', async (request, reply) => {
    if (!config.CLASSIFIER_LEARNING_ENABLED)
      return reply.code(404).send({ fehler: 'Nicht gefunden' });
    const user = authorizedEditor(request, database, config);
    if (!user) return reply.code(403).send({ fehler: 'Keine Berechtigung für das Lernzentrum.' });
    const parsed = batchSchema.safeParse(request.body);
    const marked = parsed.success ? (parsed.data.ids ?? []) : [];
    if (!parsed.success || new Set(marked).size !== marked.length)
      return reply.code(400).send({ fehler: 'Die Sammelauswahl ist ungültig.' });
    if (!formAllowed(request.headers, parsed.data.csrf, user, config))
      return reply.code(403).send({ fehler: 'Ungültige Herkunft der Anfrage.' });
    const allOpen = parsed.data.alleOffen === true || parsed.data.alleOffen === 'true';
    const action = parsed.data.aktion;
    const store = new LearningStore(database, repoId(config));
    const targetIds = [
      ...new Set([
        ...marked,
        ...(allOpen ? store.list({ status: 'offen' }).map((row) => row.id) : []),
      ]),
    ];
    if (!targetIds.length)
      return reply.code(400).send({ fehler: 'Es wurden keine Vorschläge ausgewählt.' });
    const rows = targetIds.map((id) => store.get(id));
    if (rows.some((row) => !row))
      return reply
        .code(400)
        .send({ fehler: 'Die Auswahl enthält einen nicht vorhandenen Vorschlag.' });
    if (action !== 'annehmen') {
      try {
        const changed = store.decideMany(targetIds, action, user.id);
        if (wantsJson(request))
          return reply.header('Cache-Control', 'no-store').send({
            ok: true,
            ids: targetIds,
            aktion: action,
            anzahl: changed,
          });
        return reply.header('Cache-Control', 'no-store').redirect('/lernzentrum', 303);
      } catch (error) {
        store.setState(error instanceof Error ? error.message : 'Änderung fehlgeschlagen');
        return reply
          .code(503)
          .header('Cache-Control', 'no-store')
          .send({ fehler: 'Die Sammelentscheidung konnte nicht gespeichert werden.' });
      }
    }
    if (targetIds.length > 50)
      return reply
        .code(400)
        .send({ fehler: 'Es dürfen höchstens 50 Vorschläge übernommen werden.' });
    const plan = getPlan();
    if (!plan) return reply.code(503).send({ fehler: 'Datenbestand nicht verfügbar.' });
    const validRows = rows.filter((row): row is SuggestionRow => row !== null);
    if (
      validRows.some(
        (row) =>
          row.kind !== 'stichwort' ||
          row.status !== 'offen' ||
          row.blocked ||
          row.conflictingCodes.length > 0 ||
          !plan.snapshot.byCode.has(row.targetCode),
      )
    )
      return reply
        .code(400)
        .send({ fehler: 'Die Auswahl enthält einen nicht freigabefähigen Vorschlag.' });
    if (
      validRows.some(
        (row) =>
          isLikelyPersonalName(row.termLabel) || !isSpecificTerm(normalizeTerm(row.termLabel)),
      )
    )
      return reply.code(400).send({ fehler: 'Die Auswahl enthält einen ungeeigneten Begriff.' });
    const changes = validRows.map((row) => ({
      kind: 'stichwort' as const,
      term: row.termLabel,
      targetCode: row.targetCode,
    }));
    try {
      const sha = await publishLearningChange(config, changes);
      store.recordManualCommit(targetIds, sha, user.id);
      if (wantsJson(request))
        return reply.header('Cache-Control', 'no-store').send({ ok: true, ids: targetIds });
      return reply.header('Cache-Control', 'no-store').redirect('/lernzentrum', 303);
    } catch (error) {
      store.setState(error instanceof Error ? error.message : 'Änderung fehlgeschlagen');
      return reply
        .code(503)
        .header('Cache-Control', 'no-store')
        .send({ fehler: 'Die Sammeländerung konnte nicht übernommen werden.' });
    }
  });

  app.post<{ Body: unknown }>('/lernzentrum/aktion', async (request, reply) => {
    if (!config.CLASSIFIER_LEARNING_ENABLED)
      return reply.code(404).send({ fehler: 'Nicht gefunden' });
    const user = authorizedEditor(request, database, config);
    if (!user) return reply.code(403).send({ fehler: 'Keine Berechtigung für das Lernzentrum.' });
    const parsed = actionSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ fehler: 'Die Änderung ist ungültig.' });
    if (!formAllowed(request.headers, parsed.data.csrf, user, config))
      return reply.code(403).send({ fehler: 'Ungültige Herkunft der Anfrage.' });
    const store = new LearningStore(database, repoId(config));
    const row = store.get(parsed.data.id);
    if (!row) return reply.code(404).send({ fehler: 'Vorschlag nicht gefunden.' });
    const action = parsed.data.aktion;
    try {
      if (action === 'bearbeiten') {
        const term = parsed.data.term?.trim() ?? '';
        if (isLikelyPersonalName(term) || !isSpecificTerm(normalizeTerm(term)))
          return reply
            .code(400)
            .send({ fehler: 'Der Begriff ist zu allgemein oder enthält ungeeignete Angaben.' });
        store.edit(row.id, term, row.rationale, user.id);
      } else if (action === 'zuordnen') {
        const plan = getPlan();
        if (!plan || !parsed.data.code || !plan.snapshot.byCode.has(parsed.data.code))
          return reply
            .code(400)
            .send({ fehler: 'Das Ziel-Aktenzeichen ist nicht im aktiven Datenstand vorhanden.' });
        if (![row.targetCode, ...row.conflictingCodes].includes(parsed.data.code))
          return reply.code(400).send({ fehler: 'Das Ziel gehört nicht zu diesem Konflikt.' });
        store.resolveConflict(row.id, parsed.data.code, user.id);
      } else if (action === 'annehmen') {
        const plan = getPlan();
        if (!plan) return reply.code(503).send({ fehler: 'Datenbestand nicht verfügbar.' });
        let change;
        if (row.kind === 'stichwort') {
          const term = parsed.data.term?.trim() || row.termLabel;
          if (isLikelyPersonalName(term) || !isSpecificTerm(normalizeTerm(term)))
            return reply
              .code(400)
              .send({ fehler: 'Der Begriff ist zu allgemein oder enthält ungeeignete Angaben.' });
          if (!plan.snapshot.byCode.has(row.targetCode))
            return reply
              .code(400)
              .send({ fehler: 'Das Ziel-Aktenzeichen ist im aktiven Datenstand nicht vorhanden.' });
          change = { kind: 'stichwort' as const, term, targetCode: row.targetCode };
        } else if (row.kind === 'hinweis') {
          const hint = parsed.data.hinweis?.trim() ?? '';
          if (!hint)
            return reply
              .code(400)
              .send({ fehler: 'Bitte einen konkreten classification_hint eintragen.' });
          change = { kind: 'hinweis' as const, targetCode: row.targetCode, hint };
        } else {
          const code = parsed.data.code?.trim() ?? '';
          const title = parsed.data.titel?.trim() || parsed.data.term?.trim() || '';
          if (!title || !row.parentCode || !plan.snapshot.byCode.has(row.parentCode))
            return reply.code(400).send({
              fehler: 'Ein Titel und eine bestehende Elternposition sind erforderlich.',
            });
          if (isLikelyPersonalName(title) || !isSpecificTerm(normalizeTerm(title)))
            return reply.code(400).send({ fehler: 'Der Einzeltitel enthält ungeeignete Angaben.' });
          if (parsed.data.zieltyp === 'position') {
            const parent = plan.snapshot.byCode.get(row.parentCode);
            if (!parent || parent.kind === 'file' || !code)
              return reply.code(400).send({
                fehler:
                  'Neue Position braucht ein gültiges Aktenzeichen und eine vorhandene Haupt- oder Sachgruppe.',
              });
            const nextSubgroup =
              parent.kind === 'subject'
                ? `${parent.code}.${(plan.snapshot.children.get(parent.code)?.length ?? 0) + 1}`
                : null;
            const validNewSubject =
              parent.kind === 'group' &&
              new RegExp(`^${parent.prefix}${parent.code.slice(-1)}\\d$`, 'u').test(code) &&
              !plan.snapshot.byCode.has(code);
            if (!validNewSubject && code !== nextSubgroup)
              return reply.code(400).send({
                fehler: nextSubgroup
                  ? `Die nächste freie Untergruppe ist ${nextSubgroup}.`
                  : 'Das neue Sachgruppen-Aktenzeichen passt nicht zum Elternbereich oder ist bereits vorhanden.',
              });
            change = { kind: 'position' as const, parentCode: row.parentCode, code, title };
          } else {
            if (!code)
              return reply.code(400).send({
                fehler: 'Für eine Einzelakte ist ein manuell vergebenes Aktenzeichen erforderlich.',
              });
            change = { kind: 'einzelakte' as const, code, title };
          }
        }
        const sha = await publishLearningChange(config, change);
        store.recordManualCommit([row.id], sha, user.id);
      } else if (action === 'zuruecknehmen') {
        if (row.status !== 'automatisch' || row.kind !== 'stichwort')
          return reply.code(400).send({
            fehler:
              'Nur automatisch übernommene Stichwörter können hier einzeln zurückgenommen werden.',
          });
        const sha = await publishLearningChange(config, {
          kind: 'stichwort-entfernen',
          term: row.termLabel,
          targetCode: row.targetCode,
        });
        store.recordRevert(row.id, sha, user.id);
      } else {
        store.decide(row.id, action, user.id);
      }
      if (wantsJson(request))
        return reply
          .header('Cache-Control', 'no-store')
          .send({ ok: true, id: parsed.data.id, aktion: action });
      return reply.header('Cache-Control', 'no-store').redirect('/lernzentrum', 303);
    } catch (error) {
      store.setState(error instanceof Error ? error.message : 'Änderung fehlgeschlagen');
      return reply.code(503).header('Cache-Control', 'no-store').send({
        fehler: 'Die Änderung konnte nicht übernommen werden. Der Vorschlag bleibt gespeichert.',
      });
    }
  });
}
