import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type Database from 'better-sqlite3';
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from '@simplewebauthn/server';
import type {
  AuthenticationResponseJSON,
  AuthenticatorTransportFuture,
  RegistrationResponseJSON,
  WebAuthnCredential,
} from '@simplewebauthn/server';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { AppConfig } from '../config/env.js';
import type Provider from 'oidc-provider';
import {
  LERNZENTRUM_SCOPE,
  MCP_RESOURCE_SCOPES,
  ensureOAuthGrantResourceSchema,
  mcpResources,
  pruefeMcpAutorisierung,
  scopesFuerRessource,
} from './oauth-provider.js';
import { createInteractionCsrfToken, isSameOrigin, verifyInteractionCsrfToken } from './origin.js';
import { renderAuthLayout, renderLayout } from '../ui/layout.js';
import { revokeOAuthGrantArtifacts } from './oidc-adapter.js';

const registrationInput = z.object({
  token: z.string().min(1).max(200),
  displayName: z.string().trim().min(1).max(100),
});
const verificationInput = z.object({
  challengeId: z.string().regex(/^[A-Za-z0-9_-]{32,100}$/),
  token: z.string().min(1).max(200),
  displayName: z.string().trim().min(1).max(100),
  response: z.record(z.string(), z.unknown()),
});
const loginInput = z.object({
  challengeId: z.string().regex(/^[A-Za-z0-9_-]{32,100}$/),
  response: z.record(z.string(), z.unknown()),
});
const credentialVerificationInput = z.object({
  challengeId: z.string().regex(/^[A-Za-z0-9_-]{32,100}$/),
  response: z.record(z.string(), z.unknown()),
});
const credentialRevocationInput = z.object({ credentialId: z.string().min(1).max(1024) });
const authorizationRevocationInput = z.object({ grantId: z.string().min(1).max(200) });
const now = (): string => new Date().toISOString();
const hash = (value: string): string => createHash('sha256').update(value).digest('hex');

export interface UserSession {
  readonly id: string;
  readonly displayName: string;
  readonly isAdmin: boolean;
}

function invitationSignature(nonce: string, secret: string): string {
  return createHmac('sha256', secret).update(`aktenplan-invitation:v1:${nonce}`).digest('hex');
}

function validInvitation(
  database: Database.Database,
  token: string,
  secret: string,
): { tokenHash: string; isAdmin: boolean } | null {
  const parts = token.split('.');
  const nonce = parts[0];
  const signature = parts[1];
  if (
    !nonce ||
    !signature ||
    parts.length !== 2 ||
    !/^[a-f0-9]{64}$/.test(nonce) ||
    !/^[a-f0-9]{64}$/.test(signature)
  )
    return null;
  const expected = Buffer.from(invitationSignature(nonce, secret));
  const actual = Buffer.from(signature);
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return null;
  const tokenHash = hash(nonce);
  const invitation = database
    .prepare('SELECT expires_at, used_at, is_admin FROM invitations WHERE token_hash = ?')
    .get(tokenHash) as { expires_at: string; used_at: string | null; is_admin: number } | undefined;
  if (!invitation || invitation.used_at || invitation.expires_at <= now()) return null;
  return { tokenHash, isAdmin: invitation.is_admin === 1 };
}

export function createInvitation(
  database: Database.Database,
  secret: string,
  isAdmin = false,
): string {
  const nonce = randomBytes(32).toString('hex');
  const token = `${nonce}.${invitationSignature(nonce, secret)}`;
  const tokenHash = hash(nonce);
  const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
  database
    .prepare(
      'INSERT INTO invitations(token_hash, expires_at, is_admin, created_at) VALUES (?, ?, ?, ?)',
    )
    .run(tokenHash, expiresAt, isAdmin ? 1 : 0, now());
  return token;
}

function createSession(database: Database.Database, userId: string): string {
  const token = randomBytes(32).toString('base64url');
  database
    .prepare('INSERT INTO sessions(id_hash, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)')
    .run(hash(token), userId, new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString(), now());
  return token;
}

export function getUserSession(
  database: Database.Database,
  request: FastifyRequest,
  production: boolean,
): UserSession | null {
  const cookieName = production ? '__Host-aktenplan' : 'aktenplan_session';
  const token = request.cookies[cookieName];
  if (!token || !/^[A-Za-z0-9_-]{40,60}$/.test(token)) return null;
  const row = database
    .prepare(
      `SELECT users.id, users.display_name, users.is_admin FROM sessions
    JOIN users ON users.id = sessions.user_id
    WHERE sessions.id_hash = ? AND sessions.expires_at > ? AND users.revoked_at IS NULL`,
    )
    .get(hash(token), now()) as { id: string; display_name: string; is_admin: number } | undefined;
  return row ? { id: row.id, displayName: row.display_name, isAdmin: row.is_admin === 1 } : null;
}

