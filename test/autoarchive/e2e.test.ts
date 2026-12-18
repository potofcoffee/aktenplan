import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServer, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import Database from 'better-sqlite3';
import { PaperlessClient } from '../../src/autoarchive/paperless-client.js';
import { processJob } from '../../src/autoarchive/processor.js';
import { claimNext, createJob, getJob, listReview } from '../../src/autoarchive/store.js';
import { classifyFertig, classifiedResult, testConfig, testData, testPlan } from './support.js';
import type { ProcessorDependencies } from '../../src/autoarchive/processor.js';

const tags = new Map<number, string>([
  [1, 'Inbox'],
  [2, 'AI-Verarbeitet'],
  [4, 'Zuordnung prüfen'],
  [5, 'ACL-Prüfen'],
  [7, 'ACL-Person-1'],
]);
const fields = new Map<number, string>([[10, 'Aktenzeichen']]);

interface DokumentZustand {
  id: number;
  title: string;
  document_date: string | null;
  tags: number[];
  custom_fields: Record<string, string>;
  owner: number | null;
  permissions: { user?: number; group?: number; permission: number }[];
  content: string;
}

function neuemZustand(): DokumentZustand {
  return {
    id: 1,
    title: 'Roheingang',
    document_date: '2026-01-01',
    tags: [1],
    custom_fields: {},
    owner: null,
    permissions: [],
    content: 'Ein lesbarer Befundbericht mit eindeutiger Person.',
  };
}

let zustand: DokumentZustand = neuemZustand();
let fehlerhaft = false;
let server: Server;
let basisUrl: string;

function antwort(res: ServerResponse, body: unknown, status = 200): void {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}

beforeAll(async () => {
  server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    if (url.pathname === '/api/tags/') {
      antwort(
        res,
        [...tags].map(([id, name]) => ({ id, name })),
      );
      return;
    }
    if (url.pathname === '/api/custom_fields/') {
      antwort(
        res,
        [...fields].map(([id, name]) => ({ id, name })),
      );
      return;
    }
    if (url.pathname === '/api/documents/' && req.method === 'GET') {
      antwort(res, [{ id: zustand.id }]);
      return;
    }
    if (url.pathname === '/api/documents/1/txt/') {
      res.writeHead(200, { 'content-type': 'text/plain' });
      res.end(zustand.content);
      return;
    }
    if (url.pathname === '/api/documents/1/') {
      if (req.method === 'PATCH') {
        const chunks: Buffer[] = [];
        req.on('data', (chunk: Buffer) => chunks.push(chunk));
        req.on('end', () => {
          const body = JSON.parse(
            Buffer.concat(chunks).toString('utf8'),
          ) as Partial<DokumentZustand>;
          if (body.title !== undefined) zustand.title = body.title;
          if (body.document_date !== undefined) zustand.document_date = body.document_date;
          if (body.tags !== undefined) zustand.tags = [...body.tags];
          if (body.custom_fields !== undefined) {
            if (fehlerhaft) {
              // Teilfehler: Paperless speichert Titel und Tags, aber nicht das Feld.
            } else {
              zustand.custom_fields = { ...body.custom_fields };
            }
          }
          if (body.owner !== undefined) zustand.owner = body.owner;
          if (body.permissions !== undefined) zustand.permissions = [...body.permissions];
          antwort(res, zustand);
        });
        return;
      }
      antwort(res, zustand);
      return;
    }
    antwort(res, { detail: 'Nicht gefunden' }, 404);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  basisUrl = `http://localhost:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  );
});

function abhängigkeiten(database: Database.Database): ProcessorDependencies {
  return {
    database,
    config: testConfig({
      selbstKlassifizieren: true,
      trockenlauf: false,
      paperlessUrl: basisUrl,
    }),
    getPlan: () => testPlan(),
    client: new PaperlessClient(basisUrl, 'test-token'),
    classify: classifyFertig(classifiedResult()),
  };
}

describe('E2E: Posteingang bis Erfolgsmarker', () => {
  it('klassifiziert, speichert Metadaten, sichert Rechte und schließt ab', async () => {
    zustand = neuemZustand();
    fehlerhaft = false;
    const database = testData();
    const job = createJob(database, { documentId: 1, zweck: 'eingang', dryRun: false }, 3);
    const reserved = claimNext(database, new Date()) ?? job;
    const result = await processJob(reserved, abhängigkeiten(database));
    expect(result.status).toBe('abgeschlossen');
    expect(result.code).toBe('P21.1');
    expect(zustand.custom_fields['10']).toBe('P21.1');
    expect(zustand.tags).toContain(2);
    expect(zustand.tags).not.toContain(1);
    expect(zustand.owner).toBe(7);
    expect(zustand.permissions).toEqual([{ user: 7, group: null, permission: 1 }]);
    expect(getJob(database, job.id)?.status).toBe('abgeschlossen');
  });

  it('schließt bei unsicherer Zuordnung nicht mit Rechtefreigabe ab', async () => {
    zustand = neuemZustand();
    fehlerhaft = false;
    const database = testData();
    const job = createJob(database, { documentId: 1, zweck: 'eingang', dryRun: false }, 3);
    const reserved = claimNext(database, new Date()) ?? job;
    const dependencies = abhängigkeiten(database);
    dependencies.classify = classifyFertig(
      classifiedResult({ aclTag: 'ACL-Prüfen', tags: ['ACL-Prüfen'], warnings: ['unsicher'] }),
    );
    const result = await processJob(reserved, dependencies);
    expect(result.status).toBe('abgeschlossen');
    expect(zustand.owner).toBeNull();
    expect(zustand.permissions).toEqual([]);
    expect(zustand.tags).toContain(5);
    expect(zustand.tags).not.toContain(7);
    expect(zustand.tags).toContain(4);
  });

  it('verhindert den Erfolgsmarker bei persistiertem Teilfehler', async () => {
    zustand = neuemZustand();
    fehlerhaft = true;
    const database = testData();
    const job = createJob(database, { documentId: 1, zweck: 'eingang', dryRun: false }, 3);
    const reserved = claimNext(database, new Date()) ?? job;
    const result = await processJob(reserved, abhängigkeiten(database));
    expect(result.status).toBe('fehlgeschlagen');
    expect(result.wiederholen).toBe(true);
    expect(zustand.tags).toContain(1);
    expect(zustand.tags).not.toContain(2);
    expect(getJob(database, job.id)?.status).toBe('fehlgeschlagen');
    expect(listReview(database)).toHaveLength(0);
  });
});
