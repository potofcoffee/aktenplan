import Fastify from 'fastify';
import rateLimit from '@fastify/rate-limit';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { loadSnapshot } from '../../src/data/loader.js';
import { createPlanService, type PlanService } from '../../src/data/index.js';
import { registerClassifierRoutes } from '../../src/classifier/routes.js';
import type { AppConfig } from '../../src/config/env.js';
import { paperlessAi411Schema } from '../fixtures/classifier/paperless-ai-v4.11-schema.js';

const token = 'synthetic-classifier-token-with-32-characters';
let plan: PlanService;
beforeAll(async () => {
  plan = createPlanService(await loadSnapshot('test/fixtures/classifier', 'synthetic-commit'));
});
afterEach(() => {
  vi.unstubAllGlobals();
});

const appConfig = (enabled: boolean, overrides: Record<string, unknown> = {}): AppConfig =>
  ({
    CLASSIFIER_ENABLED: enabled,
    CLASSIFIER_TOKEN: enabled ? token : '',
    MISTRAL_API_KEY: enabled ? 'synthetic-mistral-key' : '',
    CLASSIFIER_MODEL: 'mistral-small-latest',
    CLASSIFIER_MAX_CANDIDATES: 12,
    CLASSIFIER_ARCHIVE_MEMBERS: '["Erika Muster"]',
    CLASSIFIER_ALIASES: '{"Erika Muster":"Muster, Erika"}',
    ...overrides,
  }) as AppConfig;

function authorization(value = token): { authorization: string } {
  return { authorization: `Bearer ${value}` };
}

interface TestCompletion {
  readonly choices?: readonly { readonly message: { readonly content: string } }[];
  readonly usage?: { readonly total_tokens: number };
  readonly error?: { readonly code: string };
}

function responseBody(response: { readonly body: string }): TestCompletion {
  const parsed = JSON.parse(response.body) as unknown;
  if (typeof parsed !== 'object' || parsed === null) throw new Error('Ungültige Testantwort');
  const body = parsed as Record<string, unknown>;
  const choices = Array.isArray(body['choices']) ? (body['choices'] as unknown[]) : [];
  const choice: unknown = choices[0];
  const message =
    typeof choice === 'object' && choice !== null
      ? (choice as Record<string, unknown>)['message']
      : undefined;
  const content =
    typeof message === 'object' && message !== null
      ? (message as Record<string, unknown>)['content']
      : undefined;
  const usage =
    typeof body['usage'] === 'object' && body['usage'] !== null
      ? (body['usage'] as Record<string, unknown>)['total_tokens']
      : undefined;
  const error =
    typeof body['error'] === 'object' && body['error'] !== null
      ? (body['error'] as Record<string, unknown>)['code']
      : undefined;
  return {
    ...(typeof content === 'string' ? { choices: [{ message: { content } }] } : {}),
    ...(typeof usage === 'number' ? { usage: { total_tokens: usage } } : {}),
    ...(typeof error === 'string' ? { error: { code: error } } : {}),
  };
}

const contract = paperlessAi411Schema;

// Synthetisches Profil mit aktivierten Tags; Kleinbuchstaben prüfen die
// Schema-Schreibweise, ACL-Freigabe muss trotz Enum ausgeschlossen bleiben.
const tagsContract = {
  ...contract,
  properties: {
    ...contract.properties,
    tags: {
      type: 'array',
      items: {
        type: 'string',
        enum: ['dienstlich', 'person-emma', 'ACL-Emma', 'ACL-Freigabe'],
      },
    },
  },
  required: [...contract.required, 'tags'],
} as const;

const chatBody = {
  model: 'aktenplan-classifier',
  stream: false,
  max_tokens: 2048,
  messages: [
    { role: 'system', content: 'Analysiere Dokument und beachte Schemafelder.' },
    {
      role: 'user',
      content:
        'Today\'s date: 2026-07-30\nOriginal file name: scan-20260730.pdf\n\nDocument content:\n"""\nGehaltsmitteilung Juni 2026. Ausgestellt am 01.06.2026 für Erika Muster.\n"""',
    },
  ],
  response_format: {
    type: 'json_schema',
    json_schema: { name: 'document_analysis', strict: false, schema: contract },
  },
};

