import { readFile } from 'node:fs/promises';
import path from 'node:path';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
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
import type { SourceAdapter } from './adapters.js';
import type { GmailOAuth } from './gmail.js';
import {
  deleteMailbox,
  getMailbox,
  gmailConnected,
  listMailboxes,
  MAILBOX_ID_PATTERN,
  saveMailbox,
  type MailboxConfig,
} from './mailboxes.js';
import { createJob, recordAudit } from './store.js';

const CSRF_CONTEXT = 'postfaecher';

const escapeHtml = (value: string): string =>
  value.replace(
    /[&<>"']/gu,
    (character) =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character] ??
      character,
  );

const idSchema = z.string().regex(MAILBOX_ID_PATTERN);
const commaList = (value: string): string[] =>
  value
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean);

const formBase = {
  id: idSchema,
  name: z.string().trim().min(1).max(100),
  aktiv: z.string().optional(),
  intervallMinuten: z.coerce.number().int().min(0).max(1440),
  batchGroesse: z.coerce.number().int().min(1).max(100),
  csrf: z.string().max(200).optional(),
};
const gmailFormSchema = z
  .object({
    ...formBase,
    typ: z.literal('gmail'),
    labels: z.string().max(2000),
    statusLabels: z.string().max(2000),
    modus: z.enum(['archiviert', 'labels']),
  })
  .strict();
const imapFormSchema = z
  .object({
    ...formBase,
    typ: z.literal('imap'),
    host: z.string().trim().min(1).max(200),
    port: z.coerce.number().int().min(1).max(65535),
    user: z.string().trim().min(1).max(200),
    password: z.string().max(300),
    archivOrdner: z.string().trim().min(1).max(120),
    eingangOrdner: z.string().trim().min(1).max(120),
  })
  .strict();
const mailboxFormSchema = z.discriminatedUnion('typ', [gmailFormSchema, imapFormSchema]);
const idFormSchema = z.object({ id: idSchema, csrf: z.string().max(200).optional() }).strict();
const connectSchema = z
  .object({
    email: z.string().trim().email().max(320),
    csrf: z.string().max(200).optional(),
  })
  .strict();
const labelsSchema = z
  .object({
    labels: z.unknown().optional(),
    statusLabels: z.unknown().optional(),
    csrf: z.string().max(200).optional(),
  })
  .strict();

function labelWerte(value: unknown): string[] {
  const entries = Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === 'string')
    : typeof value === 'string'
      ? value.split(',')
      : [];
  return [...new Set(entries.map((entry) => entry.trim()).filter(Boolean))].slice(0, 20);
}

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

function requireAdmin(
  request: FastifyRequest,
  reply: FastifyReply,
  database: Database.Database,
  config: AppConfig,
): UserSession | null {
  if (!config.ABLAGE_ENABLED) {
    void reply.code(404).send({ fehler: 'Nicht gefunden' });
    return null;
  }
  const user = getUserSession(database, request, config.NODE_ENV === 'production');
  if (!user || !user.isAdmin) {
    void reply.header('Cache-Control', 'no-store').code(403).send({ fehler: 'Nicht berechtigt' });
    return null;
  }
  return user;
}

/** Die in Google zu hinterlegende Weiterleitungs-URI ergibt sich immer aus APP_URL. */
export function defaultRedirectUri(config: AppConfig): string {
  return `${config.APP_URL.replace(/\/+$/u, '')}/oauth/gmail/callback`;
}

function scanFelder(
  typ: 'gmail' | 'imap',
  settings: { readonly intervallMinuten: number; readonly batchGroesse: number } | null,
): string {
  return `<div class="col-md-4"><label class="form-label" for="${typ}-intervall">Prüfintervall in Minuten (0 = aus)</label><input class="form-control" id="${typ}-intervall" name="intervallMinuten" type="number" min="0" max="1440" step="1" required value="${settings?.intervallMinuten ?? 0}"><small class="form-text">0 deaktiviert das automatische Scannen für dieses Konto.</small></div><div class="col-md-4"><label class="form-label" for="${typ}-batch">Batch-Größe je Lauf</label><input class="form-control" id="${typ}-batch" name="batchGroesse" type="number" min="1" max="100" step="1" required value="${settings?.batchGroesse ?? 10}"><small class="form-text">Höchstzahl neuer Aufträge pro Prüflauf.</small></div>`;
}

