import { readFile } from 'node:fs/promises';
import path from 'node:path';
import type { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import type Database from 'better-sqlite3';
import type { AppConfig } from '../config/env.js';
import { getUserSession, registerAuthRoutes } from '../security/auth.js';
import type { PlanService } from '../data/index.js';
import type { PlanNode, PlanSnapshot } from '../data/types.js';
import { serializeYamlExport, verifySignedExportSignature } from '../security/signed-export.js';
import {
  buildPromptExport,
  createSignedPromptExportUrl,
  verifyPromptExportQuery,
  type PromptExport,
} from '../security/prompt-export.js';

const escapeHtml = (value: string): string =>
  value.replace(
    /[&<>"']/g,
    (character) =>
      ({
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;',
        "'": '&#39;',
      })[character] ?? character,
  );
const linkFor = (code: string): string => `/az/${encodeURIComponent(code)}`;

function layout(
  title: string,
  content: string,
  authenticated: boolean,
  classifierEnabled = false,
): string {
  const navigation = authenticated
    ? `<nav class="navbar navbar-expand border-bottom mb-4" aria-label="Hauptnavigation"><div class="container"><a class="navbar-brand" href="/">Aktenplan</a><div class="d-flex flex-wrap gap-2"><a class="btn btn-outline-secondary" href="/stichwoerter">Stichwortverzeichnis</a><a class="btn btn-outline-secondary" href="/exporte">KI-Exporte</a>${classifierEnabled ? '<a class="btn btn-outline-secondary" href="/klassifikations-playground">Klassifikations-Playground</a>' : ''}<a class="btn btn-outline-secondary" href="/konto">Konto</a><button class="btn btn-outline-secondary" type="button" data-dark-mode>Darstellung umschalten</button><button class="btn btn-outline-secondary" type="button" data-logout>Abmelden</button></div></div></nav>`
    : '';
  return `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex,nofollow"><title>${escapeHtml(title)} – Aktenplan</title><link rel="stylesheet" href="/bootstrap.min.css"><script type="module" src="/passkey.js"></script></head><body>${navigation}<main class="container py-3 py-md-5">${content}</main><footer class="container border-top py-3 small text-body-secondary"><p class="mb-0">Geschützter Aktenplan</p></footer></body></html>`;
}

function nodeLink(node: PlanNode): string {
  return `<a href="${linkFor(node.code)}"><strong>${escapeHtml(node.code)}</strong> ${escapeHtml(node.title)}</a>`;
}

function nodeList(nodes: readonly PlanNode[], empty = 'Keine Einträge vorhanden.'): string {
  if (nodes.length === 0) return `<p>${empty}</p>`;
  return `<ul class="list-group">${nodes.map((node) => `<li class="list-group-item">${nodeLink(node)}</li>`).join('')}</ul>`;
}

function markdownText(value: string): string {
  return value
    .replaceAll('\\', '\\\\')
    .replaceAll('[', '\\[')
    .replaceAll(']', '\\]')
    .replaceAll('\n', ' ');
}

function requireSession(
  request: FastifyRequest,
  reply: FastifyReply,
  database: Database.Database,
  config: AppConfig,
): boolean {
  if (getUserSession(database, request, config.NODE_ENV === 'production')) return true;
  reply.header('Cache-Control', 'no-store').redirect('/login');
  return false;
}

const promptExportCache = new WeakMap<PlanSnapshot, Map<boolean, PromptExport>>();

function cachedPromptExport(snapshot: PlanSnapshot, includeKeywords: boolean): PromptExport {
  let variants = promptExportCache.get(snapshot);
  if (!variants) {
    variants = new Map<boolean, PromptExport>();
    promptExportCache.set(snapshot, variants);
  }
  let result = variants.get(includeKeywords);
  if (!result) {
    result = buildPromptExport(snapshot, includeKeywords);
    variants.set(includeKeywords, result);
  }
  return result;
}

function promptExportCard(
  title: string,
  description: string,
  url: string,
  exportData: PromptExport,
  id: string,
): string {
  return `<section class="card mb-4" aria-labelledby="${id}-heading"><div class="card-body"><h2 id="${id}-heading" class="h4">${title}</h2><p>${description}</p><dl class="row"><dt class="col-sm-4">Aktenzeichen</dt><dd class="col-sm-8">${new Intl.NumberFormat('de-DE').format(exportData.entryCount)}</dd><dt class="col-sm-4">Exportgröße</dt><dd class="col-sm-8">${new Intl.NumberFormat('de-DE').format(exportData.byteLength)} Byte</dd></dl><label class="form-label" for="${id}-url">Signierte URL</label><div class="input-group"><input class="form-control font-monospace" id="${id}-url" type="url" value="${escapeHtml(url)}" readonly spellcheck="false"><button class="btn btn-outline-secondary" type="button" data-copy-url="${escapeHtml(url)}">URL kopieren</button></div><p class="mt-3 mb-0"><a class="btn btn-primary" href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">Vorschau öffnen</a></p></div></section>`;
}

export function registerRoutes(
  app: FastifyInstance,
  database: Database.Database,
  config: AppConfig,
  getPlan: () => PlanService | null,
): void {
  registerAuthRoutes(app, database, config);
  app.get<{ Querystring: { signature?: string } }>('/aktenplan.yaml', async (request, reply) => {
    if (!verifySignedExportSignature(request.query.signature, config.APP_SECRET))
      return reply
        .code(403)
        .header('Cache-Control', 'no-store')
        .send({ fehler: 'Ungültiger Exportlink' });
    const plan = getPlan();
    if (!plan)
      return reply
        .code(503)
        .header('Cache-Control', 'no-store')
        .send({ fehler: 'Datenbestand nicht verfügbar' });
    return reply
      .header('Cache-Control', 'no-store')
      .header('Content-Disposition', 'attachment; filename="aktenplan.yaml"')
      .type('application/yaml; charset=utf-8')
      .send(serializeYamlExport(plan.snapshot));
  });
  app.get<{ Querystring: Record<string, unknown> }>(
    '/aktenplan.prompt.txt',
    async (request, reply) => {
      if (!verifyPromptExportQuery(request.query, config.APP_SECRET))
        return reply
          .code(403)
          .header('Cache-Control', 'no-store')
          .send({ fehler: 'Ungültige Export-Signatur' });

      const includeKeywords = request.query['keywords'] === '1';
      const plan = getPlan();
      if (!plan)
        return reply
          .code(503)
          .header('Cache-Control', 'no-store')
          .send({ fehler: 'Datenbestand nicht verfügbar' });

      let exportData: PromptExport;
      try {
        exportData = cachedPromptExport(plan.snapshot, includeKeywords);
      } catch {
        request.log.error('KI-Kompaktexport konnte nicht erstellt werden.');
        return reply
          .code(503)
          .header('Cache-Control', 'no-store')
          .send({ fehler: 'KI-Kompaktexport nicht verfügbar' });
      }

      const condition = request.headers['if-none-match'];
      const matchingEtags =
        typeof condition === 'string'
          ? condition.split(',').map((etag) => etag.trim().replace(/^W\//u, ''))
          : [];
      const headers = reply.header('Cache-Control', 'no-store').header('ETag', exportData.etag);
      if (matchingEtags.includes('*') || matchingEtags.includes(exportData.etag))
        return headers.code(304).send();
      return headers.type('text/plain; charset=utf-8').send(exportData.body);
    },
  );
  app.get('/bootstrap.min.css', async (_request, reply) => {
    const css = await readFile(path.resolve('public/bootstrap.min.css'));
    return reply
      .header('Cache-Control', 'public, max-age=86400')
      .type('text/css; charset=utf-8')
      .send(css);
  });
  app.get('/passkey.js', async (_request, reply) => {
    const script = await readFile(path.resolve('public/passkey.js'));
    return reply
      .header('Cache-Control', 'public, max-age=3600')
      .type('text/javascript; charset=utf-8')
      .send(script);
  });
  app.get('/app.css', async (_request, reply) => {
    const css = await readFile(path.resolve('public/app.css'));
    return reply
      .header('Cache-Control', 'public, max-age=86400')
      .type('text/css; charset=utf-8')
      .send(css);
  });

  app.get('/', async (request, reply) => {
    if (!requireSession(request, reply, database, config)) return;
    const plan = getPlan();
    if (!plan)
      return reply
        .code(503)
        .header('Cache-Control', 'no-store')
        .type('text/html; charset=utf-8')
        .send(
          layout(
            'Daten nicht verfügbar',
            '<h1>Datenbestand noch nicht verfügbar</h1><p>Es liegt noch kein gültiger Datenstand vor.</p>',
            true,
          ),
        );
    const query =
      typeof request.query === 'object' && request.query !== null && 'q' in request.query
        ? String(request.query['q'])
        : '';
    const results = plan.search.search(query);
    const currentUser = getUserSession(database, request, config.NODE_ENV === 'production');
    const learningEditors = config.CLASSIFIER_LEARNING_EDITORS.split(',')
      .map((item) => item.trim())
      .filter(Boolean);
    const learningLink =
      config.CLASSIFIER_LEARNING_ENABLED &&
      currentUser &&
      (currentUser.isAdmin || learningEditors.includes(currentUser.id))
        ? ' · <a href="/lernzentrum">Lernzentrum</a>'
        : '';
    const lastSync = database
      .prepare('SELECT status, requested_at FROM sync_jobs ORDER BY requested_at DESC LIMIT 1')
      .get() as { status: string; requested_at: string } | undefined;
    const syncStatus = lastSync
      ? ({
          pending: 'Vorgemerkt',
          running: 'Läuft',
          done: 'Abgeschlossen',
          failed: 'Fehlgeschlagen – bitte ./aktenplan sync ausführen',
        }[lastSync.status] ?? 'Unbekannter Status')
      : 'Noch kein Webhook-Abgleich';
    const content = `<h1>Aktenplansuche</h1><form action="/" method="get" class="mb-4"><label for="q" class="form-label">Aktenzeichen, Bezeichnung oder Stichwort</label><div class="input-group input-group-lg"><input class="form-control" id="q" type="search" name="q" value="${escapeHtml(query)}" required><button class="btn btn-primary" type="submit">Suchen</button></div></form><p><a href="/aktenplan">Gesamten Aktenplan anzeigen</a> · <a href="/stichwoerter">Stichwortverzeichnis</a>${learningLink}</p>${query ? `<section aria-labelledby="result-heading"><h2 id="result-heading">Suchergebnisse</h2>${results.length ? `<ul class="list-group">${results.map(({ node, excerpt }) => `<li class="list-group-item"><div>${nodeLink(node)}</div><p class="mb-0 text-body-secondary">${escapeHtml(excerpt)}</p></li>`).join('')}</ul>` : '<p>Keine passenden Aktenzeichen gefunden.</p>'}</section>` : ''}<section class="mt-5" aria-labelledby="status-heading"><h2 id="status-heading" class="h3">Datenstand</h2><dl class="row"><dt class="col-sm-3">Git-Commit</dt><dd class="col-sm-9"><code>${escapeHtml(plan.snapshot.commit)}</code></dd><dt class="col-sm-3">Aktiviert</dt><dd class="col-sm-9"><time datetime="${escapeHtml(plan.snapshot.activatedAt)}">${escapeHtml(new Date(plan.snapshot.activatedAt).toLocaleString('de-DE'))}</time></dd><dt class="col-sm-3">Synchronisation</dt><dd class="col-sm-9">${escapeHtml(syncStatus)}</dd></dl></section>`;
    return reply
      .header('Cache-Control', 'no-store')
      .type('text/html; charset=utf-8')
      .send(layout('Aktenplansuche', content, true, config.CLASSIFIER_ENABLED));
  });

  app.get('/exporte', async (request, reply) => {
    if (!requireSession(request, reply, database, config)) return;
    const plan = getPlan();
    if (!plan)
      return reply
        .code(503)
        .header('Cache-Control', 'no-store')
        .type('text/html; charset=utf-8')
        .send(
          layout(
            'Exporte nicht verfügbar',
            '<h1>KI-Exporte nicht verfügbar</h1><p>Es liegt noch kein gültiger Datenstand vor.</p>',
            true,
          ),
        );
    try {
      const plain = cachedPromptExport(plan.snapshot, false);
      const withKeywords = cachedPromptExport(plan.snapshot, true);
      const plainUrl = createSignedPromptExportUrl(config.APP_URL, config.APP_SECRET, false);
      const keywordUrl = createSignedPromptExportUrl(config.APP_URL, config.APP_SECRET, true);
      const content = `<h1>KI-Exporte</h1><p>Diese dauerhaft gültigen Links geben den jeweils aktuellen, geprüften Aktenplan frei. Behandle sie wie Zugangsdaten.</p>${promptExportCard('KI-Kompaktexport', 'Eine Zeile je Aktenzeichen und Bezeichnung.', plainUrl, plain, 'prompt-plain')}${promptExportCard('KI-Kompaktexport mit Stichwörtern', 'Zusätzlich die expliziten Stichwörter je Aktenzeichen.', keywordUrl, withKeywords, 'prompt-keywords')}<p class="small text-body-secondary" role="status" aria-live="polite" data-auth-status></p>`;
      return reply
        .header('Cache-Control', 'no-store')
        .type('text/html; charset=utf-8')
        .send(layout('KI-Exporte', content, true, config.CLASSIFIER_ENABLED));
    } catch {
      request.log.error('KI-Exportübersicht konnte nicht erstellt werden.');
      return reply
        .code(503)
        .header('Cache-Control', 'no-store')
        .type('text/html; charset=utf-8')
        .send(
          layout(
            'Exporte nicht verfügbar',
            '<h1>KI-Exporte nicht verfügbar</h1><p>Der gültige Datenbestand konnte nicht exportiert werden.</p>',
            true,
          ),
        );
    }
  });

  app.get('/stichwoerter', async (request, reply) => {
    if (!requireSession(request, reply, database, config)) return;
    const plan = getPlan();
    if (!plan)
      return reply
        .code(503)
        .header('Cache-Control', 'no-store')
        .send('Datenbestand nicht verfügbar');
    const entries = [...plan.snapshot.keywords.entries()].sort(([a], [b]) =>
      a.localeCompare(b, 'de'),
    );
    const content = `<h1>Stichwortverzeichnis</h1><p>Alle Begriffe aus dem Datenrepository und ihre möglichen Zuordnungen.</p><ol class="list-group list-group-numbered">${entries
      .map(
        ([keyword, codes]) =>
          `<li class="list-group-item"><strong>${escapeHtml(plan.snapshot.keywordLabels.get(keyword) ?? keyword)}</strong><ul>${codes
            .map((code) => {
              const node = plan.snapshot.byCode.get(code);
              return node ? `<li>${nodeLink(node)}</li>` : '';
            })
            .join('')}</ul></li>`,
      )
      .join('')}</ol>`;
    return reply
      .header('Cache-Control', 'no-store')
      .type('text/html; charset=utf-8')
      .send(layout('Stichwortverzeichnis', content, true, config.CLASSIFIER_ENABLED));
  });

  app.get('/aktenplan', async (request, reply) => {
    if (!requireSession(request, reply, database, config)) return;
    const plan = getPlan();
    if (!plan)
      return reply
        .code(503)
        .header('Cache-Control', 'no-store')
        .send('Datenbestand nicht verfügbar');
    const roots = plan.snapshot.nodes.filter((node) => node.parentCode === null);
    const content = `<h1>Aktenplan</h1>${nodeList(roots)}`;
    return reply
      .header('Cache-Control', 'no-store')
      .type('text/html; charset=utf-8')
      .send(layout('Aktenplan', content, true, config.CLASSIFIER_ENABLED));
  });

  app.get<{ Params: { code: string } }>('/az/:code', async (request, reply) => {
    if (!requireSession(request, reply, database, config)) return;
    const plan = getPlan();
    const node = plan?.snapshot.byCode.get(request.params.code);
    if (!plan || !node)
      return reply
        .code(404)
        .header('Cache-Control', 'no-store')
        .send('Aktenzeichen nicht gefunden');
    const parent = node.parentCode ? plan.snapshot.byCode.get(node.parentCode) : undefined;
    const children = plan.snapshot.children.get(node.code) ?? [];
    const ancestors: PlanNode[] = [];
    let current = parent;
    while (current) {
      ancestors.unshift(current);
      current = current.parentCode ? plan.snapshot.byCode.get(current.parentCode) : undefined;
    }
    const breadcrumb = ancestors.map(nodeLink).join(' / ');
    const keywords = node.keywords.length
      ? `<section class="mt-4"><h2 class="h3">Stichwörter</h2><ul>${node.keywords.map((keyword) => `<li>${escapeHtml(keyword)}</li>`).join('')}</ul></section>`
      : '';
    const hint = node.classificationHint
      ? `<section class="mt-3"><h2 class="h3">Fachlicher Zuordnungshinweis</h2><p>${escapeHtml(node.classificationHint)}</p></section>`
      : '';
    const content = `<nav aria-label="Hierarchischer Pfad"><a href="/">Startseite</a> / ${breadcrumb}</nav><h1 class="mt-3">${escapeHtml(node.code)} ${escapeHtml(node.title)}</h1>${hint}<p><button class="btn btn-outline-secondary" type="button" data-copy-code="${escapeHtml(node.code)}">Aktenzeichen kopieren</button> <a class="btn btn-outline-secondary" href="/az/${encodeURIComponent(node.code)}.json">JSON</a> <a class="btn btn-outline-secondary" href="/az/${encodeURIComponent(node.code)}.md">Markdown</a> <a class="btn btn-outline-secondary" href="/druck/${encodeURIComponent(node.code)}">Drucken</a></p>${parent ? `<section><h2 class="h3">Übergeordnet</h2>${nodeLink(parent)}</section>` : ''}${keywords}<section class="mt-4"><h2 class="h3">Untergeordnet</h2>${nodeList(children)}</section><p class="mt-4"><a href="/az/${encodeURIComponent(node.code)}/teilbaum.md">Teilbaum als Markdown</a></p>`;
    return reply
      .header('Cache-Control', 'no-store')
      .type('text/html; charset=utf-8')
      .send(layout(`${node.code} ${node.title}`, content, true, config.CLASSIFIER_ENABLED));
  });

  app.get<{ Params: { code: string } }>('/az/:code.json', async (request, reply) => {
    if (!requireSession(request, reply, database, config)) return;
    const plan = getPlan();
    const node = plan?.snapshot.byCode.get(request.params.code);
    if (!plan || !node)
      return reply
        .code(404)
        .header('Cache-Control', 'no-store')
        .send({ fehler: 'Aktenzeichen nicht gefunden' });
    return reply.header('Cache-Control', 'no-store').send({
      ...node,
      parent: node.parentCode ? plan.snapshot.byCode.get(node.parentCode) : null,
      children: plan.snapshot.children.get(node.code) ?? [],
      commit: plan.snapshot.commit,
    });
  });

  app.get<{ Params: { code: string } }>('/az/:code.md', async (request, reply) => {
    if (!requireSession(request, reply, database, config)) return;
    const plan = getPlan();
    const node = plan?.snapshot.byCode.get(request.params.code);
    if (!plan || !node)
      return reply
        .code(404)
        .header('Cache-Control', 'no-store')
        .send('Aktenzeichen nicht gefunden');
    const parent = node.parentCode ? plan.snapshot.byCode.get(node.parentCode) : undefined;
    const children = plan.snapshot.children.get(node.code) ?? [];
    const markdown = `# ${markdownText(node.code)} ${markdownText(node.title)}\n\n- Art: ${node.kind}\n- Übergeordnet: ${parent ? `[${markdownText(parent.code)} ${markdownText(parent.title)}](${linkFor(parent.code)})` : 'Keines'}\n- Zuordnungshinweis: ${node.classificationHint ? markdownText(node.classificationHint) : 'Keiner'}\n- Stichwörter: ${node.keywords.map(markdownText).join(', ') || 'Keine'}\n\n## Untergeordnet\n\n${children.map((child) => `- [${markdownText(child.code)} ${markdownText(child.title)}](${linkFor(child.code)})`).join('\n') || 'Keine'}\n`;
    return reply
      .header('Cache-Control', 'no-store')
      .type('text/markdown; charset=utf-8')
      .send(markdown);
  });

  app.get<{ Params: { code: string } }>('/az/:code/teilbaum.md', async (request, reply) => {
    if (!requireSession(request, reply, database, config)) return;
    const plan = getPlan();
    const root = plan?.snapshot.byCode.get(request.params.code);
    if (!plan || !root)
      return reply
        .code(404)
        .header('Cache-Control', 'no-store')
        .send('Aktenzeichen nicht gefunden');
    const lines: string[] = [];
    const walk = (node: PlanNode, depth: number): void => {
      lines.push(
        `${'#'.repeat(Math.min(depth + 1, 6))} ${markdownText(node.code)} ${markdownText(node.title)}`,
      );
      if (node.classificationHint)
        lines.push(`Zuordnungshinweis: ${markdownText(node.classificationHint)}`);
      for (const child of plan.snapshot.children.get(node.code) ?? []) walk(child, depth + 1);
    };
    walk(root, 0);
    return reply
      .header('Cache-Control', 'no-store')
      .type('text/markdown; charset=utf-8')
      .send(`${lines.join('\n\n')}\n`);
  });

  app.get('/aktenplan.json', async (request, reply) => {
    if (!requireSession(request, reply, database, config)) return;
    const plan = getPlan();
    if (!plan)
      return reply
        .code(503)
        .header('Cache-Control', 'no-store')
        .send({ fehler: 'Datenbestand nicht verfügbar' });
    return reply.header('Cache-Control', 'no-store').send({
      commit: plan.snapshot.commit,
      activatedAt: plan.snapshot.activatedAt,
      nodes: plan.snapshot.nodes,
      keywords: Object.fromEntries(
        [...plan.snapshot.keywords].map(([key, codes]) => [
          plan.snapshot.keywordLabels.get(key) ?? key,
          codes,
        ]),
      ),
    });
  });

  app.get('/aktenplan.md', async (request, reply) => {
    if (!requireSession(request, reply, database, config)) return;
    const plan = getPlan();
    if (!plan)
      return reply
        .code(503)
        .header('Cache-Control', 'no-store')
        .send('Datenbestand nicht verfügbar');
    const markdown = `# Aktenplan\n\nDatenstand: ${plan.snapshot.commit}\n\n${plan.snapshot.nodes.map((node) => `- ${markdownText(node.code)} ${markdownText(node.title)}${node.classificationHint ? ` — Hinweis: ${markdownText(node.classificationHint)}` : ''}`).join('\n')}\n`;
    return reply
      .header('Cache-Control', 'no-store')
      .type('text/markdown; charset=utf-8')
      .send(markdown);
  });

  app.get<{ Params: { code: string }; Querystring: { format?: string } }>(
    '/druck/:code',
    async (request, reply) => {
      if (!requireSession(request, reply, database, config)) return;
      const plan = getPlan();
      const node = plan?.snapshot.byCode.get(request.params.code);
      if (!node)
        return reply
          .code(404)
          .header('Cache-Control', 'no-store')
          .send('Aktenzeichen nicht gefunden');
      const format = request.query.format === 'etikett' ? 'etikett' : 'ordnerruecken';
      const parent = node.parentCode ? plan?.snapshot.byCode.get(node.parentCode) : undefined;
      const printable =
        format === 'etikett'
          ? `<article class="druck-etiquette"><p class="druck-code">${escapeHtml(node.code)}</p><p class="druck-titel">${escapeHtml(node.title)}</p>${parent ? `<p class="druck-parent">${escapeHtml(parent.code)} · ${escapeHtml(parent.title)}</p>` : ''}</article>`
          : `<article class="druck-ruecken"><p class="druck-code">${escapeHtml(node.code)}</p><p class="druck-titel">${escapeHtml(node.title)}</p>${parent ? `<p class="druck-parent">${escapeHtml(parent.code)} · ${escapeHtml(parent.title)}</p>` : ''}</article>`;
      const content = `<nav class="druck-steuerung" aria-label="Druckformat"><h1>Druckansicht</h1><p>${nodeLink(node)}</p><div class="btn-group flex-wrap" role="group" aria-label="Format wählen"><a class="btn btn-outline-primary${format === 'etikett' ? ' active' : ''}" href="/druck/${encodeURIComponent(node.code)}?format=etikett">Ordneretikett</a><a class="btn btn-outline-primary${format === 'ordnerruecken' ? ' active' : ''}" href="/druck/${encodeURIComponent(node.code)}?format=ordnerruecken">Ordnerrücken</a></div><p class="form-text mt-2">${format === 'etikett' ? 'Einzelnes Etikett, 63,5 × 38,1 mm.' : 'Einzelner Ordnerrücken, 60 × 297 mm.'} Im Druckdialog Skalierung auf 100 % einstellen.</p><button class="btn btn-primary mt-3" type="button" data-print>Drucken</button></nav>${printable}`;
      return reply
        .header('Cache-Control', 'no-store')
        .type('text/html; charset=utf-8')
        .send(
          layout('Druckansicht', content, true).replace(
            '</head>',
            '<link rel="stylesheet" href="/app.css"></head>',
          ),
        );
    },
  );
}
