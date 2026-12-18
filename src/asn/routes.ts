import { readFile } from 'node:fs/promises';
import path from 'node:path';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type Database from 'better-sqlite3';
import type { AppConfig } from '../config/env.js';
import { getUserSession, type UserSession } from '../security/auth.js';
import {
  createInteractionCsrfToken,
  isSameOrigin,
  verifyInteractionCsrfToken,
} from '../security/origin.js';
import { renderLayout } from '../ui/layout.js';
import { generateAsnPdf } from './pdf.js';
import { LABEL_PROFILES } from './profiles.js';
import { validateAsnInput } from './validation.js';

const CSRF_CONTEXT = 'asn';

const escapeHtml = (value: string): string =>
  value.replace(
    /[&<>"']/gu,
    (character) =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character] ??
      character,
  );

/** Standardwerte, die auch der Browser lokal merkt. */
export const ASN_DEFAULTS = {
  profil: 'avery-l4731rev-25',
  praefix: 'ASN',
  startAsn: '1',
  anzahl: '189',
  startPosition: '0',
  versatzX: '0',
  versatzY: '0',
  qrGroesse: '8',
  ruhigzone: '4',
  modus: 'vorschau',
  zweizeilig: 'aus',
} as const;

function formValue(
  raw: Record<string, unknown> | undefined,
  key: keyof typeof ASN_DEFAULTS,
): string {
  const value = raw?.[key];
  return typeof value === 'string' ? value : ASN_DEFAULTS[key];
}

function renderAsnPage(
  config: AppConfig,
  user: UserSession,
  values: Record<string, unknown> | undefined,
  hinweise: readonly string[] = [],
): string {
  const token = createInteractionCsrfToken(CSRF_CONTEXT, user.id, config.APP_SECRET);
  const field = (
    name: keyof typeof ASN_DEFAULTS,
    label: string,
    type = 'text',
    extra = '',
  ): string =>
    `<div class="col-md-6 col-lg-4"><label class="form-label" for="asn-${name}">${label}</label><input class="form-control" type="${type}" id="asn-${name}" name="${name}" value="${escapeHtml(formValue(values, name))}" ${extra}></div>`;
  const profilWert = formValue(values, 'profil');
  const profilFeld = `<div class="col-md-6 col-lg-4"><label class="form-label" for="asn-profil">Etikettenprofil</label><select class="form-select" id="asn-profil" name="profil">${Object.values(
    LABEL_PROFILES,
  )
    .map(
      (profile) =>
        `<option value="${escapeHtml(profile.id)}"${profile.id === profilWert ? ' selected' : ''}>${escapeHtml(profile.bezeichnung)}</option>`,
    )
    .join('')}</select></div>`;
  const modusWert = formValue(values, 'modus');
  const modusFeld = `<div class="col-md-6 col-lg-4"><label class="form-label" for="asn-modus">Modus</label><select class="form-select" id="asn-modus" name="modus">${(
    [
      ['druck', 'Druck – nur QR-Code und ASN'],
      ['vorschau', 'Vorschau – mit Umrissen, Marken und Maßstab'],
      ['kalibrierung', 'Kalibrierung – ein Musteretikett'],
    ] as const
  )
    .map(
      ([value, label]) =>
        `<option value="${value}"${value === modusWert ? ' selected' : ''}>${label}</option>`,
    )
    .join('')}</select></div>`;
  const zweizeiligFeld = `<div class="col-md-6 col-lg-4"><div class="form-check"><input class="form-check-input" type="checkbox" id="asn-zweizeilig" name="zweizeilig" value="an"${formValue(values, 'zweizeilig') === 'an' ? ' checked' : ''}><label class="form-check-label" for="asn-zweizeilig">Zweizeiliger Text: „SCAN“ in kleiner Schrift über der Nummer</label></div></div>`;
  const status = hinweise.length
    ? `<div class="alert alert-warning" role="alert">${hinweise.map((entry) => `<p class="mb-1">${escapeHtml(entry)}</p>`).join('')}</div>`
    : '';
  const content = `<section class="card mb-4" aria-labelledby="asn-heading"><div class="card-body"><h1 class="h3" id="asn-heading">ASN-Etiketten</h1><p class="text-body-secondary">Druckfertige A4-Bögen mit fortlaufenden ASN-Codes für Avery L4731REV-25. Der PDF-Druck erfolgt serverseitig; beim Drucken immer <strong>100 %</strong> beziehungsweise <strong>tatsächliche Größe</strong> wählen. Es werden keine ASN in Paperless vergeben oder reserviert.</p>${status}<form method="post" action="/asn/pdf" id="asn-form" data-asn-form class="row g-3"><input type="hidden" name="csrf" value="${escapeHtml(token)}">${profilFeld}${field('praefix', 'Präfix (Standard ASN)', 'text', 'maxlength="10" pattern="[A-Za-z0-9]{1,10}"')}${modusFeld}${zweizeiligFeld}${field('startAsn', 'Start-ASN', 'number', 'min="1" max="999999" step="1"')}${field('anzahl', 'Anzahl Etiketten', 'number', 'min="1" max="10000" step="1"')}${field('startPosition', 'Startposition auf dem Bogen (0–188)', 'number', 'min="0" max="188" step="1"')}${field('versatzX', 'X-Versatz in mm (+ rechts)', 'number', 'min="-10" max="10" step="0.1"')}${field('versatzY', 'Y-Versatz in mm (+ unten)', 'number', 'min="-10" max="10" step="0.1"')}${field('qrGroesse', 'QR-Größe in mm (inkl. Ruhezone)', 'number', 'min="5" max="9" step="0.1"')}${field('ruhigzone', 'Ruhezone in Modulen (mindestens 4)', 'number', 'min="4" max="8" step="1"')}<div class="col-12"><button class="btn btn-primary" type="submit" data-asn-submit>PDF erzeugen</button></div></form><p class="visually-hidden" role="status" aria-live="polite" data-asn-status></p><p class="mt-3 mb-0 text-body-secondary" data-asn-hinweis>189 Etiketten je Bogen; 7 Spalten x 27 Zeilen. Kalibrierung auf Normalpapier drucken und den Versatz anhand der Referenzmarken ablesen.</p></div></section><section class="card" aria-labelledby="asn-kalibrierung-heading"><div class="card-body"><h2 class="h4" id="asn-kalibrierung-heading">Kalibrierungsbogen</h2><p class="text-body-secondary">Der Kalibrierungsbogen zeigt Etikettenumrisse, Referenzmarken und einen 100-mm-Maßstab. Versatzwerte werden getrennt von der Skalierung korrigiert und optional lokal im Browser gespeichert.</p><form method="post" action="/asn/kalibrierung" data-asn-kalibrierung><input type="hidden" name="csrf" value="${escapeHtml(token)}"><button class="btn btn-outline-secondary" type="submit">Kalibrierungs-PDF erzeugen</button></form></div></section>`;
  return renderLayout({
    title: 'ASN-Etiketten',
    active: 'asn',
    user,
    config,
    content,
    headScripts: '<script type="module" src="/asn.js"></script>',
  });
}