const classifierFacts = {
  mainConcern: 'Gehaltsmitteilung und Entgeltabrechnung',
  searchTerms: ['Gehaltsmitteilung', 'Entgelt'],
  documentType: 'Gehaltsmitteilung',
  language: 'de',
  direction: 'incoming',
  counterparty: 'Beispielwerk',
  subjects: ['Erika Muster'],
  issueDate: '2026-06-01',
  referencePeriod: 'Juni 2026',
  subject: 'Gehaltsmitteilung Juni 2026',
  additionalInformation: ['Versicherungsabzüge'],
  objects: [],
  privateContext: false,
  ambiguous: false,
  events: [],
};

function stubMistral(facts: Record<string, unknown> = classifierFacts): ReturnType<typeof vi.fn> {
  const replies = [facts, { candidateId: 'c1', reason: 'Entgeltabrechnung' }];
  let index = 0;
  const fetchMock = vi.fn(() =>
    Promise.resolve(
      new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content:
                  index === 0 ? JSON.stringify(replies[index++]) : JSON.stringify(replies[index++]),
              },
            },
          ],
          usage: { prompt_tokens: 100, completion_tokens: 50 },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
    ),
  );
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

describe('OpenAI-kompatible Klassifikationsrouten', () => {
  it('registriert bei Deaktivierung keine Routen', async () => {
    const app = Fastify({ logger: false });
    registerClassifierRoutes(app, appConfig(false), () => plan);
    const response = await app.inject('/v1/models');
    expect(response.statusCode).toBe(404);
    await app.close();
  });

  it('verlangt ein eigenes Token vor jeder Modellanfrage', async () => {
    const fetchMock = stubMistral();
    const app = Fastify({ logger: false });
    registerClassifierRoutes(app, appConfig(true), () => plan);
    const response = await app.inject({
      method: 'POST',
      url: '/v1/chat/completions',
      payload: chatBody,
    });
    expect(response.statusCode).toBe(401);
    expect(fetchMock).not.toHaveBeenCalled();
    await app.close();
  });

  it('trennt das Produktivtoken vom normalen Klassifikationsendpunkt', async () => {
    const sourceToken = 'synthetic-learning-source-token-with-32-chars';
    stubMistral();
    const app = Fastify({ logger: false });
    registerClassifierRoutes(
      app,
      appConfig(true, {
        CLASSIFIER_LEARNING_SOURCE_TOKEN: sourceToken,
      }),
      () => plan,
    );
    const testTokenAtProductiveRoute = await app.inject({
      method: 'POST',
      url: '/v1/learning/chat/completions',
      headers: authorization(),
      payload: chatBody,
    });
    expect(testTokenAtProductiveRoute.statusCode).toBe(401);
    const productTokenAtTestRoute = await app.inject({
      method: 'POST',
      url: '/v1/chat/completions',
      headers: authorization(sourceToken),
      payload: chatBody,
    });
    expect(productTokenAtTestRoute.statusCode).toBe(401);
    const modelList = await app.inject({ url: '/v1/models', headers: authorization(sourceToken) });
    expect(modelList.statusCode).toBe(200);
    const connectionTest = await app.inject({
      method: 'POST',
      url: '/v1/learning/chat/completions',
      headers: authorization(sourceToken),
      payload: {
        model: 'aktenplan-classifier',
        max_tokens: 16,
        messages: [{ role: 'user', content: 'Reply with "OK".' }],
      },
    });
    expect(connectionTest.statusCode).toBe(200);
    await app.close();
  });

  it('liefert Modellsuche und bestätigt den separaten Verbindungstest ohne Klassifikation', async () => {
    const fetchMock = vi.fn(() =>
      Promise.resolve(
        new Response(
          JSON.stringify({
            choices: [{ message: { content: 'OK' } }],
            usage: { prompt_tokens: 4, completion_tokens: 2 },
          }),
          { status: 200 },
        ),
      ),
    );
    vi.stubGlobal('fetch', fetchMock);
    const app = Fastify({ logger: false });
    registerClassifierRoutes(app, appConfig(true), () => plan);
    const models = await app.inject({ url: '/v1/models', headers: authorization() });
    expect(models.json()).toEqual({
      object: 'list',
      data: [{ id: 'aktenplan-classifier', object: 'model' }],
    });
    const connection = await app.inject({
      method: 'POST',
      url: '/v1/chat/completions',
      headers: authorization(),
      payload: {
        model: 'aktenplan-classifier',
        max_tokens: 16,
        messages: [{ role: 'user', content: 'Reply with "OK".' }],
      },
    });
    expect(connection.statusCode).toBe(200);
    expect(responseBody(connection).choices?.[0]?.message.content).toBe('OK');
    expect(responseBody(connection).usage?.total_tokens).toBe(6);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await app.close();
  });

  it('klassifiziert über Fastify und summiert beide Modellaufrufe', async () => {
    stubMistral();
    const app = Fastify({ logger: false });
    const getPlan = vi.fn(() => plan);
    registerClassifierRoutes(app, appConfig(true), getPlan);
    const response = await app.inject({
      method: 'POST',
      url: '/v1/chat/completions',
      headers: authorization(),
      payload: chatBody,
    });
    expect(response.statusCode).toBe(200);
    const envelope = response.json<{
      object: string;
      model: string;
      choices: Array<{ message: { role: string; content: string }; finish_reason: string }>;
      usage: { prompt_tokens: number; completion_tokens: number; total_tokens: number };
    }>();
    expect(envelope.object).toBe('chat.completion');
    expect(envelope.model).toBe('aktenplan-classifier');
    expect(envelope.choices[0]?.message.role).toBe('assistant');
    expect(envelope.choices[0]?.finish_reason).toBe('stop');
    expect(envelope.choices[0]?.message.content).toBeTypeOf('string');
    const content = JSON.parse(envelope.choices[0]?.message.content ?? '{}') as Record<
      string,
      unknown
    >;
    expect(content).toEqual({
      title: 'P64.4_20260601 Muster, Erika Gehaltsmitteilung Juni 2026',
      document_date: '2026-06-01',
      language: 'de',
      custom_fields: [{ field_name: 'Aktenzeichen', value: 'P64.4' }],
    });
    expect(envelope.usage).toEqual({
      prompt_tokens: 200,
      completion_tokens: 100,
      total_tokens: 300,
    });
    expect(getPlan).toHaveBeenCalledTimes(1);
    await app.close();
  });

  it('liefert fachlichen Tag, Personen-Tag und genau einen ACL-Vorschlag in der OpenAI-Antwort', async () => {
    stubMistral({
      ...classifierFacts,
      documentType: 'Gehaltsabrechnung',
      affectedPersons: ['Emma Muster'],
      jointContext: 'none',
    });
    const app = Fastify({ logger: false });
    registerClassifierRoutes(
      app,
      appConfig(true, {
        CLASSIFIER_PERSONS: JSON.stringify([
          {
            id: 'emma',
            tag: 'Person-Emma',
            display: 'Muster, Emma',
            names: ['Emma Muster'],
            aclTag: 'ACL-Emma',
          },
        ]),
        CLASSIFIER_FAMILY_TAG: 'Person-Familie',
      }),
      () => plan,
    );
    const response = await app.inject({
      method: 'POST',
      url: '/v1/chat/completions',
      headers: authorization(),
      payload: {
        ...chatBody,
        response_format: {
          type: 'json_schema',
          json_schema: { name: 'document_analysis', strict: false, schema: tagsContract },
        },
      },
    });
    expect(response.statusCode).toBe(200);
    const envelope = response.json<{ choices: Array<{ message: { content: string } }> }>();
    const content = JSON.parse(envelope.choices[0]?.message.content ?? '{}') as Record<
      string,
      unknown
    >;
    expect(content['tags']).toEqual(['dienstlich', 'person-emma', 'ACL-Emma']);
    expect(content['custom_fields']).toEqual([{ field_name: 'Aktenzeichen', value: 'P64.4' }]);
    const tags = content['tags'] as string[];
    expect(tags.filter((tag) => tag.toLocaleLowerCase('de').startsWith('acl-'))).toHaveLength(1);
    expect(
      tags.some(
        (tag) => tag.toLocaleLowerCase('de').replace(/[^\p{L}\p{N}]/gu, '') === 'aclfreigabe',
      ),
    ).toBe(false);
    await app.close();
  });

  it('weist unbekannte Modelle, Streaming und unpassende Funktionen ausdrücklich zurück', async () => {
    const fetchMock = stubMistral();
    const app = Fastify({ logger: false });
    registerClassifierRoutes(app, appConfig(true), () => plan);
    for (const payload of [
      { ...chatBody, model: 'fremdes-modell' },
      { ...chatBody, stream: true },
      { ...chatBody, tools: [{ type: 'function' }] },
    ]) {
      const response = await app.inject({
        method: 'POST',
        url: '/v1/chat/completions',
        headers: authorization(),
        payload,
      });
      expect(response.statusCode).toBe(400);
      expect(responseBody(response).error?.code).toBeDefined();
    }
    expect(fetchMock).not.toHaveBeenCalled();
    await app.close();
  });

  it('lehnt ein fehlendes Profil vor jedem Modellaufruf verständlich ab', async () => {
    const fetchMock = stubMistral();
    const app = Fastify({ logger: false });
    registerClassifierRoutes(app, appConfig(true), () => plan);
    const response = await app.inject({
      method: 'POST',
      url: '/v1/chat/completions',
      headers: authorization(),
      payload: {
        ...chatBody,
        response_format: {
          type: 'json_schema',
          json_schema: {
            name: 'document_analysis',
            strict: false,
            schema: {
              type: 'object',
              required: ['title', 'document_date'],
              properties: { title: { type: 'string' }, document_date: { type: 'string' } },
            },
          },
        },
      },
    });
    expect(response.statusCode).toBe(503);
    expect(responseBody(response).error?.code).toBe('classification_profile_unavailable');
    expect(fetchMock).not.toHaveBeenCalled();
    await app.close();
  });

  it('begrenzt OCR-Größe vor dem Modellaufruf', async () => {
    const fetchMock = stubMistral();
    const app = Fastify({ logger: false });
    registerClassifierRoutes(app, appConfig(true), () => plan);
    const messages = [...chatBody.messages];
    messages[1] = {
      role: 'user',
      content: `Today\'s date: 2026-07-30\n\nDocument content:\n"""\n${'x'.repeat(700_001)}\n"""`,
    };
    const response = await app.inject({
      method: 'POST',
      url: '/v1/chat/completions',
      headers: authorization(),
      payload: { ...chatBody, messages },
    });
    expect(response.statusCode).toBe(413);
    expect(fetchMock).not.toHaveBeenCalled();
    await app.close();
  });

  it('verwendet 422 ohne Erfolgsantwort bei fachlichem Prüfbedarf', async () => {
    const fetchMock = vi.fn(() =>
      Promise.resolve(
        new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    mainConcern: 'Unklar',
                    searchTerms: [],
                    documentType: 'Schreiben',
                    language: 'unknown',
                    direction: 'unknown',
                    counterparty: null,
                    subjects: [],
                    issueDate: '2026-06-01',
                    referencePeriod: null,
                    subject: 'Schreiben',
                    additionalInformation: [],
                    objects: [],
                    privateContext: false,
                    ambiguous: true,
                    events: [],
                  }),
                },
              },
            ],
            usage: { prompt_tokens: 10, completion_tokens: 5 },
          }),
          { status: 200 },
        ),
      ),
    );
    vi.stubGlobal('fetch', fetchMock);
    const app = Fastify({ logger: false });
    registerClassifierRoutes(app, appConfig(true), () => plan);
    const response = await app.inject({
      method: 'POST',
      url: '/v1/chat/completions',
      headers: authorization(),
      payload: chatBody,
    });
    expect(response.statusCode).toBe(422);
    expect(responseBody(response).error?.code).toBe('classification_review_required');
    expect(responseBody(response).choices).toBeUndefined();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await app.close();
  });

  it('begrenzt wiederholte Chat-Anfragen mit HTTP 429', async () => {
    const app = Fastify({ logger: false });
    await app.register(rateLimit, { global: false });
    registerClassifierRoutes(app, appConfig(true), () => plan);
    const responses = [];
    for (let index = 0; index < 13; index += 1) {
      responses.push(
        await app.inject({
          method: 'POST',
          url: '/v1/chat/completions',
          headers: authorization(),
          payload: { ...chatBody, stream: true },
        }),
      );
    }
    expect(responses[11]?.statusCode).toBe(400);
    expect(responses[12]?.statusCode).toBe(429);
    expect(responses[12]?.headers['retry-after']).toBeDefined();
    await app.close();
  });

  it('liefert 503 ohne gültigen aktiven Snapshot', async () => {
    const fetchMock = stubMistral();
    const app = Fastify({ logger: false });
    registerClassifierRoutes(app, appConfig(true), () => null);
    const response = await app.inject({
      method: 'POST',
      url: '/v1/chat/completions',
      headers: authorization(),
      payload: chatBody,
    });
    expect(response.statusCode).toBe(503);
    expect(fetchMock).not.toHaveBeenCalled();
    await app.close();
  });
});
