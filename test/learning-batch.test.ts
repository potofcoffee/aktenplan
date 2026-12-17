import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import formbody from '@fastify/formbody';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AppConfig } from '../src/config/env.js';
import type { PlanService } from '../src/data/index.js';
import { registerLearningRoutes } from '../src/learning/routes.js';
import { LearningStore } from '../src/learning/store.js';
import type { LearningProposal, SuggestionKind } from '../src/learning/types.js';
import { openDatabase } from '../src/security/database.js';

const publishMock = vi.hoisted(() => vi.fn());
vi.mock('../src/learning/publisher.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/learning/publisher.js')>();
  return { ...actual, publishLearningChange: publishMock };
});

interface Fixture {
  app: Fastify.FastifyInstance;
  database: Awaited<ReturnType<typeof openDatabase>>;
  store: LearningStore;
  config: AppConfig;
  token: string;
}

const directories: string[] = [];
const fixtures: Fixture[] = [];

afterEach(async () => {
  for (const fixture of fixtures.splice(0)) {
    await fixture.app.close();
    fixture.database.close();
  }
  await Promise.all(
    directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
  publishMock.mockReset();
});

async function setup(): Promise<Fixture> {
  const directory = await mkdtemp(path.join(tmpdir(), 'aktenplan-learning-batch-'));
  directories.push(directory);
  const database = await openDatabase(directory);
  const app = Fastify({ logger: false });
  const now = new Date().toISOString();
  const token = 'a'.repeat(43);
  database
    .prepare('INSERT INTO users(id, display_name, is_admin, created_at) VALUES (?, ?, 1, ?)')
    .run('editor', 'Fachredaktion', now);
  database
    .prepare('INSERT INTO sessions(id_hash, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)')
    .run(
      createHash('sha256').update(token).digest('hex'),
      'editor',
      new Date(Date.now() + 60_000).toISOString(),
      now,
    );
  const config = {
    NODE_ENV: 'test',
    APP_URL: 'https://aktenplan.example',
    APP_SECRET: 'synthetisches-geheimnis-mit-mindestens-32-zeichen',
    CLASSIFIER_LEARNING_ENABLED: true,
    CLASSIFIER_LEARNING_EDITORS: '',
    AKTENPLAN_REPOSITORY_ID: 'synthetic/repository',
    AKTENPLAN_REPOSITORY: '',
  } as AppConfig;
  const plan = {
    snapshot: {
      commit: 'a'.repeat(40),
      byCode: new Map([['P31', { title: 'Synthetische Zielposition' }]]),
      sourceFiles: [],
    },
  } as unknown as PlanService;
  await app.register(cookie);
  await app.register(formbody);
  registerLearningRoutes(app, database, config, () => plan);
  await app.ready();
  const store = new LearningStore(database, 'synthetic/repository');
  const fixture = { app, database, store, config, token };
  fixtures.push(fixture);
  return fixture;
}

function proposal(term: string, kind: SuggestionKind = 'stichwort'): LearningProposal {
  return {
    kind,
    term,
    normalized: term,
    targetCode: 'P31',
    parentCode: null,
    sources: ['synthetic'],
    rationale: 'Im Dokument belegt.',
    byModel: false,
    inDocument: true,
    independent: true,
  };
}

interface PostOptions {
  readonly origin?: string;
  readonly ajax?: boolean;
  readonly authenticated?: boolean;
}

function post(
  fixture: Fixture,
  body: Record<string, unknown>,
  options: PostOptions = {},
): ReturnType<Fastify.FastifyInstance['inject']> {
  const authenticated = options.authenticated !== false;
  return fixture.app.inject({
    method: 'POST',
    url: '/lernzentrum/sammel-aktion',
    headers: {
      ...(options.origin === undefined ? {} : { origin: options.origin }),
      'content-type': options.ajax ? 'application/json' : 'application/x-www-form-urlencoded',
      ...(options.ajax ? { accept: 'application/json' } : {}),
    },
    ...(authenticated ? { cookies: { aktenplan_session: fixture.token } } : {}),
    payload: options.ajax
      ? body
      : new URLSearchParams(
          Object.entries(body).flatMap(([key, value]) =>
            Array.isArray(value)
              ? value.map((entry) => [key, String(entry)])
              : [[key, String(value)]],
          ),
        ).toString(),
  });
}

describe('Lernzentrum: Stapelaktionen für markierte und offene Vorschläge', () => {
  it('wendet Ablehnen, Wieder öffnen und Ignorieren auf alle markierten Vorschläge an', async () => {
    const fixture = await setup();
    const ids = fixture.store.recordProposals([
      proposal('stromtarif'),
      proposal('classification_hint', 'hinweis'),
      proposal('neue_position', 'neue_position'),
    ]);
    const origin = { origin: fixture.config.APP_URL };

    expect((await post(fixture, { ids, aktion: 'ablehnen' }, origin)).statusCode).toBe(303);
    expect(ids.map((id) => fixture.store.get(id)?.status)).toEqual([
      'abgelehnt',
      'abgelehnt',
      'abgelehnt',
    ]);
    expect(publishMock).not.toHaveBeenCalled();

    expect((await post(fixture, { ids, aktion: 'wiedereroeffnen' }, origin)).statusCode).toBe(303);
    expect(ids.map((id) => fixture.store.get(id)?.status)).toEqual(['offen', 'offen', 'offen']);

    expect((await post(fixture, { ids, aktion: 'ignorieren' }, origin)).statusCode).toBe(303);
    expect(ids.map((id) => fixture.store.get(id)?.blocked)).toEqual([true, true, true]);
    expect(ids.map((id) => fixture.store.get(id)?.status)).toEqual([
      'ignoriert',
      'ignoriert',
      'ignoriert',
    ]);
    expect((await post(fixture, { ids, aktion: 'wiedereroeffnen' }, origin)).statusCode).toBe(303);
    expect(ids.map((id) => fixture.store.get(id)?.blocked)).toEqual([false, false, false]);
  });

  it('behandelt alle offenen Vorschläge, ohne bereits entschiedene zu verändern', async () => {
    const fixture = await setup();
    const ids = fixture.store.recordProposals([
      proposal('stromtarif'),
      proposal('wärmepumpe'),
      proposal('dach photovoltaic'),
    ]);
    fixture.store.decide(ids[2]!, 'ablehnen', 'editor');
    const response = await post(
      fixture,
      { aktion: 'ignorieren', alleOffen: 'true' },
      { origin: fixture.config.APP_URL },
    );
    expect(response.statusCode).toBe(303);
    expect(fixture.store.get(ids[0]!)?.status).toBe('ignoriert');
    expect(fixture.store.get(ids[1]!)?.status).toBe('ignoriert');
    expect(fixture.store.get(ids[2]!)?.status).toBe('abgelehnt');
    expect(publishMock).not.toHaveBeenCalled();
  });

  it('liefert bei AJAX-Aufrufen die betroffenen IDs und die Aktion zurück', async () => {
    const fixture = await setup();
    const ids = fixture.store.recordProposals([proposal('stromtarif'), proposal('wärmepumpe')]);
    const response = await post(
      fixture,
      { ids, aktion: 'ablehnen' },
      { origin: fixture.config.APP_URL, ajax: true },
    );
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      ok: true,
      ids,
      aktion: 'ablehnen',
      anzahl: 2,
    });
    expect(response.headers['location']).toBeUndefined();
  });

  it('stellt Markierungen und Stapelaktionen in der Oberfläche bereit', async () => {
    const fixture = await setup();
    const ids = fixture.store.recordProposals([proposal('stromtarif')]);
    const response = await fixture.app.inject({
      method: 'GET',
      url: '/lernzentrum',
      cookies: { aktenplan_session: fixture.token },
    });
    expect(response.statusCode).toBe(200);
    const summary = response.body.slice(
      response.body.indexOf('<summary class="app-learning-summary card-header">'),
      response.body.indexOf('</summary>', response.body.indexOf('data-learning-select')),
    );
    expect(summary).toContain('data-learning-select');
    expect(summary).toContain(`name="ids" value="${ids[0]}"`);
    expect(response.body).toContain('P31</code> – Synthetische Zielposition');
    expect(response.body).toContain('id="batch-select-all"');
    expect(response.body).toContain('name="alleOffen" value="true"');
    expect(response.body).toContain('name="aktion" value="ablehnen"');
    expect(response.body).toContain('name="aktion" value="ignorieren"');
    expect(response.body).toContain('name="aktion" value="wiedereroeffnen"');
  });

  it('weist unzulässige Stapelaktionen ab, ohne Daten oder Git zu verändern', async () => {
    const fixture = await setup();
    const ids = fixture.store.recordProposals([proposal('stromtarif'), proposal('wärmepumpe')]);
    const origin = { origin: fixture.config.APP_URL };

    expect(
      (await post(fixture, { ids, aktion: 'ablehnen' }, { authenticated: false })).statusCode,
    ).toBe(403);
    expect(
      (await post(fixture, { ids, aktion: 'ablehnen' }, { origin: 'https://angreifer.example' }))
        .statusCode,
    ).toBe(403);
    expect(
      (await post(fixture, { ids: ['nicht-hex'], aktion: 'ablehnen' }, origin)).statusCode,
    ).toBe(400);
    expect((await post(fixture, { ids: [], aktion: 'ablehnen' }, origin)).statusCode).toBe(400);
    expect(
      (await post(fixture, { ids: ['a'.repeat(32)], aktion: 'ablehnen' }, origin)).statusCode,
    ).toBe(400);
    expect((await post(fixture, { ids, aktion: 'unbekannt' }, origin)).statusCode).toBe(400);
    expect((await post(fixture, { aktion: 'ablehnen' }, origin)).statusCode).toBe(400);
    expect(fixture.store.get(ids[0]!)?.status).toBe('offen');
    expect(ids.map((id) => fixture.store.get(id)?.status)).toEqual(['offen', 'offen']);
    expect(publishMock).not.toHaveBeenCalled();
  });

  it('lässt Sammelübernahmen weiterhin nur für freigabefähige Stichwörter zu', async () => {
    const fixture = await setup();
    const ids = fixture.store.recordProposals([
      proposal('stromtarif'),
      proposal('classification_hint', 'hinweis'),
    ]);
    publishMock.mockResolvedValue('b'.repeat(40));
    const origin = { origin: fixture.config.APP_URL };
    const invalid = await post(fixture, { ids, aktion: 'annehmen' }, origin);
    expect(invalid.statusCode).toBe(400);
    expect(publishMock).not.toHaveBeenCalled();
    expect(ids.map((id) => fixture.store.get(id)?.status)).toEqual(['offen', 'offen']);

    const valid = await post(
      fixture,
      { ids: [ids[0]!], aktion: 'annehmen' },
      { origin: fixture.config.APP_URL, ajax: true },
    );
    expect(valid.statusCode).toBe(200);
    expect(valid.json()).toEqual({ ok: true, ids: [ids[0]] });
    expect(publishMock).toHaveBeenCalledTimes(1);
    expect(fixture.store.get(ids[0]!)?.status).toBe('angenommen');
  });
});
