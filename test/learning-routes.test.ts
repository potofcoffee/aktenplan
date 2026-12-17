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
import { createInteractionCsrfToken } from '../src/security/origin.js';
import { LearningStore } from '../src/learning/store.js';
import type { LearningProposal } from '../src/learning/types.js';
import { openDatabase } from '../src/security/database.js';

const publishMock = vi.hoisted(() => vi.fn());
vi.mock('../src/learning/publisher.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/learning/publisher.js')>();
  return { ...actual, publishLearningChange: publishMock };
});

const directories: string[] = [];
afterEach(async () => {
  await Promise.all(
    directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
  publishMock.mockReset();
});

describe('Lernzentrum: geschützte Sammelfreigabe', () => {
  it('übernimmt mehrere offene konfliktfreie Stichwörter mit einem Git-Commit', async () => {
    const directory = await mkdtemp(path.join(tmpdir(), 'aktenplan-learning-routes-'));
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
      CLASSIFIER_LEARNING_ENABLED: true,
      CLASSIFIER_LEARNING_EDITORS: '',
      AKTENPLAN_REPOSITORY_ID: 'synthetic/repository',
      AKTENPLAN_REPOSITORY: '',
    } as AppConfig;
    const plan = {
      snapshot: { commit: 'a'.repeat(40), byCode: new Map([['P31', {}]]) },
    } as unknown as PlanService;
    try {
      await app.register(cookie);
      await app.register(formbody);
      registerLearningRoutes(app, database, config, () => plan);
      await app.ready();
      const store = new LearningStore(database, 'synthetic/repository');
      const proposal = (term: string): LearningProposal => ({
        kind: 'stichwort' as const,
        term,
        normalized: term,
        targetCode: 'P31',
        parentCode: null,
        sources: ['synthetic'],
        rationale: 'Im Dokument belegt.',
        byModel: false,
        inDocument: true,
        independent: true,
      });
      const ids = store.recordProposals([proposal('stromtarif'), proposal('wärmepumpe')]);
      publishMock.mockResolvedValue('b'.repeat(40));
      const response = await app.inject({
        method: 'POST',
        url: '/lernzentrum/sammel-aktion',
        headers: { origin: config.APP_URL, 'content-type': 'application/x-www-form-urlencoded' },
        cookies: { aktenplan_session: token },
        payload: new URLSearchParams([
          ['ids', ids[0]!],
          ['ids', ids[1]!],
        ]).toString(),
      });
      expect(response.statusCode).toBe(303);
      expect(publishMock).toHaveBeenCalledTimes(1);
      expect(publishMock.mock.calls[0]?.[1]).toEqual([
        { kind: 'stichwort', term: 'stromtarif', targetCode: 'P31' },
        { kind: 'stichwort', term: 'wärmepumpe', targetCode: 'P31' },
      ]);
      expect(ids.map((id) => store.get(id)?.status)).toEqual(['angenommen', 'angenommen']);
    } finally {
      await app.close();
      database.close();
    }
  });

  it('akzeptiert Browserformulare auch bei APP_URL mit abschließendem Schrägstrich', async () => {
    const directory = await mkdtemp(path.join(tmpdir(), 'aktenplan-learning-origin-'));
    directories.push(directory);
    const database = await openDatabase(directory);
    const app = Fastify({ logger: false });
    const now = new Date().toISOString();
    const token = 'c'.repeat(43);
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
      APP_URL: 'https://aktenplan.example/',
      CLASSIFIER_LEARNING_ENABLED: true,
      CLASSIFIER_LEARNING_EDITORS: '',
      AKTENPLAN_REPOSITORY_ID: 'synthetic/repository',
      AKTENPLAN_REPOSITORY: '',
    } as AppConfig;
    try {
      await app.register(cookie);
      await app.register(formbody);
      registerLearningRoutes(app, database, config, () => null);
      await app.ready();
      const store = new LearningStore(database, 'synthetic/repository');
      const id = store.recordProposals([
        {
          kind: 'stichwort',
          term: 'stromtarif',
          normalized: 'stromtarif',
          targetCode: 'P31',
          parentCode: null,
          sources: ['synthetic'],
          rationale: 'Im Dokument belegt.',
          byModel: false,
          inDocument: true,
          independent: true,
        },
      ])[0]!;
      const response = await app.inject({
        method: 'POST',
        url: '/lernzentrum/aktion',
        headers: {
          origin: 'https://aktenplan.example',
          'content-type': 'application/x-www-form-urlencoded',
        },
        cookies: { aktenplan_session: token },
        payload: new URLSearchParams([
          ['id', id],
          ['aktion', 'ablehnen'],
        ]).toString(),
      });
      expect(response.statusCode).toBe(303);
      expect(store.get(id)?.status).toBe('abgelehnt');
      const crossSite = await app.inject({
        method: 'POST',
        url: '/lernzentrum/aktion',
        headers: {
          origin: 'https://angreifer.example',
          'content-type': 'application/x-www-form-urlencoded',
        },
        cookies: { aktenplan_session: token },
        payload: new URLSearchParams([
          ['id', id],
          ['aktion', 'wiedereroeffnen'],
        ]).toString(),
      });
      expect(crossSite.statusCode).toBe(403);
      expect(store.get(id)?.status).toBe('abgelehnt');
    } finally {
      await app.close();
      database.close();
    }
  });

  it('akzeptiert Formularaktionen ohne Herkunftsheader mit gültigem CSRF-Token', async () => {
    const directory = await mkdtemp(path.join(tmpdir(), 'aktenplan-learning-csrf-'));
    directories.push(directory);
    const database = await openDatabase(directory);
    const app = Fastify({ logger: false });
    const now = new Date().toISOString();
    const token = 'd'.repeat(43);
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
    try {
      await app.register(cookie);
      await app.register(formbody);
      registerLearningRoutes(app, database, config, () => null);
      await app.ready();
      const store = new LearningStore(database, 'synthetic/repository');
      const id = store.recordProposals([
        {
          kind: 'stichwort',
          term: 'stromtarif',
          normalized: 'stromtarif',
          targetCode: 'P31',
          parentCode: null,
          sources: ['synthetic'],
          rationale: 'Im Dokument belegt.',
          byModel: false,
          inDocument: true,
          independent: true,
        },
      ])[0]!;
      const page = await app.inject({
        method: 'GET',
        url: '/lernzentrum',
        cookies: { aktenplan_session: token },
      });
      const csrf = createInteractionCsrfToken('lernzentrum', 'editor', config.APP_SECRET);
      expect(page.body).toContain(`name="csrf" value="${csrf}"`);
      expect(page.body).toContain('<details class="card app-learning-item" name="lernzentrum">');
      expect(page.body).toContain('<summary class="app-learning-summary card-header">');
      expect(page.body).not.toContain(
        '<details class="card app-learning-item" name="lernzentrum" open',
      );
      const response = await app.inject({
        method: 'POST',
        url: '/lernzentrum/aktion',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        cookies: { aktenplan_session: token },
        payload: new URLSearchParams([
          ['id', id],
          ['aktion', 'ablehnen'],
          ['csrf', csrf],
        ]).toString(),
      });
      expect(response.statusCode).toBe(303);
      expect(store.get(id)?.status).toBe('abgelehnt');
      const invalid = await app.inject({
        method: 'POST',
        url: '/lernzentrum/sammel-aktion',
        cookies: { aktenplan_session: token },
        payload: { ids: [id], csrf: 'falsch' },
      });
      expect(invalid.statusCode).toBe(403);
      const ajax = await app.inject({
        method: 'POST',
        url: '/lernzentrum/aktion',
        headers: { accept: 'application/json' },
        cookies: { aktenplan_session: token },
        payload: { id, aktion: 'wiedereroeffnen', csrf },
      });
      expect(ajax.statusCode).toBe(200);
      expect(ajax.json()).toEqual({ ok: true, id, aktion: 'wiedereroeffnen' });
      expect(ajax.headers['location']).toBeUndefined();
      expect(store.get(id)?.status).toBe('offen');
      expect(page.body).toContain('data-learning-list');
      expect(page.body).toContain('data-learning-status');
      expect(page.body).toContain('data-stat="beobachtungen"');
    } finally {
      await app.close();
      database.close();
    }
  });

  it('verweigert anonyme Sammelaktionen', async () => {
    const directory = await mkdtemp(path.join(tmpdir(), 'aktenplan-learning-auth-'));
    directories.push(directory);
    const database = await openDatabase(directory);
    const app = Fastify({ logger: false });
    const now = new Date().toISOString();
    const token = 'b'.repeat(43);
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
      CLASSIFIER_LEARNING_ENABLED: true,
      CLASSIFIER_LEARNING_EDITORS: '',
      AKTENPLAN_REPOSITORY_ID: 'synthetic/repository',
      AKTENPLAN_REPOSITORY: '',
    } as AppConfig;
    try {
      await app.register(cookie);
      await app.register(formbody);
      registerLearningRoutes(app, database, config, () => null);
      await app.ready();
      const anonymous = await app.inject({
        method: 'POST',
        url: '/lernzentrum/sammel-aktion',
        payload: { ids: ['a'.repeat(32)] },
      });
      expect(anonymous.statusCode).toBe(403);
      const crossSite = await app.inject({
        method: 'POST',
        url: '/lernzentrum/sammel-aktion',
        headers: { origin: 'https://attacker.example' },
        cookies: { aktenplan_session: token },
        payload: { ids: ['a'.repeat(32)] },
      });
      expect(crossSite.statusCode).toBe(403);
      expect(publishMock).not.toHaveBeenCalled();
    } finally {
      await app.close();
      database.close();
    }
  });
});
