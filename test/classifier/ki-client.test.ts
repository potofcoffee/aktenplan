import { afterEach, describe, expect, it, vi } from 'vitest';
import { KiClient, chatCompletionUrl } from '../../src/classifier/ki-client.js';

afterEach(() => {
  vi.unstubAllGlobals();
});

function response(): Response {
  return new Response(
    JSON.stringify({
      choices: [{ message: { content: '{}' } }],
      usage: { prompt_tokens: 4, completion_tokens: 2 },
    }),
    { status: 200, headers: { 'content-type': 'application/json' } },
  );
}

function stubFetch(): ReturnType<typeof vi.fn> {
  const fetchMock = vi.fn(() => Promise.resolve(response()));
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

function requestBody(fetchMock: ReturnType<typeof vi.fn>): Record<string, unknown> {
  const init = fetchMock.mock.calls[0]?.[1] as { body?: string } | undefined;
  return JSON.parse(init?.body ?? '{}') as Record<string, unknown>;
}

describe('Explizite Temperatur in Provider-Anfragen', () => {
  it('sendet die konfigurierte Temperatur 0 in der tatsächlichen Extraktionsanfrage', async () => {
    const fetchMock = stubFetch();
    const client = new KiClient('synthetic-key', 'synthetic-model', 0);
    await client.complete(
      [{ role: 'system', content: 'test' }],
      {},
      new AbortController().signal,
      100,
      0,
    );
    expect(requestBody(fetchMock)['temperature']).toBe(0);
    expect(requestBody(fetchMock)['stream']).toBe(false);
  });

  it('sendet die konfigurierte Temperatur auch ohne expliziten Aufrufparameter', async () => {
    const fetchMock = stubFetch();
    const client = new KiClient('synthetic-key', 'synthetic-model', 0);
    await client.complete(
      [{ role: 'user', content: 'test' }],
      {},
      new AbortController().signal,
      100,
    );
    expect(requestBody(fetchMock)['temperature']).toBe(0);
  });

  it('übernimmt einen abweichenden Wert nur aus der ausdrücklich konfigurierten Stufe', async () => {
    const fetchMock = stubFetch();
    const client = new KiClient('synthetic-key', 'synthetic-model', 0.4);
    await client.complete(
      [{ role: 'user', content: 'test' }],
      {},
      new AbortController().signal,
      100,
      0.4,
    );
    expect(requestBody(fetchMock)['temperature']).toBe(0.4);
  });
});

describe('Konfigurierbare KI-Basis-URL', () => {
  it('hängt /chat/completions an die Basis-URL an und entfernt einen trailing Slash', () => {
    expect(chatCompletionUrl('https://ki.example.test/v1/')).toBe(
      'https://ki.example.test/v1/chat/completions',
    );
    expect(chatCompletionUrl('http://localhost:1234/v1')).toBe(
      'http://localhost:1234/v1/chat/completions',
    );
    expect(() => chatCompletionUrl('  ')).toThrow();
  });

  it('sendet Anfragen an die konfigurierte Basis-URL statt an einen festen Anbieter', async () => {
    const fetchMock = stubFetch();
    const client = new KiClient('synthetic-key', 'synthetic-model', 0, 'http://localhost:1234/v1/');
    await client.complete(
      [{ role: 'user', content: 'test' }],
      {},
      new AbortController().signal,
      100,
    );
    expect(fetchMock.mock.calls[0]?.[0]).toBe('http://localhost:1234/v1/chat/completions');
    const init = fetchMock.mock.calls[0]?.[1] as { headers?: Record<string, string> };
    expect(init.headers?.authorization).toBe('Bearer synthetic-key');
  });
});