function settingsForm(mailbox: MailboxConfig | null, token: string, typ: 'gmail' | 'imap'): string {
  const id = mailbox?.id ?? '';
  const name = mailbox?.name ?? '';
  const aktiv = mailbox === null || mailbox.aktiv;
  const hidden = `<input type="hidden" name="csrf" value="${escapeHtml(token)}"><input type="hidden" name="typ" value="${typ}">`;
  const common = `<div class="col-md-4"><label class="form-label" for="${typ}-id">Kennung</label><input class="form-control" id="${typ}-id" name="id" maxlength="64" pattern="[a-z0-9][a-z0-9-]{1,62}" required value="${escapeHtml(id)}" ${mailbox ? 'readonly' : ''}></div><div class="col-md-5"><label class="form-label" for="${typ}-name">Anzeigename</label><input class="form-control" id="${typ}-name" name="name" maxlength="100" required value="${escapeHtml(name)}"></div><div class="col-md-3 form-check align-self-end pb-2"><input class="form-check-input" type="checkbox" id="${typ}-aktiv" name="aktiv" value="1" ${aktiv ? 'checked' : ''}><label class="form-check-label" for="${typ}-aktiv">Aktiv</label></div>`;
  if (typ === 'gmail') {
    const settings = mailbox?.typ === 'gmail' ? mailbox.einstellungen : null;
    return `${hidden}<div class="row g-3">${common}<div class="col-md-6"><label class="form-label" for="gmail-modus">Eingangsbereich</label><select class="form-select" id="gmail-modus" name="modus"><option value="archiviert" ${settings?.modus !== 'labels' ? 'selected' : ''}>Archivierte Nachrichten (ohne Posteingang)</option><option value="labels" ${settings?.modus === 'labels' ? 'selected' : ''}>Bestimmte Eingangslabels</option></select></div><div class="col-md-6"><label class="form-label" for="gmail-labels">Eingangslabels (kommagetrennt, nur im Labelmodus)</label><input class="form-control" id="gmail-labels" name="labels" maxlength="2000" value="${escapeHtml((settings?.labels ?? []).join(', '))}"></div><div class="col-md-6"><label class="form-label" for="gmail-status">Statuslabels (kommagetrennt)</label><input class="form-control" id="gmail-status" name="statusLabels" maxlength="2000" value="${escapeHtml((settings?.statusLabels ?? []).join(', '))}"></div>${scanFelder('gmail', settings)}</div>`;
  }
  const settings = mailbox?.typ === 'imap' ? mailbox.einstellungen : null;
  return `${hidden}<div class="row g-3">${common}<div class="col-md-6"><label class="form-label" for="imap-host">Host</label><input class="form-control" id="imap-host" name="host" maxlength="200" required value="${escapeHtml(settings?.host ?? '')}"></div><div class="col-md-3"><label class="form-label" for="imap-port">Port (TLS)</label><input class="form-control" id="imap-port" name="port" type="number" min="1" max="65535" required value="${settings?.port ?? 993}"></div><div class="col-md-3"><label class="form-label" for="imap-user">Benutzer</label><input class="form-control" id="imap-user" name="user" maxlength="200" required value="${escapeHtml(settings?.user ?? '')}"></div><div class="col-md-6"><label class="form-label" for="imap-password">Passwort</label><input class="form-control" id="imap-password" name="password" type="password" maxlength="300" autocomplete="new-password" value=""><small class="form-text">Bei einer Änderung leer lassen, um das gespeicherte Geheimnis zu behalten.</small></div><div class="col-md-3"><label class="form-label" for="imap-archiv">Archivordner</label><input class="form-control" id="imap-archiv" name="archivOrdner" maxlength="120" required value="${escapeHtml(settings?.archivOrdner ?? 'Archiv')}"></div><div class="col-md-3"><label class="form-label" for="imap-eingang">Eingangsordner</label><input class="form-control" id="imap-eingang" name="eingangOrdner" maxlength="120" required value="${escapeHtml(settings?.eingangOrdner ?? 'INBOX')}"></div>${scanFelder('imap', settings)}</div>`;
}