function sessionUser(
  request: FastifyRequest,
  reply: FastifyReply,
  database: Database.Database,
  config: AppConfig,
): string | null {
  const user = getUserSession(database, request, config.NODE_ENV === 'production');
  if (!user) {
    void reply.header('Cache-Control', 'no-store').code(403).send({ fehler: 'Nicht berechtigt' });
    return null;
  }
  return user.id;
}

function csrfAllowed(
  request: FastifyRequest,
  csrf: string | undefined,
  userId: string,
  config: AppConfig,
): boolean {
  return (
    isSameOrigin(request.headers, config.APP_URL) ||
    (csrf !== undefined &&
      verifyInteractionCsrfToken(csrf, CSRF_CONTEXT, userId, config.APP_SECRET))
  );
}

function pdfReply(reply: FastifyReply, bytes: Uint8Array, filename: string): FastifyReply {
  return reply
    .header('Cache-Control', 'no-store')
    .header('Content-Type', 'application/pdf')
    .header('Content-Disposition', `attachment; filename="${filename}"`)
    .send(Buffer.from(bytes));
}

export function registerAsnRoutes(
  app: FastifyInstance,
  database: Database.Database,
  config: AppConfig,
): void {
  app.get('/asn', async (request, reply) => {
    const user = getUserSession(database, request, config.NODE_ENV === 'production');
    if (!user) return reply.header('Cache-Control', 'no-store').redirect('/login', 302);
    return reply
      .header('Cache-Control', 'no-store')
      .type('text/html; charset=utf-8')
      .send(renderAsnPage(config, user, undefined));
  });

  app.get('/asn.js', async (_request, reply) =>
    reply
      .header('Cache-Control', 'no-store')
      .type('text/javascript; charset=utf-8')
      .send(await readFile(path.resolve('public/asn.js'))),
  );

  app.post('/asn/pdf', async (request, reply) => {
    const userId = sessionUser(request, reply, database, config);
    if (!userId) return;
    const body = request.body as Record<string, unknown> | undefined;
    const csrf = typeof body?.['csrf'] === 'string' ? body['csrf'] : undefined;
    if (!csrfAllowed(request, csrf, userId, config))
      return reply.code(403).send({ fehler: 'Ungültige Herkunft der Anfrage.' });
    const validated = validateAsnInput(body ?? {});
    if (!validated.ok)
      return reply.code(400).send({ fehler: 'Ungültige Eingaben.', details: validated.fehler });
    const bytes = await generateAsnPdf(validated.settings, validated.positionen);
    return pdfReply(reply, bytes, 'asn-etiketten.pdf');
  });

  app.post('/asn/kalibrierung', async (request, reply) => {
    const userId = sessionUser(request, reply, database, config);
    if (!userId) return;
    const body = request.body as Record<string, unknown> | undefined;
    const csrf = typeof body?.['csrf'] === 'string' ? body['csrf'] : undefined;
    if (!csrfAllowed(request, csrf, userId, config))
      return reply.code(403).send({ fehler: 'Ungültige Herkunft der Anfrage.' });
    const validated = validateAsnInput({
      ...ASN_DEFAULTS,
      ...(body ?? {}),
      modus: 'kalibrierung',
      anzahl: '1',
    });
    if (!validated.ok)
      return reply.code(400).send({ fehler: 'Ungültige Eingaben.', details: validated.fehler });
    const bytes = await generateAsnPdf(validated.settings, validated.positionen);
    return pdfReply(reply, bytes, 'asn-kalibrierung.pdf');
  });
}
