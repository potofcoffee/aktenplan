import { createServer } from 'node:http';
import { createHash, randomBytes } from 'node:crypto';
import { expect, test } from '@playwright/test';

test('Passkey, mehrere Credentials, OAuth-PKCE, MCP-Aufruf und Widerruf funktionieren gemeinsam', async ({
  page,
  request,
}) => {
  const invitation = process.env['AKTENPLAN_E2E_INVITATION'];
  if (!invitation) {
    test.skip(true, 'Die isolierte Docker-E2E-Umgebung erzeugt die synthetische Einladung.');
    return;
  }
  test.skip(
    process.env['AKTENPLAN_E2E_SECURE_ORIGIN'] !== 'true',
    'Virtuelle Passkeys benötigen in der Browser-Testumgebung einen HTTPS-Ursprung.',
  );

  const browserNavigations: string[] = [];
  const fehlgeschlageneAnfragen: string[] = [];
  const oauthAntworten: string[] = [];
  page.on('framenavigated', (frame) => {
    if (frame !== page.mainFrame()) return;
    const url = new URL(frame.url());
    browserNavigations.push(`${url.origin}${url.pathname}`);
  });
  page.on('requestfailed', (requestEvent) => {
    const url = new URL(requestEvent.url());
    fehlgeschlageneAnfragen.push(
      `${url.origin}${url.pathname}: ${requestEvent.failure()?.errorText ?? 'unbekannt'}`,
    );
  });
  page.on('response', (response) => {
    const url = new URL(response.url());
    if (url.pathname.startsWith('/oauth/') || url.pathname.startsWith('/passkey-interaction/'))
      oauthAntworten.push(
        `${response.status()} ${url.pathname} → ${response.headers()['location'] ?? '(ohne Location)'}`,
      );
  });

  const authenticatorSession = await page.context().newCDPSession(page);
  await authenticatorSession.send('WebAuthn.enable');
  const firstAuthenticator = await authenticatorSession.send('WebAuthn.addVirtualAuthenticator', {
    options: {
      protocol: 'ctap2',
      transport: 'internal',
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
    },
  });

  const invitationToken = new URL(invitation).searchParams.get('token');
  if (!invitationToken) throw new Error('E2E-Einladung enthält kein Token.');
  await page.goto(`/einladung?token=${encodeURIComponent(invitationToken)}`);
  await page.getByLabel('Anzeigename').fill('Synthetische E2E-Person');
  await page.getByRole('button', { name: 'Passkey einrichten' }).click();
  await expect(page).toHaveURL('https://aktenplan.test:8443/');
  await expect(page.getByRole('heading', { name: 'Aktenplansuche' })).toBeVisible();

  await page.goto('/konto');
  await expect(page.locator('[data-credential-id]')).toHaveCount(1);
  await authenticatorSession.send('WebAuthn.removeVirtualAuthenticator', {
    authenticatorId: firstAuthenticator.authenticatorId,
  });
  await authenticatorSession.send('WebAuthn.addVirtualAuthenticator', {
    options: {
      protocol: 'ctap2',
      transport: 'internal',
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
    },
  });
  await page.getByRole('button', { name: 'Weiteren Passkey einrichten' }).click();
  const secondCredentialStatus = page.locator('[data-auth-status]');
  await expect
    .poll(async () => {
      const count = await page.locator('[data-credential-id]').count();
      const status = (await secondCredentialStatus.textContent())?.trim();
      return count === 2 || status !== '';
    })
    .toBe(true);
  const secondCredentialError = (await secondCredentialStatus.textContent())?.trim();
  await expect(page.locator('[data-credential-id]'), secondCredentialError).toHaveCount(2);
  await expect(page.locator('[data-revoke-credential]')).toHaveCount(2);
  await page.locator('[data-revoke-credential]').first().click();
  await expect(page.locator('[data-credential-id]')).toHaveCount(1);
  const lastCredentialId = await page
    .locator('[data-credential-id]')
    .getAttribute('data-credential-id');
  if (!lastCredentialId) throw new Error('Letzter Passkey konnte nicht ausgelesen werden.');
  const lastCredentialResponse = await page.evaluate(async (credentialId) => {
    const response = await fetch('/api/auth/credentials/revoke', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ credentialId }),
    });
    return response.status;
  }, lastCredentialId);
  expect(lastCredentialResponse).toBe(409);

  await page.goto('/');
  await page.locator('[data-logout]').click();
  await expect(page).toHaveURL(/\/login$/);
  await page.getByRole('button', { name: 'Anmeldung mit Passkey' }).click();
  await expect(page).toHaveURL('https://aktenplan.test:8443/');

  const clientRegistration = await request.post('/oauth/register', {
    data: {
      client_name: 'Synthetischer E2E-Client',
      redirect_uris: ['http://localhost:49152/callback'],
      grant_types: ['authorization_code'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
    },
  });
  expect(clientRegistration.status(), await clientRegistration.text()).toBe(201);
  const client = (await clientRegistration.json()) as { client_id: string };
  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  const redirectUri = 'http://localhost:49152/callback';
  let callbackLocation = '';
  const callbackServer = createServer((incoming, outgoing) => {
    const incomingUrl = new URL(incoming.url ?? '/', redirectUri);
    if (incomingUrl.pathname === '/start') {
      const target = incomingUrl.searchParams.get('authorize') ?? '';
      const escapedTarget = target.replaceAll('&', '&amp;').replaceAll('"', '&quot;');
      outgoing.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      outgoing.end(
        `<main><h1>Synthetischer MCP-Client</h1><a href="${escapedTarget}">Mit Aktenplan verbinden</a></main>`,
      );
      return;
    }
    if (incomingUrl.pathname !== '/callback') {
      outgoing.writeHead(404);
      outgoing.end();
      return;
    }
    callbackLocation = incoming.url ?? '';
    outgoing.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    outgoing.end('<p>Autorisierung abgeschlossen.</p>');
  });
  callbackServer.unref();
  await new Promise<void>((resolve, reject) => {
    callbackServer.once('error', reject);
    callbackServer.listen(49152, '0.0.0.0', resolve);
  });
  const authorize = new URL('/oauth/authorize', 'https://aktenplan.test:8443');
  authorize.searchParams.set('client_id', client.client_id);
  authorize.searchParams.set('response_type', 'code');
  authorize.searchParams.set('redirect_uri', redirectUri);
  authorize.searchParams.set('scope', 'openid aktenplan.read');
  authorize.searchParams.set('resource', 'https://aktenplan.test:8443/mcp');
  authorize.searchParams.set('state', 'synthetischer-csrf-zustand');
  authorize.searchParams.set('code_challenge', challenge);
  authorize.searchParams.set('code_challenge_method', 'S256');
  await page.goto(`http://localhost:49152/start?authorize=${encodeURIComponent(authorize.href)}`);
  await page.getByRole('link', { name: 'Mit Aktenplan verbinden' }).click();
  if (new URL(page.url()).pathname === '/login') {
    await page.getByRole('button', { name: 'Anmeldung mit Passkey' }).click();
  }
  await expect(page.getByRole('heading', { name: 'Zugriff freigeben' })).toBeVisible();
  const consentResponse = page.waitForResponse(
    (response) =>
      response.request().method() === 'POST' && response.url().includes('/passkey-interaction/'),
  );
  const consentDocument = await page.evaluate(() => ({
    origin: location.origin,
    href: location.href,
    sandbox: window.frameElement?.getAttribute('sandbox') ?? null,
  }));
  await page.getByRole('button', { name: 'Freigeben' }).click();
  await consentResponse;
  try {
    await expect.poll(() => callbackLocation).toContain('code=');
  } catch (error) {
    throw new Error(
      `OAuth-Callback nicht erreicht. Navigationen: ${browserNavigations.join(' → ')}. ` +
        `Consent-Dokument: ${JSON.stringify(consentDocument)}. ` +
        `OAuth-Antworten: ${oauthAntworten.join(' | ') || 'keine'}. ` +
        `Fehlgeschlagene Anfragen: ${fehlgeschlageneAnfragen.join(' | ') || 'keine'}.`,
      { cause: error },
    );
  }
  const callback = new URL(callbackLocation, redirectUri);
  await expect(page).toHaveURL(callback.href);
  const code = callback.searchParams.get('code');
  expect(code).toBeTruthy();

  const tokenResponse = await request.post('/oauth/token', {
    form: {
      grant_type: 'authorization_code',
      code: code ?? '',
      redirect_uri: redirectUri,
      client_id: client.client_id,
      code_verifier: verifier,
    },
  });
  expect(tokenResponse.status(), await tokenResponse.text()).toBe(200);
  const token = (await tokenResponse.json()) as { access_token: string };
  const mcpResponse = await request.post('/mcp', {
    headers: {
      authorization: `Bearer ${token.access_token}`,
      accept: 'application/json, text/event-stream',
    },
    data: { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} },
  });
  expect(mcpResponse.status(), await mcpResponse.text()).toBe(200);
  expect(await mcpResponse.text()).toContain('search_aktenplan');

  await page.goto('/konto');
  await expect(page.locator('[data-revoke-authorization]')).toHaveCount(1);
  await page.locator('[data-revoke-authorization]').click();
  await expect(page.locator('[data-revoke-authorization]')).toHaveCount(0);
  const revokedMcpResponse = await request.post('/mcp', {
    headers: {
      authorization: `Bearer ${token.access_token}`,
      accept: 'application/json, text/event-stream',
    },
    data: { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} },
  });
  expect(revokedMcpResponse.status(), await revokedMcpResponse.text()).toBe(401);
});