function renderPage(
  database: Database.Database,
  config: AppConfig,
  user: UserSession,
  legacyGmail: boolean,
): string {
  const secret = config.ABLAGE_CREDENTIAL_SECRET;
  const mailboxes = listMailboxes(database, secret);
  const token = createInteractionCsrfToken(CSRF_CONTEXT, user.id, config.APP_SECRET);
  const rows = mailboxes
    .map((mailbox) => {
      const connected =
        mailbox.typ === 'gmail'
          ? gmailConnected(database, mailbox.id)
          : '<span class="badge text-bg-info">IMAP</span>';
      const connection =
        mailbox.typ === 'gmail'
          ? connected
            ? `<form method="post" action="/postfaecher/gmail/${encodeURIComponent(mailbox.id)}/trennen" class="d-inline"><input type="hidden" name="csrf" value="${escapeHtml(token)}"><button class="btn btn-sm btn-outline-danger" type="submit">Freigabe trennen</button></form>`
            : `<form method="post" action="/postfaecher/gmail/${encodeURIComponent(mailbox.id)}/verbinden" class="d-flex gap-1 flex-wrap align-items-center"><input type="hidden" name="csrf" value="${escapeHtml(token)}"><label class="visually-hidden" for="connect-${escapeHtml(mailbox.id)}">Gmail-Adresse für ${escapeHtml(mailbox.name)}</label><input class="form-control form-control-sm" style="max-width:16rem" id="connect-${escapeHtml(mailbox.id)}" name="email" type="email" required placeholder="name@gmail.com"><button class="btn btn-sm btn-outline-primary" type="submit">Verbinden</button></form>`
          : '—';
      return `<tr><td class="font-monospace">${escapeHtml(mailbox.id)}</td><td>${escapeHtml(mailbox.name)}</td><td>${escapeHtml(mailbox.typ)}</td><td>${mailbox.aktiv ? 'Aktiv' : 'Inaktiv'}</td><td>${connected === true ? 'Verbunden' : connected === false ? 'Nicht verbunden' : 'IMAP'}</td><td>${connection} <form method="post" action="/postfaecher/${encodeURIComponent(mailbox.id)}/testen" class="d-inline mt-1"><input type="hidden" name="csrf" value="${escapeHtml(token)}"><button class="btn btn-sm btn-outline-secondary" type="submit" title="Erste ausstehende Nachricht im Trockenlauf klassifizieren">Testnachricht</button></form></td><td><form method="post" action="/postfaecher/${encodeURIComponent(mailbox.id)}/loeschen" class="d-inline"><input type="hidden" name="csrf" value="${escapeHtml(token)}"><button class="btn btn-sm btn-outline-danger" type="submit">Löschen</button></form></td></tr>`;
    })
    .join('');
  const redirectUri = defaultRedirectUri(config);
  const gmailHilfe = `<details class="mb-3" data-gmail-hilfe><summary class="fw-semibold">Gmail Schritt für Schritt einrichten</summary><div class="pt-3"><ol><li>In der <a href="https://console.cloud.google.com/apis/library/gmail.googleapis.com" target="_blank" rel="noopener noreferrer">Google Cloud Console</a> die <strong>Gmail API</strong> für ein Projekt aktivieren.</li><li>Unter <a href="https://console.cloud.google.com/apis/credentials" target="_blank" rel="noopener noreferrer">Anmeldeinformationen</a> <strong>OAuth-Client-ID</strong> erstellen und als Anwendungstyp <strong>Webanwendung</strong> wählen.</li><li>Als <strong>autorisierte Weiterleitungs-URI</strong> genau diesen Wert eintragen: <code class="text-break" data-redirect-uri>${escapeHtml(redirectUri)}</code> <button class="btn btn-sm btn-outline-secondary" type="button" data-copy-redirect data-copy-value="${escapeHtml(redirectUri)}">Kopieren</button><span class="visually-hidden" role="status" aria-live="polite" data-copy-status></span></li><li>Client-ID und Client-Secret <strong>einmalig in der .env</strong> des Servers eintragen: <code>ABLAGE_GMAIL_CLIENT_ID</code>, <code>ABLAGE_GMAIL_CLIENT_SECRET</code> und <code>ABLAGE_GMAIL_REDIRECT_URI</code> mit dem Wert oben. Danach den Dienst neu starten.</li><li>Das Postfach unten anlegen und anschließend auf <strong>Verbinden</strong> klicken und den Google-Freigabedialog bestätigen.</li></ol><p class="text-body-secondary mb-0">Die OAuth-Zugangsdaten gelten installationsweit für alle Gmail-Konten und werden nicht pro Konto erfasst. Aktuell: ${config.ABLAGE_GMAIL_CLIENT_ID ? '<span class="badge text-bg-success">OAuth-Client in der Umgebung konfiguriert</span>' : '<span class="badge text-bg-warning">OAuth-Client fehlt in der Umgebung</span>'}</p></div></details>`;
  const editor = (mailbox: MailboxConfig | null, typ: 'gmail' | 'imap'): string =>
    `<details class="mb-2"><summary class="fw-semibold">${mailbox ? `${escapeHtml(mailbox.name)} bearbeiten` : typ === 'gmail' ? 'Gmail-Postfach anlegen' : 'IMAP-Postfach anlegen'}</summary><form method="post" action="/postfaecher" class="pt-3">${settingsForm(mailbox, token, typ)}<div class="col-12 mt-3"><button class="btn btn-primary" type="submit">Speichern</button></div></form></details>`;
  const legacyHint = legacyGmail
    ? '<p class="text-body-secondary">Ein Postfach aus der Umgebungskonfiguration bleibt als Rückfall aktiv. Neue Postfächer werden hier angelegt.</p>'
    : '';
  return renderLayout({
    title: 'E-Mail-Postfächer',
    active: 'postfaecher',
    user,
    config,
    headScripts: '<script type="module" src="/mailboxes.js"></script>',
    content: `<section class="card mb-4" aria-labelledby="postfaecher-heading"><div class="card-body"><h1 class="h3" id="postfaecher-heading">E-Mail-Postfächer</h1><p class="text-body-secondary">Beliebig viele Gmail- und IMAP-Postfächer werden verschlüsselt in der Betriebsdatenbank gespeichert. Eine Änderung wird ohne Neustart wirksam. Nachrichteninhalte werden nicht dauerhaft gespeichert.</p>${legacyHint}<div class="table-responsive"><table class="table table-striped align-middle"><thead><tr><th scope="col">Kennung</th><th scope="col">Name</th><th scope="col">Typ</th><th scope="col">Status</th><th scope="col">Freigabe</th><th scope="col">Verbindung</th><th scope="col">Aktionen</th></tr></thead><tbody>${rows || '<tr><td colspan="7">Noch keine Postfächer konfiguriert.</td></tr>'}</tbody></table></div><h2 class="h4 mt-4">Postfach konfigurieren</h2>${gmailHilfe}${mailboxes.map((mailbox) => editor(mailbox, mailbox.typ)).join('')}${editor(null, 'gmail')}${editor(null, 'imap')}</div></section>`,
  });
}

