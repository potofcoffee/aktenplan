import { readFile } from 'node:fs/promises';
import path from 'node:path';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type Database from 'better-sqlite3';
import { z } from 'zod';
import type { AppConfig } from '../config/env.js';
import { getUserSession, type UserSession } from '../security/auth.js';
import {
  createInteractionCsrfToken,
  isSameOrigin,
  verifyInteractionCsrfToken,
} from '../security/origin.js';
import { renderLayout } from '../ui/layout.js';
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
import { recordAudit } from './store.js';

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
  csrf: z.string().max(200).optional(),
};
const gmailFormSchema = z
  .object({
    ...formBase,
    typ: z.literal('gmail'),
    clientId: z.string().trim().min(1).max(300),
    clientSecret: z.string().max(300),
    redirectUri: z.string().url().max(500),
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

function settingsForm(
  mailbox: MailboxConfig | null,
  token: string,
  typ: 'gmail' | 'imap',
  redirectUriDefault: string,
): string {
  const id = mailbox?.id ?? '';
  const name = mailbox?.name ?? '';
  const aktiv = mailbox === null || mailbox.aktiv;
  const hidden = `<input type="hidden" name="csrf" value="${escapeHtml(token)}"><input type="hidden" name="typ" value="${typ}">`;
  const common = `<div class="col-md-4"><label class="form-label" for="${typ}-id">Kennung</label><input class="form-control" id="${typ}-id" name="id" maxlength="64" pattern="[a-z0-9][a-z0-9-]{1,62}" required value="${escapeHtml(id)}" ${mailbox ? 'readonly' : ''}></div><div class="col-md-5"><label class="form-label" for="${typ}-name">Anzeigename</label><input class="form-control" id="${typ}-name" name="name" maxlength="100" required value="${escapeHtml(name)}"></div><div class="col-md-3 form-check align-self-end pb-2"><input class="form-check-input" type="checkbox" id="${typ}-aktiv" name="aktiv" value="1" ${aktiv ? 'checked' : ''}><label class="form-check-label" for="${typ}-aktiv">Aktiv</label></div>`;
  if (typ === 'gmail') {
    const settings = mailbox?.typ === 'gmail' ? mailbox.einstellungen : null;
    return `${hidden}<div class="row g-3">${common}<div class="col-md-6"><label class="form-label" for="gmail-client-id">OAuth-Client-ID</label><input class="form-control" id="gmail-client-id" name="clientId" maxlength="300" required value="${escapeHtml(settings?.clientId ?? '')}"></div><div class="col-md-6"><label class="form-label" for="gmail-client-secret">OAuth-Client-Secret</label><input class="form-control" id="gmail-client-secret" name="clientSecret" type="password" maxlength="300" autocomplete="new-password" value=""><small class="form-text">Bei einer Änderung leer lassen, um das gespeicherte Geheimnis zu behalten.</small></div><div class="col-md-6"><label class="form-label" for="gmail-redirect">Redirect-URI</label><input class="form-control" id="gmail-redirect" name="redirectUri" type="url" maxlength="500" required value="${escapeHtml(settings?.redirectUri ?? redirectUriDefault)}"></div><div class="col-md-6"><label class="form-label" for="gmail-modus">Modus</label><select class="form-select" id="gmail-modus" name="modus"><option value="archiviert" ${settings?.modus !== 'labels' ? 'selected' : ''}>Archivierte Nachrichten</option><option value="labels" ${settings?.modus === 'labels' ? 'selected' : ''}>Eingangslabels</option></select></div><div class="col-md-6"><label class="form-label" for="gmail-labels">Eingangslabels (kommagetrennt)</label><input class="form-control" id="gmail-labels" name="labels" maxlength="2000" value="${escapeHtml((settings?.labels ?? []).join(', '))}"></div><div class="col-md-6"><label class="form-label" for="gmail-status">Statuslabels (kommagetrennt)</label><input class="form-control" id="gmail-status" name="statusLabels" maxlength="2000" value="${escapeHtml((settings?.statusLabels ?? []).join(', '))}"></div></div>`;
  }
  const settings = mailbox?.typ === 'imap' ? mailbox.einstellungen : null;
  return `${hidden}<div class="row g-3">${common}<div class="col-md-6"><label class="form-label" for="imap-host">Host</label><input class="form-control" id="imap-host" name="host" maxlength="200" required value="${escapeHtml(settings?.host ?? '')}"></div><div class="col-md-3"><label class="form-label" for="imap-port">Port (TLS)</label><input class="form-control" id="imap-port" name="port" type="number" min="1" max="65535" required value="${settings?.port ?? 993}"></div><div class="col-md-3"><label class="form-label" for="imap-user">Benutzer</label><input class="form-control" id="imap-user" name="user" maxlength="200" required value="${escapeHtml(settings?.user ?? '')}"></div><div class="col-md-6"><label class="form-label" for="imap-password">Passwort</label><input class="form-control" id="imap-password" name="password" type="password" maxlength="300" autocomplete="new-password" value=""><small class="form-text">Bei einer Änderung leer lassen, um das gespeicherte Geheimnis zu behalten.</small></div><div class="col-md-3"><label class="form-label" for="imap-archiv">Archivordner</label><input class="form-control" id="imap-archiv" name="archivOrdner" maxlength="120" required value="${escapeHtml(settings?.archivOrdner ?? 'Archiv')}"></div><div class="col-md-3"><label class="form-label" for="imap-eingang">Eingangsordner</label><input class="form-control" id="imap-eingang" name="eingangOrdner" maxlength="120" required value="${escapeHtml(settings?.eingangOrdner ?? 'INBOX')}"></div></div>`;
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
            : `<a class="btn btn-sm btn-outline-primary" href="/postfaecher/gmail/${encodeURIComponent(mailbox.id)}/verbinden">Verbinden</a>`
          : '—';
      return `<tr><td class="font-monospace">${escapeHtml(mailbox.id)}</td><td>${escapeHtml(mailbox.name)}</td><td>${escapeHtml(mailbox.typ)}</td><td>${mailbox.aktiv ? 'Aktiv' : 'Inaktiv'}</td><td>${connected === true ? 'Verbunden' : connected === false ? 'Nicht verbunden' : 'IMAP'}</td><td>${connection}</td><td><form method="post" action="/postfaecher/${encodeURIComponent(mailbox.id)}/loeschen" class="d-inline"><input type="hidden" name="csrf" value="${escapeHtml(token)}"><button class="btn btn-sm btn-outline-danger" type="submit">Löschen</button></form></td></tr>`;
    })
    .join('');
  const redirectUri = defaultRedirectUri(config);
  const gmailHilfe = `<details class="mb-3" data-gmail-hilfe><summary class="fw-semibold">Gmail Schritt für Schritt einrichten</summary><div class="pt-3"><ol><li>In der <a href="https://console.cloud.google.com/apis/library/gmail.googleapis.com" target="_blank" rel="noopener noreferrer">Google Cloud Console</a> die <strong>Gmail API</strong> für ein Projekt aktivieren.</li><li>Unter <a href="https://console.cloud.google.com/apis/credentials" target="_blank" rel="noopener noreferrer">Anmeldeinformationen</a> <strong>OAuth-Client-ID</strong> erstellen und als Anwendungstyp <strong>Webanwendung</strong> wählen.</li><li>Als <strong>autorisierte Weiterleitungs-URI</strong> genau diesen Wert eintragen: <code class="text-break" data-redirect-uri>${escapeHtml(redirectUri)}</code> <button class="btn btn-sm btn-outline-secondary" type="button" data-copy-redirect data-copy-value="${escapeHtml(redirectUri)}">Kopieren</button><span class="visually-hidden" role="status" aria-live="polite" data-copy-status></span></li><li>Die erzeugte <strong>Client-ID</strong> und das <strong>Client-Secret</strong> in das Formular „Gmail-Postfach anlegen" kopieren. Das Secret wird verschlüsselt gespeichert und nicht wieder angezeigt.</li><li>Nach dem Speichern auf <strong>Verbinden</strong> klicken und den Google-Freigabedialog bestätigen.</li></ol><p class="text-body-secondary mb-0">Die Zugangsdaten stammen aus deinem eigenen Google-Konto; sie können nicht von Aktenplan erzeugt werden. Der Zustimmungsbildschirm muss den Zugriff auf Gmail erlauben.</p></div></details>`;
  const editor = (mailbox: MailboxConfig | null, typ: 'gmail' | 'imap'): string =>
    `<details class="mb-2"><summary class="fw-semibold">${mailbox ? `${escapeHtml(mailbox.name)} bearbeiten` : typ === 'gmail' ? 'Gmail-Postfach anlegen' : 'IMAP-Postfach anlegen'}</summary><form method="post" action="/postfaecher" class="pt-3">${settingsForm(mailbox, token, typ, redirectUri)}<div class="col-12 mt-3"><button class="btn btn-primary" type="submit">Speichern</button></div></form></details>`;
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
      .send(renderPage(database, config, user, Boolean(config.ABLAGE_GMAIL_CLIENT_ID)));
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
      const old = previous?.typ === 'gmail' ? previous.einstellungen.clientSecret : '';
      mailbox = {
        id: body.id,
        typ: 'gmail',
        name: body.name,
        aktiv,
        einstellungen: {
          clientId: body.clientId,
          clientSecret: body.clientSecret || old,
          redirectUri: body.redirectUri,
          labels: commaList(body.labels),
          statusLabels: commaList(body.statusLabels),
          modus: body.modus,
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

  app.get('/postfaecher/gmail/:id/verbinden', async (request, reply) => {
    const user = requireAdmin(request, reply, database, config);
    if (!user) return;
    const { id } = request.params as { id: string };
    if (!idSchema.safeParse(id).success)
      return reply.code(400).send({ fehler: 'Ungültige Kennung.' });
    const client = oauth(id);
    if (!client) return reply.code(404).send({ fehler: 'Postfach nicht gefunden.' });
    const { url } = client.authorizationUrl(user.id);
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
    return reply.redirect(`/postfaecher?gmail=${connected ? 'verbunden' : 'fehlgeschlagen'}`, 303);
  });
}