function setSessionCookie(
  reply: { setCookie: (name: string, value: string, options: Record<string, unknown>) => unknown },
  token: string,
  production: boolean,
): void {
  reply.setCookie(production ? '__Host-aktenplan' : 'aktenplan_session', token, {
    path: '/',
    httpOnly: true,
    secure: production,
    sameSite: 'strict',
    maxAge: 60 * 60 * 24 * 30,
  });
}

function escapeHtml(value: string): string {
  return value.replace(
    /[&<>"']/g,
    (character) =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character] ??
      character,
  );
}

export function registerAuthRoutes(
  app: FastifyInstance,
  database: Database.Database,
  config: AppConfig,
): void {
  const production = config.NODE_ENV === 'production';
  app.get('/login', async (_request, reply) =>
    reply
      .header('Cache-Control', 'no-store')
      .type('text/html; charset=utf-8')
      .send(
        renderAuthLayout(
          'Anmelden',
          '<h1>Anmeldung</h1><p>Bitte melden Sie sich mit einem Passkey an.</p><button class="btn btn-primary" type="button" data-passkey-login>Anmeldung mit Passkey</button><p class="mt-3" role="status" aria-live="polite" data-auth-status></p>',
        ),
      ),
  );

  app.get('/konto', async (request, reply) => {
    const user = getUserSession(database, request, production);
    if (!user) return reply.header('Cache-Control', 'no-store').redirect('/login');
    const credentials = database
      .prepare(
        'SELECT id, created_at, device_type, backed_up FROM credentials WHERE user_id = ? AND revoked_at IS NULL ORDER BY created_at',
      )
      .all(user.id) as Array<{
      id: string;
      created_at: string;
      device_type: string;
      backed_up: number;
    }>;
    const authorizations = database
      .prepare(
        'SELECT id, client_id, scopes, resource, created_at FROM oauth_grants WHERE user_id = ? AND revoked_at IS NULL ORDER BY created_at DESC',
      )
      .all(user.id) as Array<{
      id: string;
      client_id: string;
      scopes: string;
      resource: string;
      created_at: string;
    }>;
    const list = credentials
      .map(
        (credential) =>
          `<li class="list-group-item" data-credential-id="${escapeHtml(credential.id)}"><span class="font-monospace">${escapeHtml(credential.id.slice(0, 12))}…</span><span class="ms-2 text-body-secondary">${escapeHtml(new Date(credential.created_at).toLocaleDateString('de-DE'))}; ${escapeHtml(credential.device_type)}${credential.backed_up ? '; synchronisiert' : ''}</span>${credentials.length > 1 ? `<button class="btn btn-sm btn-outline-danger float-end" type="button" data-revoke-credential="${escapeHtml(credential.id)}">Widerrufen</button>` : ''}</li>`,
      )
      .join('');
    const authorizationList = authorizations.length
      ? `<ul class="list-group">${authorizations
          .map(
            (authorization) =>
              `<li class="list-group-item"><strong>${escapeHtml(authorization.client_id)}</strong><p class="mb-1">Berechtigung: ${escapeHtml(authorization.scopes)} · ${escapeHtml(authorization.resource)}</p><p class="small text-body-secondary">Erteilt am ${escapeHtml(new Date(authorization.created_at).toLocaleDateString('de-DE'))}</p><button class="btn btn-sm btn-outline-danger" type="button" data-revoke-authorization="${escapeHtml(authorization.id)}">Freigabe widerrufen</button></li>`,
          )
          .join('')}</ul>`
      : '<p>Es bestehen keine aktiven MCP-Freigaben.</p>';
    const page = renderLayout({
      title: 'Konto',
      active: 'konto',
      user,
      config,
      content: `<h1>Konto von ${escapeHtml(user.displayName)}</h1><h2 class="h4 mt-4">Passkeys</h2><p>Sie können mehrere Passkeys für dieses Konto einrichten. Mindestens ein aktiver Passkey bleibt erhalten.</p><ul class="list-group mb-3">${list}</ul><button class="btn btn-primary" type="button" data-add-passkey>Weiteren Passkey einrichten</button><section class="mt-5" aria-labelledby="authorizations-heading"><h2 id="authorizations-heading" class="h4">MCP-Freigaben</h2><p>Widerrufene Freigaben sperren den Zugriff sofort.</p>${authorizationList}</section><p class="mt-3" role="status" aria-live="polite" data-auth-status></p>`,
    });
    return reply.header('Cache-Control', 'no-store').type('text/html; charset=utf-8').send(page);
  });

  app.post('/api/auth/credentials/options', async (request, reply) => {
    if (!isSameOrigin(request.headers, config.APP_URL))
      return reply.code(403).send({ fehler: 'Ungültige Herkunft' });
    const user = getUserSession(database, request, production);
    if (!user) return reply.code(401).send({ fehler: 'Anmeldung erforderlich' });
    const existing = database
      .prepare('SELECT id, transports FROM credentials WHERE user_id = ? AND revoked_at IS NULL')
      .all(user.id) as Array<{ id: string; transports: string }>;
    const options = await generateRegistrationOptions({
      rpName: config.WEBAUTHN_RP_NAME,
      rpID: config.WEBAUTHN_RP_ID,
      userName: user.displayName,
      userDisplayName: user.displayName,
      userID: Buffer.from(user.id),
      attestationType: 'none',
      authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
      excludeCredentials: existing.map((credential) => ({
        id: credential.id,
        transports: JSON.parse(credential.transports) as AuthenticatorTransportFuture[],
      })),
    });
    const challengeId = randomBytes(32).toString('base64url');
    database
      .prepare(
        'INSERT INTO webauthn_challenges(id_hash, purpose, challenge, user_id, display_name, expires_at) VALUES (?, ?, ?, ?, ?, ?)',
      )
      .run(
        hash(challengeId),
        'additional-registration',
        options.challenge,
        user.id,
        user.displayName,
        new Date(Date.now() + 5 * 60 * 1000).toISOString(),
      );
    return reply.header('Cache-Control', 'no-store').send({ challengeId, options });
  });

  app.post<{ Body: unknown }>('/api/auth/credentials/verify', async (request, reply) => {
    if (!isSameOrigin(request.headers, config.APP_URL))
      return reply.code(403).send({ fehler: 'Ungültige Herkunft' });
    const user = getUserSession(database, request, production);
    const input = credentialVerificationInput.safeParse(request.body);
    if (!user) return reply.code(401).send({ fehler: 'Anmeldung erforderlich' });
    if (!input.success) return reply.code(400).send({ fehler: 'Ungültige Passkey-Daten' });
    const challenge = database
      .prepare(
        "SELECT challenge FROM webauthn_challenges WHERE id_hash = ? AND purpose = 'additional-registration' AND user_id = ? AND expires_at > ?",
      )
      .get(hash(input.data.challengeId), user.id, now()) as { challenge: string } | undefined;
    if (!challenge) return reply.code(410).send({ fehler: 'Registrierung abgelaufen' });
    try {
      const verified = await verifyRegistrationResponse({
        response: input.data.response as unknown as RegistrationResponseJSON,
        expectedChallenge: challenge.challenge,
        expectedOrigin: config.WEBAUTHN_ORIGIN,
        expectedRPID: config.WEBAUTHN_RP_ID,
        requireUserVerification: true,
      });
      if (!verified.verified) return reply.code(400).send({ fehler: 'Passkey nicht bestätigt' });
      const info = verified.registrationInfo;
      const save = database.transaction(() => {
        const valid = database
          .prepare(
            "SELECT 1 FROM webauthn_challenges WHERE id_hash = ? AND purpose = 'additional-registration' AND user_id = ? AND expires_at > ?",
          )
          .get(hash(input.data.challengeId), user.id, now());
        if (!valid) throw new Error('Challenge bereits verwendet');
        database
          .prepare(
            'INSERT INTO credentials(id, user_id, public_key, counter, transports, device_type, backed_up, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
          )
          .run(
            info.credential.id,
            user.id,
            Buffer.from(info.credential.publicKey),
            info.credential.counter,
            JSON.stringify(info.credential.transports ?? []),
            info.credentialDeviceType,
            info.credentialBackedUp ? 1 : 0,
            now(),
          );
        database
          .prepare('DELETE FROM webauthn_challenges WHERE id_hash = ?')
          .run(hash(input.data.challengeId));
      });
      save();
      return reply.header('Cache-Control', 'no-store').send({ status: 'Passkey hinzugefügt' });
    } catch {
      return reply.code(400).send({ fehler: 'Passkey konnte nicht hinzugefügt werden' });
    }
  });

  app.post<{ Body: unknown }>('/api/auth/credentials/revoke', async (request, reply) => {
    if (!isSameOrigin(request.headers, config.APP_URL))
      return reply.code(403).send({ fehler: 'Ungültige Herkunft' });
    const user = getUserSession(database, request, production);
    const input = credentialRevocationInput.safeParse(request.body);
    if (!user) return reply.code(401).send({ fehler: 'Anmeldung erforderlich' });
    if (!input.success) return reply.code(400).send({ fehler: 'Ungültige Passkey-Daten' });
    const revoke = database.transaction(() => {
      const active = database
        .prepare(
          'SELECT count(*) AS count FROM credentials WHERE user_id = ? AND revoked_at IS NULL',
        )
        .get(user.id) as { count: number };
      if (active.count <= 1) return false;
      return (
        database
          .prepare(
            'UPDATE credentials SET revoked_at = ? WHERE id = ? AND user_id = ? AND revoked_at IS NULL',
          )
          .run(now(), input.data.credentialId, user.id).changes === 1
      );
    })();
    if (!revoke)
      return reply.code(409).send({ fehler: 'Mindestens ein aktiver Passkey muss verbleiben' });
    return reply.header('Cache-Control', 'no-store').send({ status: 'Passkey widerrufen' });
  });

  app.post<{ Body: unknown }>('/api/auth/authorizations/revoke', async (request, reply) => {
    if (!isSameOrigin(request.headers, config.APP_URL))
      return reply.code(403).send({ fehler: 'Ungültige Herkunft' });
    const user = getUserSession(database, request, production);
    const input = authorizationRevocationInput.safeParse(request.body);
    if (!user) return reply.code(401).send({ fehler: 'Anmeldung erforderlich' });
    if (!input.success) return reply.code(400).send({ fehler: 'Ungültige Freigabe' });
    const result = database.transaction(() => {
      const updated = database
        .prepare(
          'UPDATE oauth_grants SET revoked_at = ? WHERE id = ? AND user_id = ? AND revoked_at IS NULL',
        )
        .run(now(), input.data.grantId, user.id);
      if (updated.changes === 1) revokeOAuthGrantArtifacts(database, input.data.grantId);
      return updated.changes;
    })();
    if (result !== 1) return reply.code(404).send({ fehler: 'Freigabe nicht gefunden' });
    return reply.header('Cache-Control', 'no-store').send({ status: 'Freigabe widerrufen' });
  });

  app.get<{ Querystring: { token?: string } }>(
    '/einladung',
    { logLevel: 'silent' },
    async (request, reply) => {
      const token = request.query.token ?? '';
      if (!validInvitation(database, token, config.APP_SECRET))
        return reply
          .code(410)
          .header('Cache-Control', 'no-store')
          .type('text/html; charset=utf-8')
          .send(
            renderAuthLayout(
              'Einladung ungültig',
              '<h1>Einladung ungültig oder abgelaufen</h1><p>Die Einladung kann nicht mehr verwendet werden.</p>',
            ),
          );
      const safeToken = escapeHtml(token);
      return reply
        .header('Cache-Control', 'no-store')
        .type('text/html; charset=utf-8')
        .send(
          renderAuthLayout(
            'Registrierung',
            `<h1>Konto einrichten</h1><p>Die Einladung ist einmalig verwendbar.</p><form data-passkey-registration><input type="hidden" name="token" value="${safeToken}"><label class="form-label" for="displayName">Anzeigename</label><input class="form-control" id="displayName" name="displayName" required maxlength="100" autocomplete="name"><button class="btn btn-primary mt-3" type="submit">Passkey einrichten</button></form><p class="mt-3" role="status" aria-live="polite" data-auth-status></p>`,
          ),
        );
    },
  );

  app.post<{ Body: unknown }>('/api/auth/register/options', async (request, reply) => {
    if (!isSameOrigin(request.headers, config.APP_URL))
      return reply.code(403).send({ fehler: 'Ungültige Herkunft' });
    const input = registrationInput.safeParse(request.body);
    if (!input.success) return reply.code(400).send({ fehler: 'Ungültige Registrierungsdaten' });
    const invitation = validInvitation(database, input.data.token, config.APP_SECRET);
    if (!invitation) return reply.code(410).send({ fehler: 'Einladung ungültig oder abgelaufen' });
    const options = await generateRegistrationOptions({
      rpName: config.WEBAUTHN_RP_NAME,
      rpID: config.WEBAUTHN_RP_ID,
      userName: input.data.displayName,
      userDisplayName: input.data.displayName,
      userID: randomBytes(32),
      attestationType: 'none',
      authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
    });
    const challengeId = randomBytes(32).toString('base64url');
    database
      .prepare(
        'INSERT INTO webauthn_challenges(id_hash, purpose, challenge, invitation_hash, display_name, expires_at) VALUES (?, ?, ?, ?, ?, ?)',
      )
      .run(
        hash(challengeId),
        'registration',
        options.challenge,
        invitation.tokenHash,
        input.data.displayName,
        new Date(Date.now() + 5 * 60 * 1000).toISOString(),
      );
    return reply.header('Cache-Control', 'no-store').send({ challengeId, options });
  });

  app.post<{ Body: unknown }>('/api/auth/register/verify', async (request, reply) => {
    if (!isSameOrigin(request.headers, config.APP_URL))
      return reply.code(403).send({ fehler: 'Ungültige Herkunft' });
    const input = verificationInput.safeParse(request.body);
    if (!input.success) return reply.code(400).send({ fehler: 'Ungültige Registrierungsdaten' });
    const challenge = database
      .prepare(
        "SELECT * FROM webauthn_challenges WHERE id_hash = ? AND purpose = 'registration' AND expires_at > ?",
      )
      .get(hash(input.data.challengeId), now()) as
      { challenge: string; invitation_hash: string; display_name: string } | undefined;
    const invitation = validInvitation(database, input.data.token, config.APP_SECRET);
    if (
      !challenge ||
      !invitation ||
      challenge.invitation_hash !== invitation.tokenHash ||
      challenge.display_name !== input.data.displayName
    )
      return reply.code(410).send({ fehler: 'Registrierung ist abgelaufen oder ungültig' });
    try {
      const verified = await verifyRegistrationResponse({
        response: input.data.response as unknown as RegistrationResponseJSON,
        expectedChallenge: challenge.challenge,
        expectedOrigin: config.WEBAUTHN_ORIGIN,
        expectedRPID: config.WEBAUTHN_RP_ID,
        requireUserVerification: true,
      });
      if (!verified.verified)
        return reply.code(400).send({ fehler: 'Passkey konnte nicht bestätigt werden' });
      const info = verified.registrationInfo;
      const createAccount = database.transaction(() => {
        const currentInvitation = database
          .prepare('SELECT used_at, expires_at, is_admin FROM invitations WHERE token_hash = ?')
          .get(invitation.tokenHash) as
          { used_at: string | null; expires_at: string; is_admin: number } | undefined;
        const currentChallenge = database
          .prepare(
            "SELECT id_hash FROM webauthn_challenges WHERE id_hash = ? AND purpose = 'registration' AND expires_at > ?",
          )
          .get(hash(input.data.challengeId), now());
        if (
          !currentInvitation ||
          currentInvitation.used_at ||
          currentInvitation.expires_at <= now() ||
          !currentChallenge
        )
          throw new Error('Einladung oder Challenge wurde bereits verwendet.');
        const userId = randomBytes(24).toString('base64url');
        const firstUserIsAdmin =
          database.prepare('SELECT 1 FROM users LIMIT 1').get() === undefined;
        const isAdmin = currentInvitation.is_admin === 1 || firstUserIsAdmin;
        database
          .prepare('INSERT INTO users(id, display_name, is_admin, created_at) VALUES (?, ?, ?, ?)')
          .run(userId, input.data.displayName, isAdmin ? 1 : 0, now());
        database
          .prepare(
            'INSERT INTO credentials(id, user_id, public_key, counter, transports, device_type, backed_up, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
          )
          .run(
            info.credential.id,
            userId,
            Buffer.from(info.credential.publicKey),
            info.credential.counter,
            JSON.stringify(info.credential.transports ?? []),
            info.credentialDeviceType,
            info.credentialBackedUp ? 1 : 0,
            now(),
          );
        database
          .prepare('UPDATE invitations SET used_at = ? WHERE token_hash = ?')
          .run(now(), invitation.tokenHash);
        database
          .prepare('DELETE FROM webauthn_challenges WHERE id_hash = ?')
          .run(hash(input.data.challengeId));
        return { userId, token: createSession(database, userId) };
      });
      const session = createAccount();
      setSessionCookie(reply, session.token, production);
      return reply
        .header('Cache-Control', 'no-store')
        .send({ status: 'registriert', weiterleitung: '/' });
    } catch {
      return reply.code(400).send({ fehler: 'Passkey konnte nicht registriert werden' });
    }
  });

  app.post<{ Body: unknown }>('/api/auth/login/options', async (request, reply) => {
    if (!isSameOrigin(request.headers, config.APP_URL))
      return reply.code(403).send({ fehler: 'Ungültige Herkunft' });
    const options = await generateAuthenticationOptions({
      rpID: config.WEBAUTHN_RP_ID,
      userVerification: 'required',
    });
    const challengeId = randomBytes(32).toString('base64url');
    database
      .prepare(
        'INSERT INTO webauthn_challenges(id_hash, purpose, challenge, expires_at) VALUES (?, ?, ?, ?)',
      )
      .run(
        hash(challengeId),
        'authentication',
        options.challenge,
        new Date(Date.now() + 5 * 60 * 1000).toISOString(),
      );
    return reply.header('Cache-Control', 'no-store').send({ challengeId, options });
  });

  app.post<{ Body: unknown }>('/api/auth/login/verify', async (request, reply) => {
    if (!isSameOrigin(request.headers, config.APP_URL))
      return reply.code(403).send({ fehler: 'Ungültige Herkunft' });
    const input = loginInput.safeParse(request.body);
    if (!input.success || typeof input.data.response['id'] !== 'string')
      return reply.code(400).send({ fehler: 'Ungültige Anmeldedaten' });
    const challenge = database
      .prepare(
        "SELECT challenge FROM webauthn_challenges WHERE id_hash = ? AND purpose = 'authentication' AND expires_at > ?",
      )
      .get(hash(input.data.challengeId), now()) as { challenge: string } | undefined;
    const credentialId = input.data.response['id'];
    const saved = database
      .prepare(
        `SELECT credentials.id, credentials.user_id, credentials.public_key, credentials.counter, credentials.transports
      FROM credentials JOIN users ON users.id = credentials.user_id
      WHERE credentials.id = ? AND credentials.revoked_at IS NULL AND users.revoked_at IS NULL`,
      )
      .get(credentialId) as
      | { id: string; user_id: string; public_key: Buffer; counter: number; transports: string }
      | undefined;
    if (!challenge || !saved) return reply.code(401).send({ fehler: 'Anmeldung fehlgeschlagen' });
    try {
      const credential: WebAuthnCredential = {
        id: saved.id,
        publicKey: new Uint8Array(saved.public_key),
        counter: saved.counter,
        transports: JSON.parse(saved.transports) as AuthenticatorTransportFuture[],
      };
      const verified = await verifyAuthenticationResponse({
        response: input.data.response as unknown as AuthenticationResponseJSON,
        expectedChallenge: challenge.challenge,
        expectedOrigin: config.WEBAUTHN_ORIGIN,
        expectedRPID: config.WEBAUTHN_RP_ID,
        credential,
        requireUserVerification: true,
      });
      if (!verified.verified || !verified.authenticationInfo.userVerified)
        return reply.code(401).send({ fehler: 'Anmeldung fehlgeschlagen' });
      const createLogin = database.transaction(() => {
        const stillValid = database
          .prepare(
            "SELECT 1 FROM webauthn_challenges WHERE id_hash = ? AND purpose = 'authentication' AND expires_at > ?",
          )
          .get(hash(input.data.challengeId), now());
        if (!stillValid) throw new Error('Challenge bereits verwendet.');
        database
          .prepare('UPDATE credentials SET counter = ? WHERE id = ?')
          .run(verified.authenticationInfo.newCounter, saved.id);
        database
          .prepare('DELETE FROM webauthn_challenges WHERE id_hash = ?')
          .run(hash(input.data.challengeId));
        return createSession(database, saved.user_id);
      });
      setSessionCookie(reply, createLogin(), production);
      return reply
        .header('Cache-Control', 'no-store')
        .send({ status: 'angemeldet', weiterleitung: '/' });
    } catch {
      return reply.code(401).send({ fehler: 'Anmeldung fehlgeschlagen' });
    }
  });

  app.post('/api/auth/logout', async (request, reply) => {
    if (!isSameOrigin(request.headers, config.APP_URL))
      return reply.code(403).send({ fehler: 'Ungültige Herkunft' });
    const cookieName = production ? '__Host-aktenplan' : 'aktenplan_session';
    const token = request.cookies[cookieName];
    if (token) database.prepare('DELETE FROM sessions WHERE id_hash = ?').run(hash(token));
    reply.clearCookie(cookieName, { path: '/' });
    return reply.header('Cache-Control', 'no-store').send({ status: 'abgemeldet' });
  });
}

