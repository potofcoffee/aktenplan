import { createServer } from 'node:http';
import { createHash, randomBytes } from 'node:crypto';
import { expect, test } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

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
  await expect(page.getByRole('link', { name: 'Klassifikations-Playground' })).toBeVisible();
  await page.goto('/klassifikations-playground');
  await expect(page.getByRole('heading', { name: 'Klassifikations-Playground' })).toBeVisible();
  await expect(page.getByLabel('OCR-Text')).toBeVisible();
  let playgroundCalls = 0;
  await page.route('**/api/classifier-playground/run', async (route) => {
    playgroundCalls += 1;
    const code = playgroundCalls === 2 ? 'P13.1' : 'P64.4';
    const chosen = {
      id: playgroundCalls === 2 ? 'c2' : 'c1',
      code,
      label: '<img src=x onerror=alert(1)>',
      path: [`${code} Synthetische Position`],
      keywords: ['synthetisches Stichwort'],
      evidence: 2,
      kind: 'subject',
      searchScore: 4,
      specificityBonus: 0,
      rank: 24,
      matchedKeywords: ['synthetisches Stichwort'],
      matchedAncestorTerms: [],
      triggeredBy: ['Synthetische Suchanfrage'],
      origins: ['hierarchie'],
      offered: true,
      excludedReason: null,
    };
    await route.fulfill({
      json: {
        runs: [
          {
            result: {
              kind: 'classified',
              code,
              title: `${code}_20260601 Synthetischer Betreff`,
              documentDate: '2026-06-01',
              correspondent: null,
              documentType: 'Synthetischer Beleg',
              tags: [],
              customFields: [{ field_name: 'Aktenzeichen', value: code }],
            },
            expectedMatch: code === 'P64.4',
            trace: {
              version: 1,
              status: 'classified',
              snapshotCommit: 'synthetic-e2e-commit',
              model: 'synthetic-e2e-model',
              durationMs: 42,
              startedAt: '2026-06-01T00:00:00.000Z',
              input: {
                ocrCharacters: 40,
                instructionCharacters: 0,
                estimatedInputTokens: 10,
                truncations: [],
                referenceDate: '2026-06-01',
              },
              extraction: {
                overviewCharacters: 40,
                overviewTruncated: false,
                instructionsTruncated: false,
                membersProvided: 0,
                overviewEntries: 1,
              },
              modelCalls: [
                {
                  step: 'facts',
                  model: 'synthetic-e2e-model',
                  durationMs: 20,
                  promptTokens: 10,
                  completionTokens: 4,
                  validation: { valid: true, violations: [] },
                  error: null,
                },
                {
                  step: 'selection',
                  model: 'synthetic-e2e-model',
                  durationMs: 22,
                  promptTokens: 8,
                  completionTokens: 3,
                  validation: { valid: true, violations: [] },
                  error: null,
                },
              ],
              facts: {
                mainConcern: 'synthetischer Vorgang',
                searchTerms: ['synthetisches Stichwort'],
                subjects: ['Synthetische Person'],
              },
              factsValidation: { valid: true, violations: [] },
              search: { queries: ['Synthetische Suchanfrage'], candidates: [chosen], filtered: [] },
              selection: {
                offered: [chosen],
                candidateId: chosen.id,
                code,
                reason: 'Synthetische Begründung',
                validation: { valid: true, violations: [] },
              },
              validation: [
                {
                  id: 'snapshot-existence',
                  label: 'Existenz im Snapshot',
                  passed: true,
                  detail: code,
                },
              ],
              skippedRules: [],
              error: null,
              expected: { code: 'P64.4', matches: code === 'P64.4' },
              outcome: { kind: 'classified', code, facts: { subjects: ['Synthetische Person'] } },
            },
          },
        ],
      },
    });
  });
  await page.getByLabel('UTF-8-Textdatei').setInputFiles({
    name: 'synthetisch.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from('Synthetischer UTF-8-Text: äöü'),
  });
  await expect(page.getByLabel('OCR-Text')).toHaveValue('Synthetischer UTF-8-Text: äöü');
  await page.getByLabel('OCR-Text').fill('Synthetischer Browser-Testinhalt');
  await page.getByLabel('Erwartetes Aktenzeichen (optional)').fill('P64.4');
  await page.getByLabel('Dreimal sequenziell ausführen').check();
  await page.getByRole('button', { name: 'Klassifikation ausführen' }).click();
  await expect(page.getByRole('heading', { name: 'Vergleich der Wiederholungen' })).toBeVisible();
  await expect(page.getByText('Lauf 3: Klassifiziert')).toBeVisible();
  expect(playgroundCalls).toBe(3);
  await expect(page.locator('#results img')).toHaveCount(0);
  await page.getByText('Kandidatensuche', { exact: true }).first().click();
  const resultAxe = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
    .analyze();
  expect(resultAxe.violations).toEqual([]);
  const playgroundAxe = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
    .analyze();
  expect(playgroundAxe.violations).toEqual([]);
  await page.goto('/lernzentrum');
  await expect(page.getByRole('heading', { name: 'Lernzentrum' })).toBeVisible();
  const learningCenterAxe = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
    .analyze();
  expect(learningCenterAxe.violations).toEqual([]);
  await page.setViewportSize({ width: 375, height: 812 });
  await expect(page.getByRole('heading', { name: 'Lernzentrum' })).toBeVisible();
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto('/klassifikations-playground');
  await page.setViewportSize({ width: 375, height: 812 });
  await expect(page.getByLabel('OCR-Text')).toBeVisible();
  await page.setViewportSize({ width: 1280, height: 900 });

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
  await page.locator('.app-user-button').click();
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
