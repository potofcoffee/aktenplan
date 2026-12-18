import { describe, expect, it } from 'vitest';
import { PaperlessClient } from '../../src/autoarchive/paperless-client.js';

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function bodyOf(init: RequestInit | undefined): Record<string, unknown> {
  const body: unknown = init?.body;
  if (typeof body !== 'string') return {};
  const parsed: unknown = JSON.parse(body);
  return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
    ? (parsed as Record<string, unknown>)
    : {};
}

interface Fall {
  (url: string, init?: RequestInit): Promise<Response>;
  calls: { url: string; init?: RequestInit }[];
}

function fetchFallen(handler: (url: string, init?: RequestInit) => Response): Fall {
  const fall: Fall = (url, init) => {
    fall.calls.push({ url, init });
    return Promise.resolve(handler(url, init));
  };
  fall.calls = [];
  return fall;
}

const tags = [
  { id: 1, name: 'Inbox' },
  { id: 2, name: 'AI-Verarbeitet' },
  { id: 7, name: 'ACL-Person-1' },
];
const fields = [{ id: 10, name: 'Aktenzeichen' }];

function vokabular(url: string): Response | null {
  if (url.includes('/api/tags/')) return json(tags);
  if (url.includes('/api/custom_fields/')) return json(fields);
  return null;
}

describe('Paperless-Client', () => {
  it('findet Posteingangsdokumente über den stabilen Tag-Namen', async () => {
    const fetchImpl = fetchFallen((url) => {
      const vocab = vokabular(url);
      if (vocab) return vocab;
      return json([{ id: 42 }, { id: 43 }]);
    });
    const client = new PaperlessClient('https://paperless.example.test/', 'secret', fetchImpl);
    expect(await client.listDocumentsByTag('Inbox', 10)).toEqual([42, 43]);
    expect(fetchImpl.calls.some((call) => call.url.includes('tags__id__all=1'))).toBe(true);
  });

  it('löst Tags und benutzerdefinierte Felder namentlich auf', async () => {
    const fetchImpl = fetchFallen((url) => {
      const vocab = vokabular(url);
      if (vocab) return vocab;
      return json({
        id: 42,
        title: 'Brief',
        document_date: '2026-06-01',
        tags: [1, 7],
        custom_fields: { '10': 'P21.1' },
        owner: null,
        permissions: [],
      });
    });
    const client = new PaperlessClient('https://paperless.example.test', 'secret', fetchImpl);
    const document = await client.getDocument(42);
    expect(document.tagNames).toEqual(['Inbox', 'ACL-Person-1']);
    expect(document.customFields).toEqual({ Aktenzeichen: 'P21.1' });
  });

  it('merged Tags und Felder und meldet fehlende Readback-Werte', async () => {
    let current: Record<string, unknown> = {
      id: 42,
      title: 'Alt',
      document_date: '2026-01-01',
      tags: [1],
      custom_fields: { '10': 'alt' },
      owner: null,
      permissions: [],
    };
    const fetchImpl = fetchFallen((url, init) => {
      const vocab = vokabular(url);
      if (vocab) return vocab;
      if (url.endsWith('/api/documents/42/') && init?.method === 'PATCH') {
        current = { ...current, ...bodyOf(init) };
        return json(current);
      }
      return json(current);
    });
    const client = new PaperlessClient('https://paperless.example.test', 'secret', fetchImpl);
    await client.applyPatch(42, {
      title: 'Neu',
      tagsAdd: ['AI-Verarbeitet'],
      tagsRemove: ['Inbox'],
      customFields: { Aktenzeichen: 'P21.1' },
    });
    const patch = fetchImpl.calls.find((call) => call.init?.method === 'PATCH');
    const body = bodyOf(patch?.init);
    expect(body['tags']).toEqual([2]);
    expect(body['custom_fields']).toEqual({ '10': 'P21.1' });
    const ok = await client.readback(42, {
      title: 'Neu',
      tagsAdd: ['AI-Verarbeitet'],
      customFields: { Aktenzeichen: 'P21.1' },
    });
    expect(ok.ok).toBe(true);
    const schlecht = await client.readback(42, { customFields: { Aktenzeichen: 'P999' } });
    expect(schlecht.ok).toBe(false);
    expect(schlecht.fehler).toContain('aktenzeichen');
  });

  it('lehnt das Anlegen von ACL-Freigabe strikt ab', async () => {
    const fetchImpl = fetchFallen((url) => {
      const vocab = vokabular(url);
      if (vocab) return vocab;
      return json({ id: 3, name: 'ACL-Freigabe' }, 201);
    });
    const client = new PaperlessClient('https://paperless.example.test', 'secret', fetchImpl);
    await expect(client.ensureTag('ACL-Freigabe')).rejects.toThrow('nicht zulässig');
    expect(await client.ensureTag('AI-Verarbeitet')).toBe(2);
    expect(fetchImpl.calls.some((call) => call.init?.method === 'POST')).toBe(false);
  });
});
