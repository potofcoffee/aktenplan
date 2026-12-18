import { createHash, randomBytes } from 'node:crypto';
import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';

test('Anmeldeoberfläche erfüllt automatisierte axe-Prüfungen', async ({ page, request }) => {
  const response = await request.get('/login');
  expect(response.status()).toBe(200);
  await page.setContent(await response.text());
  await expect(page.getByRole('heading', { name: 'Anmeldung' })).toBeVisible();
  const results = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
    .analyze();
  expect(results.violations).toEqual([]);
});

test('anonyme Anfragen erreichen keine Fachinhalte oder Exporte', async ({ request }) => {
  const paths = [
    '/',
    '/stichwoerter',
    '/konto',
    '/klassifikations-playground',
    '/aktenplan',
    '/aktenplan.json',
    '/aktenplan.md',
    '/az/A11',
    '/az/A11.json',
    '/az/A11.md',
    '/az/A11/teilbaum.md',
    '/druck/A11',
    '/druck/A11?format=etikett',
    '/asn',
  ];
  for (const path of paths) {
    const response = await request.get(path, { maxRedirects: 0 });
    expect(response.status(), path).toBe(302);
    expect(response.headers()['location'], path).toBe('/login');
  }
  const protectedLearningCenter = await request.get('/lernzentrum');
  expect(protectedLearningCenter.status()).toBe(403);
  expect(await protectedLearningCenter.text()).not.toContain('Beobachtungen');
});

test('Druckvorlage und Druckformat-CSS sind verfügbar, bleiben aber fachlich leer ohne Sitzung', async ({
  request,
}) => {
  const stylesheet = await request.get('/app.css');
  expect(stylesheet.status()).toBe(200);
  expect(await stylesheet.text()).toContain('@page label');
  const protectedPrint = await request.get('/druck/A11?format=etikett', { maxRedirects: 0 });
  expect(protectedPrint.status()).toBe(302);
  expect(protectedPrint.headers()['location']).toBe('/login');
});

test('MCP-OAuth-Discovery und geschützter Streamable-HTTP-Endpunkt sind verfügbar', async ({
  request,
}) => {
  const authorizationServer = await request.get('/.well-known/oauth-authorization-server');
  expect(authorizationServer.status()).toBe(200);
  const metadata = (await authorizationServer.json()) as Record<string, unknown>;
  expect(metadata['authorization_endpoint']).toEqual(expect.stringContaining('/oauth/authorize'));
  expect(metadata['token_endpoint']).toEqual(expect.stringContaining('/oauth/token'));
  expect(metadata['registration_endpoint']).toEqual(expect.stringContaining('/oauth/register'));
  expect(metadata['code_challenge_methods_supported']).toContain('S256');
  expect(metadata['grant_types_supported']).toEqual(['authorization_code', 'refresh_token']);
  expect(metadata['token_endpoint_auth_methods_supported']).toEqual(['none']);
  expect(metadata['authorization_response_iss_parameter_supported']).toBe(true);
  expect(metadata['client_id_metadata_document_supported']).toBe(false);

  const registration = await request.post('/oauth/register', {
    data: {
      client_name: 'E2E-Testclient',
      redirect_uris: ['http://127.0.0.1:49152/callback'],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
    },
  });
  expect(registration.status(), await registration.text()).toBe(201);
  const registeredClient = (await registration.json()) as Record<string, unknown>;
  expect(registeredClient).toMatchObject({
    client_name: 'E2E-Testclient',
    token_endpoint_auth_method: 'none',
  });
  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  const authorize = new URL('/oauth/authorize', 'http://web:8080');
  authorize.searchParams.set('client_id', String(registeredClient['client_id']));
  authorize.searchParams.set('response_type', 'code');
  authorize.searchParams.set('redirect_uri', 'http://127.0.0.1:49152/callback');
  authorize.searchParams.set('scope', 'openid aktenplan.read');
  authorize.searchParams.set('state', 'csrf-state');
  authorize.searchParams.set('code_challenge', challenge);
  authorize.searchParams.set('code_challenge_method', 'S256');
  const authorization = await request.get(`${authorize.pathname}${authorize.search}`, {
    maxRedirects: 0,
  });
  expect(authorization.status(), await authorization.text()).toBe(303);
  const interactionUrl = authorization.headers()['location'];
  expect(interactionUrl).toContain('/passkey-interaction/');
  const interaction = await request.get(interactionUrl, { maxRedirects: 0 });
  expect(interaction.status()).toBe(302);
  expect(interaction.headers()['location']).toContain('/login?returnTo=');

  const protectedResource = await request.get('/.well-known/oauth-protected-resource/mcp');
  expect(protectedResource.status()).toBe(200);
  expect(await protectedResource.json()).toMatchObject({
    resource: expect.stringContaining('/mcp'),
    bearer_methods_supported: ['header'],
  });

  const mcp = await request.post('/mcp', {
    data: { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} },
  });
  expect(mcp.status()).toBe(401);
  expect(mcp.headers()['www-authenticate']).toContain('resource_metadata=');
  const invalidToken = await request.post('/mcp', {
    headers: { authorization: 'Bearer ungueltiges-token' },
    data: { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} },
  });
  expect(invalidToken.status(), await invalidToken.text()).toBe(401);
});