export function registerMailboxRoutes(
  app: FastifyInstance,
  database: Database.Database,
  config: AppConfig,
  secret: string,
  oauth: (sourceId: string) => GmailOAuth | null,
  sourceFor: (sourceId: string) => SourceAdapter | null,
  labelsFor: (
    sourceId: string,
  ) => Promise<readonly { readonly id: string; readonly name: string }[] | null>,
  getPlan: () => PlanService | null,
): void {
  app.get('/mailboxes.js', async (_request, reply) =>
    reply
      .header('Cache-Control', 'no-store')
      .type('text/javascript; charset=utf-8')
      .send(await readFile(path.resolve('public/mailboxes.js'))),
  );

  app.get('/postfaecher', async (request, reply) => {
    const user = requireAdmin(request, reply, database, config);
    if (!user) return;
    return reply
      .header('Cache-Control', 'no-store')
      .type('text/html; charset=utf-8')
      .send(renderPage(database, config, user, Boolean(config.ABLAGE_GMAIL_LABELS)));
  });

  app.post('/postfaecher', async (request, reply) => {
    const user = requireAdmin(request, reply, database, config);
    if (!user) return;
    const parsed = mailboxFormSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ fehler: 'Ungültige Postfachangaben.' });
    if (!allowed(request, parsed.data.csrf, user, config))
      return reply.code(403).send({ fehler: 'Ungültige Herkunft der Anfrage.' });
    const body = parsed.data;
    const previous = getMailbox(database, secret, body.id);
    const aktiv = body.aktiv === '1' || body.aktiv === 'on';
    let mailbox: MailboxConfig;
    if (body.typ === 'gmail') {
      mailbox = {
        id: body.id,
        typ: 'gmail',
        name: body.name,
        aktiv,
        einstellungen: {
          labels: commaList(body.labels),
          statusLabels: commaList(body.statusLabels),
          modus: body.modus,
          intervallMinuten: body.intervallMinuten,
          batchGroesse: body.batchGroesse,
        },
      };
    } else {
      const old = previous?.typ === 'imap' ? previous.einstellungen.password : '';
      mailbox = {
        id: body.id,
        typ: 'imap',
        name: body.name,
        aktiv,
        einstellungen: {
          host: body.host,
          port: body.port,
          user: body.user,
          password: body.password || old,
          archivOrdner: body.archivOrdner,
          eingangOrdner: body.eingangOrdner,
          intervallMinuten: body.intervallMinuten,
          batchGroesse: body.batchGroesse,
        },
      };
    }
    saveMailbox(database, secret, mailbox);
    recordAudit(database, {
      actor: user.id,
      event: 'postfach_gespeichert',
      detail: `${mailbox.typ}:${mailbox.id}`,
    });
    return reply.redirect(`/postfaecher?gespeichert=${encodeURIComponent(mailbox.id)}`, 303);
  });

  app.post('/postfaecher/:id/loeschen', async (request, reply) => {
    const user = requireAdmin(request, reply, database, config);
    if (!user) return;
    const parsed = idFormSchema.safeParse({
      ...(request.params as object),
      ...(request.body as object),
    });
    if (!parsed.success) return reply.code(400).send({ fehler: 'Ungültige Postfachkennung.' });
    if (!allowed(request, parsed.data.csrf, user, config))
      return reply.code(403).send({ fehler: 'Ungültige Herkunft der Anfrage.' });
    deleteMailbox(database, parsed.data.id);
    recordAudit(database, {
      actor: user.id,
      event: 'postfach_geloescht',
      detail: parsed.data.id,
    });
    return reply.redirect('/postfaecher', 303);
  });

  app.post('/postfaecher/:id/testen', async (request, reply) => {
    const user = requireAdmin(request, reply, database, config);
    if (!user) return;
    const parsed = idFormSchema.safeParse({
      ...(request.params as object),
      ...(request.body as object),
    });
    if (!parsed.success) return reply.code(400).send({ fehler: 'Ungültige Postfachkennung.' });
    if (!allowed(request, parsed.data.csrf, user, config))
      return reply.code(403).send({ fehler: 'Ungültige Herkunft der Anfrage.' });
    const source = sourceFor(parsed.data.id);
    if (!source?.listPending)
      return reply.code(400).send({ fehler: 'Für dieses Postfach ist kein Testlauf möglich.' });
    const references = await source.listPending(1);
    const reference = references[0];
    if (!reference) return reply.redirect('/postfaecher?test=leer', 303);
    const result = createJob(database, {
      reference,
      purpose: 'eingang',
      profile: 'email',
      strategy: 'nur-klassifizieren',
      dryRun: true,
      approvedBy: null,
      requestedBy: user.id,
      snapshotCommit: getPlan()?.snapshot.commit ?? null,
    });
    recordAudit(database, {
      actor: user.id,
      event: 'testnachricht_vorgemerkt',
      detail: `${parsed.data.id}:${reference.objectId}`,
    });
    return reply.redirect(`/auftraege/${encodeURIComponent(result.id)}`, 303);
  });

  app.post('/postfaecher/gmail/:id/verbinden', async (request, reply) => {
    const user = requireAdmin(request, reply, database, config);
    if (!user) return;
    const { id } = request.params as { id: string };
    if (!idSchema.safeParse(id).success)
      return reply.code(400).send({ fehler: 'Ungültige Kennung.' });
    const parsed = connectSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ fehler: 'Ungültige Gmail-Adresse.' });
    if (!allowed(request, parsed.data.csrf, user, config))
      return reply.code(403).send({ fehler: 'Ungültige Herkunft der Anfrage.' });
    const client = oauth(id);
    if (!client) return reply.code(404).send({ fehler: 'Postfach nicht gefunden.' });
    const { url } = client.authorizationUrl(user.id, parsed.data.email);
    return reply.header('Cache-Control', 'no-store').redirect(url, 302);
  });

  app.post('/postfaecher/gmail/:id/trennen', async (request, reply) => {
    const user = requireAdmin(request, reply, database, config);
    if (!user) return;
    const parsed = idFormSchema.safeParse({
      ...(request.params as object),
      ...(request.body as object),
    });
    if (!parsed.success) return reply.code(400).send({ fehler: 'Ungültige Postfachkennung.' });
    if (!allowed(request, parsed.data.csrf, user, config))
      return reply.code(403).send({ fehler: 'Ungültige Herkunft der Anfrage.' });
    const client = oauth(parsed.data.id);
    if (!client) return reply.code(404).send({ fehler: 'Postfach nicht gefunden.' });
    client.revoke();
    recordAudit(database, {
      actor: user.id,
      event: 'postfach_freigabe_getrennt',
      detail: parsed.data.id,
    });
    return reply.redirect('/postfaecher', 303);
  });

  app.get('/oauth/gmail/callback', async (request, reply) => {
    const query = request.query as Record<string, unknown>;
    const state = typeof query['state'] === 'string' ? query['state'] : '';
    const code = typeof query['code'] === 'string' ? query['code'] : '';
    const sourceId = state.split('.')[0] ?? '';
    if (!code || code.length > 512 || !idSchema.safeParse(sourceId).success || state.length > 160)
      return reply.code(400).send({ fehler: 'Ungültiger OAuth-Rückruf.' });
    const client = oauth(sourceId);
    if (!client) return reply.code(400).send({ fehler: 'Postfach nicht gefunden.' });
    const connected = await client.complete(state, code);
    if (!connected) return reply.redirect('/postfaecher?gmail=fehlgeschlagen', 303);
    return reply.redirect(
      `/postfaecher/gmail/${encodeURIComponent(sourceId)}/labels?verbunden=1`,
      303,
    );
  });

  const labelAuswahl = (
    mailbox: MailboxConfig,
    labels: readonly { readonly id: string; readonly name: string }[],
    token: string,
  ): string => {
    const current = mailbox.typ === 'gmail' ? mailbox.einstellungen : null;
    const checkboxes = (name: string, selected: readonly string[]): string =>
      labels
        .map(
          (label) =>
            `<div class="form-check"><input class="form-check-input" type="checkbox" id="${escapeHtml(name)}-${escapeHtml(label.id)}" name="${name}" value="${escapeHtml(label.id)}" ${selected.includes(label.id) ? 'checked' : ''}><label class="form-check-label" for="${escapeHtml(name)}-${escapeHtml(label.id)}">${escapeHtml(label.name)} <small class="text-body-secondary">(${escapeHtml(label.id)})</small></label></div>`,
        )
        .join('');
    return `<form method="post" action="/postfaecher/gmail/${encodeURIComponent(mailbox.id)}/labels"><input type="hidden" name="csrf" value="${escapeHtml(token)}"><fieldset class="mb-3"><legend class="h6">Eingangslabels – aus diesen Labels werden neue Nachrichten gelesen</legend>${checkboxes('labels', current?.labels ?? [])}</fieldset><fieldset class="mb-3"><legend class="h6">Statuslabels – als erledigt markierte Nachrichten</legend>${checkboxes('statusLabels', current?.statusLabels ?? [])}</fieldset><button class="btn btn-primary" type="submit">Auswahl speichern</button></form>`;
  };

  app.get('/postfaecher/gmail/:id/labels', async (request, reply) => {
    const user = requireAdmin(request, reply, database, config);
    if (!user) return;
    const { id } = request.params as { id: string };
    if (!idSchema.safeParse(id).success)
      return reply.code(400).send({ fehler: 'Ungültige Kennung.' });
    const mailbox = getMailbox(database, config.ABLAGE_CREDENTIAL_SECRET, id);
    if (!mailbox || mailbox.typ !== 'gmail')
      return reply.code(404).send({ fehler: 'Postfach nicht gefunden.' });
    const labels = await labelsFor(id);
    if (!labels) return reply.code(503).send({ fehler: 'Labels konnten nicht geladen werden.' });
    const token = createInteractionCsrfToken(CSRF_CONTEXT, user.id, config.APP_SECRET);
    const client = oauth(id);
    const account = client && 'accountEmail' in client ? client.accountEmail() : null;
    const success =
      (request.query as Record<string, unknown>)['verbunden'] === '1'
        ? '<div class="alert alert-success" role="alert">Google-Freigabe erteilt. Bitte die Labels auswählen.</div>'
        : '';
    const html = renderLayout({
      title: 'Gmail-Labels auswählen',
      active: 'postfaecher',
      user,
      config,
      content: `<section class="card" aria-labelledby="labels-heading"><div class="card-body"><h1 class="h3" id="labels-heading">Gmail-Labels für ${escapeHtml(mailbox.name)}</h1><p class="text-body-secondary">${account ? `Verbunden als <strong>${escapeHtml(account)}</strong>. ` : ''}Wähle die Labels, aus denen neue Nachrichten gelesen werden, sowie die Labels, die als erledigt gelten. Ohne Eingangslabel werden archivierte Nachrichten geprüft.</p>${success}${labels.length ? labelAuswahl(mailbox, labels, token) : '<p>Keine Labels im Postfach gefunden.</p>'}</div></section>`,
    });
    return reply.header('Cache-Control', 'no-store').type('text/html; charset=utf-8').send(html);
  });

  app.post('/postfaecher/gmail/:id/labels', async (request, reply) => {
    const user = requireAdmin(request, reply, database, config);
    if (!user) return;
    const { id } = request.params as { id: string };
    if (!idSchema.safeParse(id).success)
      return reply.code(400).send({ fehler: 'Ungültige Kennung.' });
    const parsed = labelsSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ fehler: 'Ungültige Labelauswahl.' });
    if (!allowed(request, parsed.data.csrf, user, config))
      return reply.code(403).send({ fehler: 'Ungültige Herkunft der Anfrage.' });
    const mailbox = getMailbox(database, config.ABLAGE_CREDENTIAL_SECRET, id);
    if (!mailbox || mailbox.typ !== 'gmail')
      return reply.code(404).send({ fehler: 'Postfach nicht gefunden.' });
    const labels = labelWerte(parsed.data.labels);
    const statusLabels = labelWerte(parsed.data.statusLabels);
    saveMailbox(database, config.ABLAGE_CREDENTIAL_SECRET, {
      ...mailbox,
      einstellungen: {
        ...mailbox.einstellungen,
        labels,
        statusLabels,
        modus: labels.length > 0 ? 'labels' : 'archiviert',
      },
    });
    recordAudit(database, {
      actor: user.id,
      event: 'postfach_labels_gespeichert',
      detail: `${id}:${labels.length}/${statusLabels.length}`,
    });
    return reply.redirect('/postfaecher?labels=gespeichert', 303);
  });
}
