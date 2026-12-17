import { describe, expect, it } from 'vitest';
import { PaperlessZiel } from '../../src/orchestration/paperless.js';
import type {
  AttachmentProvider,
  FilingAction,
  InformationObject,
} from '../../src/orchestration/types.js';
import { fakeObject } from './support.js';

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

interface Call {
  readonly path: string;
  readonly method: string;
  readonly body: string;
}

const answer = (body: unknown, status = 200): Promise<Response> =>
  Promise.resolve(json(body, status));

interface FakePaperless {
  readonly calls: Call[];
  readonly fetchImpl: (url: string, init?: RequestInit) => Promise<Response>;
  readonly documents: Record<
    string,
    { id: number; tags: number[]; custom_fields: Record<string, string> }
  >;
}

function fakePaperless(statusTags: readonly number[] = []): FakePaperless {
  const calls: Call[] = [];
  const customFields = [
    { id: 10, name: 'aktenzeichen' },
    { id: 11, name: 'dokumentdatum' },
  ];
  const storagePaths = [{ id: 3, name: 'AZ P2/P21/P21.1' }];
  const documents: Record<
    string,
    { id: number; tags: number[]; custom_fields: Record<string, string> }
  > = {
    '5': { id: 5, tags: [...statusTags], custom_fields: {} },
    '7': { id: 7, tags: [], custom_fields: {} },
  };
  const fetchImpl = (url: string, init: RequestInit = {}): Promise<Response> => {
    const path = new URL(url).pathname;
    const method = init.method ?? 'GET';
    const body = typeof init.body === 'string' ? init.body : '';
    calls.push({ path, method, body });
    if (path === '/api/tags/' && method === 'GET')
      return answer([
        { id: 1, name: 'erledigt' },
        { id: 2, name: 'zu prüfen' },
      ]);
    if (path === '/api/custom_fields/' && method === 'GET') return answer(customFields);
    if (path === '/api/storage_paths/' && method === 'GET') return answer(storagePaths);
    if (path === '/api/documents/5/' || path === '/api/documents/7/') {
      const id = path.includes('/5/') ? '5' : '7';
      if (method === 'PATCH') {
        const patch = JSON.parse(body) as { custom_fields?: Record<string, string> };
        documents[id]!.custom_fields = { ...documents[id]!.custom_fields, ...patch.custom_fields };
      }
      return answer(documents[id]);
    }
    if (path.endsWith('/post_document/')) return answer(7);
    return answer({}, 404);
  };
  return { calls, fetchImpl, documents };
}

const assign: FilingAction = {
  type: 'paperless.assign',
  code: 'P21.1',
  path: ['P2', 'P21', 'P21.1'],
  documentDate: '2026-01-01',
};

const object: InformationObject = fakeObject({
  reference: { kind: 'paperless', sourceId: 'default', objectId: '5' },
  metadata: { paperlessId: '5' },
});

describe('Paperless-Zieladapter', () => {
  it('ordnet zu und verifiziert Aktenzeichen und Datum', async () => {
    const { calls, fetchImpl } = fakePaperless();
    const target = new PaperlessZiel('https://paperless.example', 'token', [], fetchImpl);
    expect(await target.apply(assign, object)).toBe('Dokument 5');
    const patch = calls.find((call) => call.method === 'PATCH');
    expect(patch?.body).toContain('P21.1');
    expect(patch?.body).toContain('storage_path');
  });

  it('überspringt Dokumente mit bestehendem Statuslabel', async () => {
    const { calls, fetchImpl } = fakePaperless([1]);
    const target = new PaperlessZiel('https://paperless.example', 'token', ['erledigt'], fetchImpl);
    expect(await target.apply(assign, object)).toContain('Statuslabel');
    expect(calls.some((call) => call.method === 'PATCH')).toBe(false);
  });

  it('importiert Anhänge nur einmal und markiert den Hash', async () => {
    const { fetchImpl, documents } = fakePaperless();
    const hashes: string[] = [];
    const attachments: AttachmentProvider = {
      fetch: () =>
        Promise.resolve({
          name: 'anhang.pdf',
          bytes: new Uint8Array([1, 2, 3]),
          mimeType: 'application/pdf',
        }),
    };
    const target = new PaperlessZiel(
      'https://paperless.example',
      'token',
      [],
      fetchImpl,
      (hash) => hashes.includes(hash),
      (hash) => hashes.push(hash),
    );
    const action: FilingAction = {
      type: 'paperless.import',
      objectId: 'msg-1',
      attachmentId: 'att-1',
      hash: 'abc',
      code: 'P21.1',
      path: ['P2', 'P21', 'P21.1'],
    };
    expect(await target.apply(action, object, attachments)).toBe('Dokument 7');
    expect(hashes).toContain('abc');
    expect(documents['7']?.custom_fields['10']).toBe('P21.1');
    expect(await target.apply(action, object, attachments)).toContain('identischer Import');
  });
});