/** Liest die angefragten Fach-Scopes aus einem OIDC-Interactionsdetails-Objekt. */
function angefragteFachScopes(details: {
  readonly params: Record<string, unknown>;
  readonly prompt: { readonly details: Record<string, unknown> };
}): string[] {
  const raw = details.params['scope'];
  const ausParametern = typeof raw === 'string' ? raw.split(/\s+/u) : [];
  const fehlend = details.prompt.details['missingResourceScopes'];
  const ausFehlenden =
    typeof fehlend === 'object' && fehlend !== null && !Array.isArray(fehlend)
      ? Object.values(fehlend).flatMap((wert) =>
          Array.isArray(wert)
            ? wert.filter((scope): scope is string => typeof scope === 'string')
            : [],
        )
      : [];
  return [...new Set([...ausParametern, ...ausFehlenden])].filter((scope) =>
    (MCP_RESOURCE_SCOPES as readonly string[]).includes(scope),
  );
}

/** Beschreibt die konkrete Freigabe, damit der Scope ausdrücklich bestätigt wird. */
function consentBeschreibung(scopes: readonly string[]): string {
  const wirkungen = [
    scopes.includes('aktenplan.read')
      ? 'lesend auf Aktenzeichen, Bezeichnungen und das Stichwortverzeichnis zugreifen'
      : null,
    scopes.includes('aktenplan.verwalten')
      ? 'Ablage-Aufträge anlegen, pausieren, fortsetzen und abbrechen'
      : null,
    scopes.includes(LERNZENTRUM_SCOPE)
      ? 'Lernvorschläge prüfen, Zielkonflikte auflösen und freigabefähige Stichwörter veröffentlichen'
      : null,
  ].filter((wirkung): wirkung is string => wirkung !== null);
  return wirkungen.length
    ? `möchte ${wirkungen.join(' sowie ')}.`
    : 'fordert keine Fachberechtigung an.';
}

