import { createServer } from 'node:http';
import { createHash, randomBytes } from 'node:crypto';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { expect, test, type APIRequestContext } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

interface E2eNetzAntwort {
  readonly status: number;
  readonly contentType: string | null;
  readonly xContentTypeOptions: string | null;
}

type E2eFetch = (url: string | URL, init?: RequestInit) => Promise<Response>;

async function mitMcpClient<T>(
  request: APIRequestContext,
  endpoint: string,
  accessToken: string,
  aktion: (
    client: Client,
    transport: StreamableHTTPClientTransport,
    netz: E2eNetzAntwort[],
  ) => Promise<T>,
): Promise<{ ergebnis: T; netz: E2eNetzAntwort[]; protokollVersion: string | undefined }> {
  const netz: E2eNetzAntwort[] = [];
  const fetchUeberRequest: E2eFetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input.href;
    const headers = new Headers(init?.headers);
    const method = init?.method ?? 'GET';
    const rawBody = init?.body;
    const data =
      typeof rawBody === 'string'
        ? rawBody
        : rawBody instanceof Uint8Array
          ? Buffer.from(rawBody)
          : undefined;
    const antwort = await request.fetch(url, {
      method,
      headers: Object.fromEntries(headers.entries()),
      ...(data !== undefined ? { data } : {}),
      failOnStatusCode: false,
      maxRedirects: 0,
    });
    const inhalt = await antwort.body();
    const kopfzeilen = antwort.headers();
    netz.push({
      status: antwort.status(),
      contentType: kopfzeilen['content-type'] ?? null,
      xContentTypeOptions: kopfzeilen['x-content-type-options'] ?? null,
    });
    return new Response(
      method === 'HEAD' || inhalt.length === 0 ? null : new Blob([new Uint8Array(inhalt)]),
      {
        status: antwort.status(),
        headers: kopfzeilen,
      },
    );
  };
  const transport = new StreamableHTTPClientTransport(
    new URL(endpoint, 'https://aktenplan.test:8443'),
    {
      requestInit: { headers: { authorization: `Bearer ${accessToken}` } },
      fetch: fetchUeberRequest,
    },
  );
  const client = new Client({ name: 'Synthetischer MCP-E2E-Client', version: '1.0.0' });
  await client.connect(transport);
  let ergebnis: T;
  let protokollVersion: string | undefined;
  try {
    ergebnis = await aktion(client, transport, netz);
    protokollVersion = client.getNegotiatedProtocolVersion();
  } finally {
    await client.close();
  }
  return { ergebnis, netz, protokollVersion };
}

function pruefeE2eKopfzeilen(netz: readonly E2eNetzAntwort[]): void {
  expect(netz.length).toBeGreaterThan(0);
  for (const antwort of netz) {
    expect(antwort.xContentTypeOptions).toBe('nosniff');
    if (antwort.status === 200) {
      expect(antwort.contentType).not.toBeNull();
      expect(antwort.contentType).toMatch(/^(?:text\/event-stream|application\/json)\b/u);
    } else if (antwort.status === 202 || antwort.status === 204) {
      expect(antwort.contentType).toBeNull();
    }
  }
}

function pruefeE2eWerkzeugMetadaten(
  tools: Array<{ readonly name: string; readonly _meta?: unknown }>,
  erwarteterScopeFuer: (name: string) => string | undefined,
): void {
  expect(tools.length).toBeGreaterThan(0);
  for (const tool of tools) {
    const scope = erwarteterScopeFuer(tool.name);
    expect(scope, tool.name).toBeDefined();
    expect(
      (tool._meta as { securitySchemes?: unknown } | undefined)?.securitySchemes,
      tool.name,
    ).toEqual([{ type: 'oauth2', scopes: [scope] }]);
  }
}