/** Führt den OAuth-Consent nur nach einer bestehenden Passkey-Sitzung aus. */
export function registerOAuthInteractionRoutes(
  app: FastifyInstance,
  database: Database.Database,
  config: AppConfig,
  provider: Provider,
): void {
  const issuer = config.APP_URL.replace(/\/$/u, '');
  ensureOAuthGrantResourceSchema(database, issuer);
  const interactionUrl = '/passkey-interaction/:uid';
  app.get<{ Params: { uid: string } }>(interactionUrl, async (request, reply) => {
    const user = getUserSession(database, request, config.NODE_ENV === 'production');
    if (!user) {
      const returnTo = `/passkey-interaction/${encodeURIComponent(request.params.uid)}`;
      return reply.redirect(`/login?returnTo=${encodeURIComponent(returnTo)}`);
    }
    const details = await provider.interactionDetails(request.raw, reply.raw);
    if (details.uid !== request.params.uid)
      return reply.code(400).send('Ungültiger Autorisierungsvorgang.');
    const prompt = details.prompt.name;
    if (prompt === 'login') {
      reply.hijack();
      await provider.interactionFinished(
        request.raw,
        reply.raw,
        {
          login: {
            accountId: user.id,
            remember: true,
            ts: Math.floor(Date.now() / 1000),
            amr: ['passkey'],
            acr: 'urn:aktenplan:passkey',
          },
        },
        { mergeWithLastSubmission: false },
      );
      return;
    }
    const rawClientId: unknown = details.params['client_id'];
    const clientId = typeof rawClientId === 'string' ? rawClientId : '';
    const clientName = clientId || 'Unbekannter Client';
    const csrfToken = createInteractionCsrfToken(request.params.uid, user.id, config.APP_SECRET);
    const scopes = angefragteFachScopes(details);
    const scopeListe = scopes.length
      ? `<p>Freigegebene Berechtigungen: ${scopes.map((scope) => `<code>${escapeHtml(scope)}</code>`).join(' ')}</p>`
      : '';
    const content = renderAuthLayout(
      'Freigabe',
      `<h1>Zugriff freigeben</h1><p>Die Anwendung <strong>${escapeHtml(clientName)}</strong> ${consentBeschreibung(scopes)}</p>${scopeListe}<form method="post" class="d-flex flex-wrap gap-2"><input type="hidden" name="csrf" value="${csrfToken}"><button class="btn btn-primary" name="entscheidung" value="zustimmen" type="submit">Freigeben</button><button class="btn btn-outline-secondary" name="entscheidung" value="ablehnen" type="submit">Ablehnen</button></form>`,
    );
    return reply.header('Cache-Control', 'no-store').type('text/html; charset=utf-8').send(content);
  });
  app.post<{ Params: { uid: string }; Body: { entscheidung?: string; csrf?: string } }>(
    interactionUrl,
    async (request, reply) => {
      const user = getUserSession(database, request, config.NODE_ENV === 'production');
      if (!user) return reply.code(401).redirect('/login');
      const csrfValid = verifyInteractionCsrfToken(
        request.body?.csrf ?? '',
        request.params.uid,
        user.id,
        config.APP_SECRET,
      );
      if (!isSameOrigin(request.headers, config.APP_URL) && !csrfValid)
        return reply.code(403).send('Ungültige Herkunft.');
      const details = await provider.interactionDetails(request.raw, reply.raw);
      if (
        details.uid !== request.params.uid ||
        !['zustimmen', 'ablehnen'].includes(request.body?.entscheidung ?? '')
      )
        return reply.code(400).send('Ungültige Autorisierungsentscheidung.');
      if (request.body.entscheidung === 'ablehnen') {
        reply.hijack();
        await provider.interactionFinished(
          request.raw,
          reply.raw,
          { error: 'access_denied', error_description: 'Zugriff wurde abgelehnt.' },
          { mergeWithLastSubmission: false },
        );
        return;
      }
      const rawClientId: unknown = details.params['client_id'];
      const clientId = typeof rawClientId === 'string' ? rawClientId : '';
      const rawResource: unknown = details.params['resource'];
      const requestedResources =
        rawResource === undefined
          ? []
          : typeof rawResource === 'string'
            ? [rawResource]
            : Array.isArray(rawResource) && rawResource.every((value) => typeof value === 'string')
              ? rawResource
              : [''];
      const scopeParameter = details.params['scope'];
      if (
        pruefeMcpAutorisierung(
          issuer,
          requestedResources,
          typeof scopeParameter === 'string' ? scopeParameter : null,
        )
      )
        return reply.code(400).send('Ressource oder Scope passt nicht zu dieser OAuth-Freigabe.');
      const resource =
        typeof rawResource === 'string'
          ? rawResource
          : Array.isArray(rawResource) && typeof rawResource[0] === 'string'
            ? rawResource[0]
            : undefined;
      const selectedResource = resource ?? mcpResources(issuer)[0];
      if (typeof selectedResource !== 'string' || !mcpResources(issuer).includes(selectedResource))
        return reply.code(400).send('Ungültige MCP-Ressource.');
      const promptDetails = details.prompt.details;
      const missingOidcScopes = Array.isArray(promptDetails['missingOIDCScope'])
        ? promptDetails['missingOIDCScope'].filter(
            (scope): scope is string => typeof scope === 'string',
          )
        : [];
      const missingOidcClaims = Array.isArray(promptDetails['missingOIDCClaims'])
        ? promptDetails['missingOIDCClaims'].filter(
            (claim): claim is string => typeof claim === 'string',
          )
        : [];
      const missingResources = promptDetails['missingResourceScopes'];
      if (
        typeof missingResources !== 'object' ||
        missingResources === null ||
        Array.isArray(missingResources)
      )
        return reply.code(400).send('Ungültiger Umfang der OAuth-Freigabe.');
      const erlaubteScopes = scopesFuerRessource(issuer, selectedResource);
      const grant = details.grantId
        ? await provider.Grant.find(details.grantId)
        : new provider.Grant({ accountId: user.id, clientId });
      if (!grant) return reply.code(400).send('OAuth-Freigabe konnte nicht geladen werden.');
      if (missingOidcScopes.length > 0) grant.addOIDCScope(missingOidcScopes.join(' '));
      if (missingOidcClaims.length > 0) grant.addOIDCClaims(missingOidcClaims);
      const grantedScopes = new Set<string>();
      for (const [requestedResource, rawScopes] of Object.entries(missingResources)) {
        if (
          requestedResource !== selectedResource ||
          !Array.isArray(rawScopes) ||
          rawScopes.some(
            (scope: unknown) => typeof scope !== 'string' || !erlaubteScopes.includes(scope),
          )
        )
          return reply.code(400).send('Ungültiger Umfang der OAuth-Freigabe.');
        const scopes = rawScopes as string[];
        grant.addResourceScope(requestedResource, scopes.join(' '));
        for (const scope of scopes) grantedScopes.add(scope);
      }
      const grantId = await grant.save();
      const vorhanden = database
        .prepare('SELECT scopes, resource FROM oauth_grants WHERE id=? AND user_id=?')
        .get(grantId, user.id) as { scopes: string; resource: string } | undefined;
      const persist = (values: readonly string[], neu: Iterable<string>): string =>
        [...new Set([...values.filter(Boolean), ...neu])].join(' ');
      const persistedScopes = persist(vorhanden?.scopes.split(/\s+/u) ?? [], grantedScopes);
      // Ein Client kann dieselbe Freigabe für mehrere Ressourcen erteilen;
      // bisherige Ressourcen bleiben erhalten, damit alte Tokens gültig bleiben.
      const persistedResources = persist(vorhanden?.resource.split(/\s+/u) ?? [], [
        selectedResource,
      ]);
      const resourceGrant = database
        .prepare('SELECT scopes FROM oauth_grant_resources WHERE grant_id=? AND resource=?')
        .get(grantId, selectedResource) as { scopes: string } | undefined;
      const persistedResourceScopes = persist(
        resourceGrant?.scopes.split(/\s+/u) ?? [],
        grantedScopes,
      );
      database.transaction(() => {
        database
          .prepare(
            `INSERT INTO oauth_grants(id, user_id, client_id, scopes, resource, created_at, revoked_at)
            VALUES (?, ?, ?, ?, ?, ?, NULL)
            ON CONFLICT(id) DO UPDATE SET user_id=excluded.user_id, client_id=excluded.client_id,
              scopes=excluded.scopes, resource=excluded.resource, revoked_at=NULL`,
          )
          .run(grantId, user.id, clientId, persistedScopes, persistedResources, now());
        database
          .prepare(
            'INSERT OR REPLACE INTO oauth_grant_resources(grant_id, resource, scopes) VALUES (?, ?, ?)',
          )
          .run(grantId, selectedResource, persistedResourceScopes);
      })();
      reply.hijack();
      await provider.interactionFinished(
        request.raw,
        reply.raw,
        { consent: { grantId } },
        { mergeWithLastSubmission: true },
      );
      return;
    },
  );
}