function toolText(ergebnis: Awaited<ReturnType<Client['callTool']>>): string {
  const inhalt = ergebnis.content[0];
  expect(inhalt?.type).toBe('text');
  return inhalt?.type === 'text' ? inhalt.text : '';
}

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
  const browserFehler: string[] = [];
  page.on('pageerror', (error) => browserFehler.push(error.message));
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
  try {
    await expect(page.getByLabel('OCR-Text')).toHaveValue('Synthetischer UTF-8-Text: äöü');
  } catch (error) {
    const dateidiagnose = await page.evaluate(() => ({
      dateianzahl: document.querySelector<HTMLInputElement>('#file')?.files?.length ?? -1,
      status: document.querySelector<HTMLElement>('#file-status')?.textContent ?? '',
      scripts: [...document.scripts].map((script) => script.src),
    }));
    throw new Error(
      `UTF-8-Datei nicht geladen. Browserfehler: ${browserFehler.join(' | ') || 'keine'}. ` +
        `Datei-Diagnose: ${JSON.stringify(dateidiagnose)}.`,
      { cause: error },
    );
  }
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
  const secondCredentialStatus = page.locator('#app-inhalt [data-auth-status]');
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
      redirect_uris: ['https://aktenplan.test:8443/'],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
    },
  });
  expect(clientRegistration.status(), await clientRegistration.text()).toBe(201);
  const client = (await clientRegistration.json()) as { client_id: string };
  for (const scope of ['aktenplan.read', 'aktenplan.verwalten', 'aktenplan.lernzentrum']) {
    const scopedRegistration = await request.post('/oauth/register', {
      data: {
        client_name: `Synthetischer Client ${scope}`,
        redirect_uris: ['https://chatgpt.com/connector_platform_oauth_redirect'],
        grant_types: ['authorization_code'],
        response_types: ['code'],
        token_endpoint_auth_method: 'none',
        scope,
      },
    });
    expect(scopedRegistration.status(), `${scope}: ${await scopedRegistration.text()}`).toBe(201);
  }
  const unbekannterScope = await request.post('/oauth/register', {
    data: {
      client_name: 'Synthetischer Client mit ungültigem Scope',
      redirect_uris: ['https://chatgpt.com/connector_platform_oauth_redirect'],
      grant_types: ['authorization_code'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
      scope: 'aktenplan.unbekannt',
    },
  });
  expect(unbekannterScope.status()).toBe(400);
  const chatGptRefreshRegistration = await request.post('/oauth/register', {
    data: {
      client_name: 'ChatGPT MCP diagnostic',
      redirect_uris: ['https://chatgpt.com/connector_platform_oauth_redirect'],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
    },
  });
  expect(chatGptRefreshRegistration.status(), await chatGptRefreshRegistration.text()).toBe(201);
  const confidentialRefreshRegistration = await request.post('/oauth/register', {
    data: {
      client_name: 'Synthetischer vertraulicher Refresh-Client',
      redirect_uris: ['https://chatgpt.com/connector_platform_oauth_redirect'],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'client_secret_post',
    },
  });
  expect(confidentialRefreshRegistration.status()).toBe(400);
  const mehrereRessourcen = await request.get('/oauth/authorize', {
    params: new URLSearchParams([
      ['client_id', client.client_id],
      ['response_type', 'code'],
      ['scope', 'aktenplan.read'],
      ['resource', 'https://aktenplan.test:8443/mcp'],
      ['resource', 'https://aktenplan.test:8443/mcp/lernzentrum'],
    ]),
  });
  expect(mehrereRessourcen.status()).toBe(400);
  expect(await mehrereRessourcen.json()).toMatchObject({ error: 'invalid_target' });
  const falscheResource = await request.get('/oauth/authorize', {
    params: {
      client_id: client.client_id,
      response_type: 'code',
      scope: 'aktenplan.read',
      resource: 'https://aktenplan.test:8443/mcp/lernzentrum',
    },
  });
  expect(falscheResource.status()).toBe(400);
  expect(await falscheResource.json()).toMatchObject({ error: 'invalid_scope' });
  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  const redirectUri = 'https://aktenplan.test:8443/';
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
    await expect.poll(() => page.url(), { timeout: 15_000 }).toContain('code=');
    callbackLocation = page.url();
  } catch (error) {
    const aktuellerInhalt = await page
      .locator('body')
      .innerText()
      .catch(() => '(nicht verfügbar)');
    throw new Error(
      `OAuth-Callback nicht erreicht. Navigationen: ${browserNavigations.join(' → ')}. ` +
        `Aktuelle Seite: ${aktuellerInhalt}. ` +
        `Consent-Dokument: ${JSON.stringify(consentDocument)}. ` +
        `OAuth-Antworten: ${oauthAntworten.join(' | ') || 'keine'}. ` +
        `Fehlgeschlagene Anfragen: ${fehlgeschlageneAnfragen.join(' | ') || 'keine'}.`,
      { cause: error },
    );
  }
  const callback = new URL(callbackLocation, redirectUri);
  await expect(page).toHaveURL(callback.href);
  expect(callback.searchParams.get('iss')).toBe('https://aktenplan.test:8443');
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
  const token = (await tokenResponse.json()) as {
    access_token: string;
    refresh_token?: string;
  };
  expect(token.refresh_token).toBeTruthy();
  const scopeEscalation = await request.post('/oauth/token', {
    form: {
      grant_type: 'refresh_token',
      refresh_token: token.refresh_token ?? '',
      client_id: client.client_id,
      scope: 'aktenplan.read aktenplan.verwalten',
    },
  });
  expect(scopeEscalation.status()).toBe(400);
  expect(await scopeEscalation.json()).toMatchObject({ error: 'invalid_scope' });
  const resourceEscalation = await request.post('/oauth/token', {
    form: {
      grant_type: 'refresh_token',
      refresh_token: token.refresh_token ?? '',
      client_id: client.client_id,
      resource: 'https://aktenplan.test:8443/mcp/lernzentrum',
    },
  });
  expect(resourceEscalation.status()).toBe(400);
  const refreshResponse = await request.post('/oauth/token', {
    form: {
      grant_type: 'refresh_token',
      refresh_token: token.refresh_token ?? '',
      client_id: client.client_id,
      resource: 'https://aktenplan.test:8443/mcp',
    },
  });
  expect(refreshResponse.status(), await refreshResponse.text()).toBe(200);
  const refreshed = (await refreshResponse.json()) as {
    access_token: string;
    refresh_token?: string;
  };
  expect(refreshed.refresh_token).toBeTruthy();
  expect(refreshed.refresh_token).not.toBe(token.refresh_token);
  const leseLauf = await mitMcpClient(request, '/mcp', refreshed.access_token, async (client) => {
    const tools = await client.listTools();
    const call = await client.callTool({
      name: 'search_aktenplan',
      arguments: { query: 'A11' },
    });
    return { tools, call };
  });
  expect(leseLauf.protokollVersion).toMatch(/^\d{4}-\d{2}-\d{2}$/u);
  pruefeE2eKopfzeilen(leseLauf.netz);
  const leseNamen = leseLauf.ergebnis.tools.tools.map((tool) => tool.name);
  expect(leseNamen).toContain('search_aktenplan');
  expect(leseNamen).toContain('liste_auftraege');
  expect(leseNamen).not.toContain('lernvorschlaege_auflisten');
  expect(leseNamen).not.toContain('auftrag_anlegen');
  pruefeE2eWerkzeugMetadaten(leseLauf.ergebnis.tools.tools, () => 'aktenplan.read');
  expect(leseLauf.ergebnis.call.isError).not.toBe(true);
  const suchtext = toolText(leseLauf.ergebnis.call);
  const suche = JSON.parse(suchtext) as { treffer?: Array<{ aktenzeichen?: string }> };
  expect(suche.treffer?.some((treffer) => treffer.aktenzeichen === 'A11')).toBe(true);

  const weitereTokens: Record<string, string> = { read: refreshed.access_token };
  for (const [name, scope, resource] of [
    [
      'kombiniert',
      'aktenplan.read aktenplan.verwalten aktenplan.lernzentrum',
      'https://aktenplan.test:8443/mcp',
    ],
    ['verwaltung', 'aktenplan.verwalten', 'https://aktenplan.test:8443/mcp'],
    ['lernzentrum', 'aktenplan.lernzentrum', 'https://aktenplan.test:8443/mcp'],
  ]) {
    const verifierOhneOpenId = randomBytes(32).toString('base64url');
    const challengeOhneOpenId = createHash('sha256').update(verifierOhneOpenId).digest('base64url');
    const weitererAuthorize = new URL('/oauth/authorize', 'https://aktenplan.test:8443');
    weitererAuthorize.searchParams.set('client_id', client.client_id);
    weitererAuthorize.searchParams.set('response_type', 'code');
    weitererAuthorize.searchParams.set('redirect_uri', redirectUri);
    weitererAuthorize.searchParams.set('scope', scope);
    weitererAuthorize.searchParams.set('resource', resource);
    weitererAuthorize.searchParams.set('state', `zustand-${name}`);
    weitererAuthorize.searchParams.set('code_challenge', challengeOhneOpenId);
    weitererAuthorize.searchParams.set('code_challenge_method', 'S256');
    callbackLocation = '';
    await page.goto(weitererAuthorize.href);
    if (!new URL(page.url()).searchParams.has('code')) {
      await expect(
        page.getByRole('heading', { name: 'Zugriff freigeben' }),
        `${name}: ${page.url()} ${await page.locator('body').innerText()}`,
      ).toBeVisible();
      const weitereConsentAntwortPromise = page.waitForResponse(
        (response) =>
          response.request().method() === 'POST' &&
          response.url().includes('/passkey-interaction/'),
      );
      await page.getByRole('button', { name: 'Freigeben' }).click();
      const weitereConsentAntwort = await weitereConsentAntwortPromise;
      expect(weitereConsentAntwort.status()).toBe(303);
    }
    await expect.poll(() => page.url()).toContain('code=');
    callbackLocation = page.url();
    const weitererCode = new URL(callbackLocation, redirectUri).searchParams.get('code');
    expect(weitererCode).toBeTruthy();
    const weitererTokenResponse = await request.post('/oauth/token', {
      form: {
        grant_type: 'authorization_code',
        code: weitererCode ?? '',
        redirect_uri: redirectUri,
        client_id: client.client_id,
        code_verifier: verifierOhneOpenId,
      },
    });
    expect(weitererTokenResponse.status(), await weitererTokenResponse.text()).toBe(200);
    const weitererToken = (await weitererTokenResponse.json()) as { access_token: string };
    weitereTokens[name] = weitererToken.access_token;
    const weitererLauf = await mitMcpClient(
      request,
      '/mcp',
      weitererToken.access_token,
      async (client) => {
        const tools = await client.listTools();
        const call =
          name === 'kombiniert'
            ? await client.callTool({ name: 'get_aktenplan_info', arguments: {} })
            : name === 'lernzentrum'
              ? await client.callTool({ name: 'lernvorschlaege_auflisten', arguments: {} })
              : undefined;
        return { tools, call };
      },
    );
    pruefeE2eKopfzeilen(weitererLauf.netz);
    const namen = weitererLauf.ergebnis.tools.tools.map((tool) => tool.name);
    if (name === 'verwaltung') {
      expect(namen).toContain('auftrag_anlegen');
      expect(namen).not.toContain('search_aktenplan');
      pruefeE2eWerkzeugMetadaten(weitererLauf.ergebnis.tools.tools, () => 'aktenplan.verwalten');
    } else if (name === 'lernzentrum') {
      expect(namen).toContain('lernvorschlaege_auflisten');
      expect(namen).not.toContain('search_aktenplan');
      pruefeE2eWerkzeugMetadaten(weitererLauf.ergebnis.tools.tools, () => 'aktenplan.lernzentrum');
      expect(weitererLauf.ergebnis.call?.isError).not.toBe(true);
      const liste = JSON.parse(toolText(weitererLauf.ergebnis.call!)) as { ok?: boolean };
      expect(liste.ok).toBe(true);
    } else if (name === 'kombiniert') {
      expect(namen).toEqual(
        expect.arrayContaining([
          'search_aktenplan',
          'auftrag_anlegen',
          'lernvorschlaege_auflisten',
        ]),
      );
      pruefeE2eWerkzeugMetadaten(weitererLauf.ergebnis.tools.tools, (toolName) =>
        toolName.startsWith('lern')
          ? 'aktenplan.lernzentrum'
          : [
                'auftrag_anlegen',
                'auftrag_pausieren',
                'auftrag_fortsetzen',
                'auftrag_abbrechen',
              ].includes(toolName)
            ? 'aktenplan.verwalten'
            : 'aktenplan.read',
      );
      expect(weitererLauf.ergebnis.call?.isError).not.toBe(true);
      const info = JSON.parse(toolText(weitererLauf.ergebnis.call!)) as {
        anzahlAktenzeichen?: number;
      };
      expect(info.anzahlAktenzeichen).toBeGreaterThan(0);
    }
  }

  const endpunkte = ['/mcp', '/mcp/verwaltung', '/mcp/lernzentrum'];
  const erwarteteStatus: Record<string, number[]> = {
    read: [200, 403, 401],
    verwaltung: [200, 200, 401],
    lernzentrum: [200, 403, 401],
    kombiniert: [200, 200, 401],
  };
  for (const [name, accessToken] of Object.entries(weitereTokens)) {
    for (const [index, endpoint] of endpunkte.entries()) {
      const antwort = await request.post(endpoint, {
        headers: {
          authorization: `Bearer ${accessToken}`,
          accept: 'application/json, text/event-stream',
          'mcp-protocol-version': '2025-03-26',
        },
        data: { jsonrpc: '2.0', id: 30 + index, method: 'tools/list', params: {} },
      });
      const status = erwarteteStatus[name]?.[index];
      expect(antwort.status(), `${name} → ${endpoint}: ${await antwort.text()}`).toBe(status);
      if (status === 200) {
        expect(antwort.headers()['content-type']).toMatch(
          /^(?:text\/event-stream|application\/json)\b/u,
        );
        expect(antwort.headers()['x-content-type-options']).toBe('nosniff');
      }
    }
  }

  const deniedRegistration = await request.post('/oauth/register', {
    data: {
      client_name: 'Synthetischer E2E-Ablehnungstest',
      redirect_uris: [redirectUri],
      grant_types: ['authorization_code'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
      scope: 'aktenplan.read',
    },
  });
  expect(deniedRegistration.status(), await deniedRegistration.text()).toBe(201);
  const deniedClient = (await deniedRegistration.json()) as { client_id: string };
  const deniedVerifier = randomBytes(32).toString('base64url');
  const deniedChallenge = createHash('sha256').update(deniedVerifier).digest('base64url');
  const deniedAuthorize = new URL('/oauth/authorize', 'https://aktenplan.test:8443');
  deniedAuthorize.searchParams.set('client_id', deniedClient.client_id);
  deniedAuthorize.searchParams.set('response_type', 'code');
  deniedAuthorize.searchParams.set('redirect_uri', redirectUri);
  deniedAuthorize.searchParams.set('scope', 'aktenplan.read');
  deniedAuthorize.searchParams.set('resource', 'https://aktenplan.test:8443/mcp');
  deniedAuthorize.searchParams.set('state', 'zustand-abgelehnt');
  deniedAuthorize.searchParams.set('code_challenge', deniedChallenge);
  deniedAuthorize.searchParams.set('code_challenge_method', 'S256');
  await page.goto(deniedAuthorize.href);
  await expect(page.getByRole('heading', { name: 'Zugriff freigeben' })).toBeVisible();
  await page.getByRole('button', { name: 'Ablehnen' }).click();
  await expect(page).toHaveURL(/error=access_denied/u);
  expect(new URL(page.url()).searchParams.get('iss')).toBe('https://aktenplan.test:8443');

  const ohneToken = await request.post('/mcp/lernzentrum');
  expect(ohneToken.status()).toBe(401);
  expect(ohneToken.headers()['www-authenticate']).toContain(
    '/.well-known/oauth-protected-resource/mcp/lernzentrum',
  );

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
  const revokedRefreshResponse = await request.post('/oauth/token', {
    form: {
      grant_type: 'refresh_token',
      refresh_token: refreshed.refresh_token ?? '',
      client_id: client.client_id,
    },
  });
  expect(revokedRefreshResponse.status()).toBe(400);
  expect(await revokedRefreshResponse.json()).toMatchObject({ error: 'invalid_grant' });

  const replayRegistration = await request.post('/oauth/register', {
    data: {
      client_name: 'E2E Refresh-Replay-Client',
      redirect_uris: [redirectUri],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
    },
  });
  expect(replayRegistration.status(), await replayRegistration.text()).toBe(201);
  const replayClient = (await replayRegistration.json()) as { client_id: string };
  const replayVerifier = randomBytes(32).toString('base64url');
  const replayChallenge = createHash('sha256').update(replayVerifier).digest('base64url');
  const replayAuthorize = new URL('/oauth/authorize', 'https://aktenplan.test:8443');
  replayAuthorize.searchParams.set('client_id', replayClient.client_id);
  replayAuthorize.searchParams.set('response_type', 'code');
  replayAuthorize.searchParams.set('redirect_uri', redirectUri);
  replayAuthorize.searchParams.set('scope', 'openid aktenplan.read');
  replayAuthorize.searchParams.set('resource', 'https://aktenplan.test:8443/mcp');
  replayAuthorize.searchParams.set('state', 'refresh-replay-state');
  replayAuthorize.searchParams.set('code_challenge', replayChallenge);
  replayAuthorize.searchParams.set('code_challenge_method', 'S256');
  await page.goto(replayAuthorize.href);
  await expect(page.getByRole('heading', { name: 'Zugriff freigeben' })).toBeVisible();
  const replayConsent = page.waitForResponse(
    (response) =>
      response.request().method() === 'POST' && response.url().includes('/passkey-interaction/'),
  );
  await page.getByRole('button', { name: 'Freigeben' }).click();
  expect((await replayConsent).status()).toBe(303);
  await expect.poll(() => page.url()).toContain('code=');
  const replayCode = new URL(page.url()).searchParams.get('code');
  expect(replayCode).toBeTruthy();
  const replayCodeExchange = await request.post('/oauth/token', {
    form: {
      grant_type: 'authorization_code',
      code: replayCode ?? '',
      redirect_uri: redirectUri,
      client_id: replayClient.client_id,
      code_verifier: replayVerifier,
    },
  });
  expect(replayCodeExchange.status(), await replayCodeExchange.text()).toBe(200);
  const replayInitialTokens = (await replayCodeExchange.json()) as { refresh_token: string };
  const replayRotation = await request.post('/oauth/token', {
    form: {
      grant_type: 'refresh_token',
      refresh_token: replayInitialTokens.refresh_token,
      client_id: replayClient.client_id,
    },
  });
  expect(replayRotation.status(), await replayRotation.text()).toBe(200);
  const replayRotatedTokens = (await replayRotation.json()) as { refresh_token: string };
  expect(replayRotatedTokens.refresh_token).not.toBe(replayInitialTokens.refresh_token);
  const replayedToken = await request.post('/oauth/token', {
    form: {
      grant_type: 'refresh_token',
      refresh_token: replayInitialTokens.refresh_token,
      client_id: replayClient.client_id,
    },
  });
  expect(replayedToken.status()).toBe(400);
  expect(await replayedToken.json()).toMatchObject({ error: 'invalid_grant' });
  const tokenAfterReplay = await request.post('/oauth/token', {
    form: {
      grant_type: 'refresh_token',
      refresh_token: replayRotatedTokens.refresh_token,
      client_id: replayClient.client_id,
    },
  });
  expect(tokenAfterReplay.status()).toBe(400);
  expect(await tokenAfterReplay.json()).toMatchObject({ error: 'invalid_grant' });
  await new Promise<void>((resolve, reject) =>
    callbackServer.close((error) => (error ? reject(error) : resolve())),
  );
});
