import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type Database from 'better-sqlite3';
import type { AppConfig } from '../config/env.js';
import type { PlanService } from '../data/index.js';
import {
  buildPaperlessValue,
  hasClassificationProfile,
  readDocumentSchema,
  type PaperlessMismatch,
  type PaperlessSchema,
} from './paperless.js';
import { parsePaperlessInput } from './prompt.js';
import { classifyDocument } from './pipeline.js';
import { parsePersonIdentities } from './persons.js';
import { KiClient } from './ki-client.js';
import { collectLearning } from '../learning/collector.js';
import { createClassificationTrace } from './types.js';

const MODEL = 'aktenplan-classifier';
const MAX_BODY_BYTES = 1024 * 1024;
const MAX_OCR_CHARACTERS = 700_000;
const MAX_PARALLEL = 4;
const allowedRequestKeys = new Set([
  'model',
  'messages',
  'temperature',
  'max_tokens',
  'max_completion_tokens',
  'stream',
  'response_format',
]);

interface ChatRequest {
  model?: unknown;
  messages?: unknown;
  temperature?: unknown;
  max_tokens?: unknown;
  max_completion_tokens?: unknown;
  stream?: unknown;
  response_format?: unknown;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function errorBody(
  message: string,
  code: string,
  type = 'invalid_request_error',
  param: string | null = null,
  details: Record<string, unknown> = {},
): Record<string, unknown> {
  // OpenAI-kompatibles Grundformat; `param` trägt den sicheren Feldpfad.
  // Zusätzliche, fest codierte Schlüssel sind für Clients ignorerbar.
  return { error: { message, type, param, code, ...details } };
}

/** Feste deutsche Texte ohne Feldwerte, Enum-Listen oder Modellantworten. */
function mismatchMessage(mismatch: PaperlessMismatch): string {
  switch (mismatch.reason) {
    case 'enum_value_missing':
      return `Das Feld ${mismatch.field} lässt den ermittelten Wert nicht zu.`;
    case 'empty_value_not_allowed':
      return `Das Feld ${mismatch.field} benötigt einen Leerwert, den das Profil nicht zulässt.`;
    case 'empty_date_not_allowed':
      return `Das Feld document_date lässt einen unbekannten Wert nicht zu; das Profil erfordert ein belegtes Datum.`;
    case 'value_altered':
      return `Das Feld ${mismatch.field} darf den ermittelten Wert nicht verändern.`;
    case 'array_size_constraint':
      return `Das Feld ${mismatch.field} verletzt die Anzahlbegrenzung des Profils.`;
    case 'field_type_unsupported':
      return `Das Feld ${mismatch.field} hat einen für die Klassifikation ungeeigneten Typ.`;
    case 'unsupported_schema':
      return `Das Feld ${mismatch.field} verwendet ein nicht unterstütztes Schema.`;
    case 'custom_field_unavailable':
      return 'Das Profil muss das Textfeld Aktenzeichen als Zeichenkette anfordern.';
    case 'required_field_unrepresentable':
      return `Das Feld ${mismatch.field} ist erforderlich, aber nicht darstellbar.`;
    case 'profile_incomplete':
      return 'Das Dokumentprofil muss Titel, Dokumentdatum und das Textfeld Aktenzeichen anfordern.';
  }
}

function authorized(header: string | undefined, expected: string): boolean {
  if (!expected || !header?.startsWith('Bearer ')) return false;
  const supplied = Buffer.from(header.slice(7));
  const expectedDigest = createHash('sha256').update(expected).digest();
  const suppliedDigest = createHash('sha256').update(supplied).digest();
  return (
    timingSafeEqual(expectedDigest, suppliedDigest) &&
    supplied.length === Buffer.byteLength(expected)
  );
}

function messagesOf(value: unknown): { system: string; user: string } | null {
  if (!Array.isArray(value) || value.length !== 2) return null;
  const first: unknown = value[0];
  const second: unknown = value[1];
  if (
    !isRecord(first) ||
    first['role'] !== 'system' ||
    typeof first['content'] !== 'string' ||
    !isRecord(second) ||
    second['role'] !== 'user' ||
    typeof second['content'] !== 'string'
  )
    return null;
  if (first['content'].length > 32_000) return null;
  return { system: first['content'], user: second['content'] };
}

function readSchema(request: ChatRequest): PaperlessSchema | null {
  if (
    !isRecord(request.response_format) ||
    request.response_format['type'] !== 'json_schema' ||
    !isRecord(request.response_format['json_schema'])
  )
    return null;
  const outer = request.response_format['json_schema'];
  if (outer['name'] !== 'document_analysis' || outer['strict'] !== false || !('schema' in outer))
    return null;
  return readDocumentSchema(outer['schema']);
}

function validateRequest(value: unknown): {
  request: ChatRequest;
  messages: { system: string; user: string };
  schema: PaperlessSchema | null;
  test: boolean;
} | null {
  if (!isRecord(value) || Object.keys(value).some((key) => !allowedRequestKeys.has(key)))
    return null;
  const request = value as ChatRequest;
  if (request.model !== MODEL) return null;
  if (request.stream !== undefined && request.stream !== false) return null;
  if (
    request.temperature !== undefined &&
    (typeof request.temperature !== 'number' || request.temperature < 0 || request.temperature > 2)
  )
    return null;
  for (const tokenValue of [request.max_tokens, request.max_completion_tokens])
    if (
      tokenValue !== undefined &&
      (typeof tokenValue !== 'number' ||
        !Number.isInteger(tokenValue) ||
        tokenValue < 1 ||
        tokenValue > 8192)
    )
      return null;
  if (request.max_tokens !== undefined && request.max_completion_tokens !== undefined) return null;
  if (
    request.response_format === undefined &&
    Array.isArray(request.messages) &&
    request.messages.length === 1
  ) {
    const [only] = request.messages as unknown[];
    if (isRecord(only) && only['role'] === 'user' && only['content'] === 'Reply with "OK".')
      return {
        request,
        messages: { system: '', user: 'Reply with "OK".' },
        schema: null,
        test: true,
      };
  }
  const messages = messagesOf(request.messages);
  if (!messages) return null;
  const test = messages.user.trim() === 'Reply with "OK".' && request.response_format === undefined;
  if (test) return { request, messages, schema: null, test };
  const schema = readSchema(request);
  if (!schema || !hasClassificationProfile(schema)) return null;
  return { request, messages, schema, test };
}

function checkRequestSize(body: unknown): boolean {
  try {
    return Buffer.byteLength(JSON.stringify(body), 'utf8') <= MAX_BODY_BYTES;
  } catch {
    return false;
  }
}

export function registerClassifierRoutes(
  app: FastifyInstance,
  config: AppConfig,
  getPlan: () => PlanService | null,
  database?: Database.Database,
): void {
  if (!config.CLASSIFIER_ENABLED) return;
  let active = 0;
  app.get(
    '/v1/models',
    { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } },
    async (request, reply) => {
      if (!authorized(request.headers.authorization, config.CLASSIFIER_TOKEN))
        return reply
          .code(401)
          .header('WWW-Authenticate', 'Bearer')
          .send(
            errorBody('Ungültiger Dienstschlüssel.', 'invalid_api_key', 'authentication_error'),
          );
      return reply
        .header('Cache-Control', 'no-store')
        .send({ object: 'list', data: [{ id: MODEL, object: 'model' }] });
    },
  );
  const chatOptions = {
    bodyLimit: MAX_BODY_BYTES,
    config: { rateLimit: { max: 12, timeWindow: '1 minute' } },
  };
  const handleChat = async (
    request: FastifyRequest<{ Body: ChatRequest }>,
    reply: FastifyReply,
  ): Promise<FastifyReply> => {
    if (!authorized(request.headers.authorization, config.CLASSIFIER_TOKEN))
      return reply
        .code(401)
        .header('WWW-Authenticate', 'Bearer')
        .send(errorBody('Ungültiger Dienstschlüssel.', 'invalid_api_key', 'authentication_error'));
    if (!checkRequestSize(request.body))
      return reply.code(413).send(errorBody('Die Anfrage ist zu groß.', 'request_too_large'));
    if (!isRecord(request.body))
      return reply.code(400).send(errorBody('Die Anfrage ist ungültig.', 'invalid_request'));
    const body = request.body as ChatRequest;
    if (body.stream === true)
      return reply
        .code(400)
        .send(errorBody('Streaming wird nicht unterstützt.', 'unsupported_streaming'));
    if (
      isRecord(request.body) &&
      ('tools' in request.body || 'tool_choice' in request.body || 'functions' in request.body)
    )
      return reply
        .code(400)
        .send(errorBody('Werkzeugaufrufe werden nicht unterstützt.', 'unsupported_feature'));
    if (body.model !== MODEL)
      return reply
        .code(400)
        .send(errorBody('Das angeforderte Modell ist nicht verfügbar.', 'model_not_found'));
    const suppliedSchema = readSchema(body);
    if (suppliedSchema && !hasClassificationProfile(suppliedSchema))
      // Ein generell unbrauchbares Profil ist keine Dienststörung: 503 würde
      // Paperless-AI 4.11.0 die gesamte Warteschlange pausieren.
      return reply
        .code(400)
        .send(
          errorBody(
            'Das Dokumentprofil muss Titel, Dokumentdatum und das Textfeld Aktenzeichen anfordern.',
            'classification_profile_unavailable',
          ),
        );
    if (active >= MAX_PARALLEL)
      return reply
        .code(429)
        .header('Retry-After', '5')
        .send(
          errorBody(
            'Der Klassifikationsdienst ist ausgelastet.',
            'rate_limit_exceeded',
            'rate_limit_error',
          ),
        );
    const validated = validateRequest(request.body);
    if (!validated)
      return reply
        .code(400)
        .send(errorBody('Die Anfrage oder das Dokumentprofil ist ungültig.', 'invalid_request'));
    const requestId =
      typeof request.headers['x-request-id'] === 'string' &&
      request.headers['x-request-id'].length <= 128
        ? request.headers['x-request-id']
        : `chatcmpl-${randomUUID()}`;
    const started = Date.now();
    active += 1;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(new Error('timeout')), 60_000);
    request.raw.once('aborted', () => controller.abort(new Error('client disconnected')));
    const client = new KiClient(
      config.KI_API_KEY,
      config.CLASSIFIER_MODEL,
      config.CLASSIFIER_TEMPERATURE ?? 0,
      config.KI_BASE_URL,
    );
    try {
      if (validated.test) {
        await client.probe(controller.signal);
        const usage = client.usage();
        return reply.header('Cache-Control', 'no-store').send(completion(requestId, usage, 'OK'));
      }
      if (!validated.schema)
        return reply
          .code(400)
          .send(errorBody('Das Dokumentprofil ist ungültig.', 'invalid_request'));
      if (validated.messages.user.length > MAX_OCR_CHARACTERS)
        return reply
          .code(413)
          .send(errorBody('Der Dokumenttext ist zu groß.', 'request_too_large'));
      const input = parsePaperlessInput(validated.messages.user, validated.messages.system);
      if (!input)
        return reply
          .code(400)
          .send(
            errorBody('Das Dokumentformat kann nicht gelesen werden.', 'invalid_document_format'),
          );
      const plan = getPlan();
      if (!plan)
        return reply
          .code(503)
          .send(
            errorBody(
              'Der Aktenplan-Datenstand ist nicht verfügbar.',
              'service_unavailable',
              'server_error',
            ),
          );
      const trace = createClassificationTrace(input, config.CLASSIFIER_MODEL, plan.snapshot.commit);
      const result = await classifyDocument(
        input,
        plan,
        client,
        {
          maxCandidates: config.CLASSIFIER_MAX_CANDIDATES,
          archiveMembers: parseMembers(config.CLASSIFIER_ARCHIVE_MEMBERS),
          aliases: parseAliases(config.CLASSIFIER_ALIASES),
          timeoutMs: 60_000,
          temperature: config.CLASSIFIER_TEMPERATURE ?? 0,
          archiveFamily: config.CLASSIFIER_ARCHIVE_FAMILY ?? '',
          personIdentities: parsePersonIdentities(config.CLASSIFIER_PERSONS),
          familyPersonTag: config.CLASSIFIER_FAMILY_TAG || undefined,
          mode: config.CLASSIFIER_MODE === 'strict' ? 'strict' : 'best-effort',
          fallbackCode: config.CLASSIFIER_FALLBACK_CODE || undefined,
        },
        controller.signal,
        trace,
      );
      if (database && config.CLASSIFIER_LEARNING_ENABLED)
        collectLearning(
          // Learning storage is deliberately best effort and isolated from the response.
          database,
          config,
          plan,
          input,
          result,
          trace,
          {
            documentId:
              typeof request.headers['x-paperless-document-id'] === 'string'
                ? request.headers['x-paperless-document-id']
                : undefined,
          },
        );
      const usage = client.usage();
      if (result.kind === 'review') {
        request.log.info(
          {
            durationMs: Date.now() - started,
            promptTokens: usage.promptTokens,
            completionTokens: usage.completionTokens,
            snapshotCommit: plan.snapshot.commit,
            status: 422,
            decisionMode:
              result.decisionMode ??
              (config.CLASSIFIER_MODE === 'strict' ? 'strict' : 'best-effort'),
            reasonCode: result.reasonCode ?? null,
            ocrRequired: result.reasonCode === 'ocr_unreadable',
            fallbackMissing: result.fallbackMissing === true,
          },
          'Klassifikation zur manuellen Prüfung zurückgestellt',
        );
        return reply.code(422).send(
          errorBody(result.message, result.code, 'classification_error', null, {
            ...(result.decisionMode ? { decisionMode: result.decisionMode } : {}),
            ...(result.reasonCode ? { reasonCode: result.reasonCode } : {}),
            ...(result.reasonCode === 'ocr_unreadable' ? { ocrRequired: true } : {}),
            ...(result.fallbackMissing ? { fallbackMissing: true } : {}),
          }),
        );
      }
      if (result.kind === 'technical_error') {
        request.log.warn(
          { durationMs: Date.now() - started, snapshotCommit: plan.snapshot.commit, status: 503 },
          'Klassifikationsantwort technisch ungültig',
        );
        return reply.code(503).send(errorBody(result.message, result.code, 'server_error'));
      }
      const built = buildPaperlessValue(result, validated.schema);
      if (!built.ok) {
        const mismatch = built.mismatch;
        const diagnosis = {
          requestId,
          snapshotCommit: plan.snapshot.commit,
          errorCode: mismatch.code,
          field: mismatch.field,
          reason: mismatch.reason,
          durationMs: Date.now() - started,
        };
        if (mismatch.scope === 'profile') {
          request.log.warn(
            { ...diagnosis, status: 400 },
            'Dokumentprofil ist für die Klassifikation nicht geeignet',
          );
          return reply
            .code(400)
            .send(
              errorBody(
                mismatchMessage(mismatch),
                mismatch.code,
                'invalid_request_error',
                mismatch.field,
                { reason: mismatch.reason },
              ),
            );
        }
        // Nur das konkrete Dokument ist inkompatibel. 422 bleibt eine
        // Dokumentfehlermeldung, ohne die Anbieter-Warteschlange zu pausieren.
        request.log.warn({ ...diagnosis, status: 422 }, 'Dokumentprofil passt nicht zum Dokument');
        return reply
          .code(422)
          .send(
            errorBody(
              mismatchMessage(mismatch),
              mismatch.code,
              'classification_error',
              mismatch.field,
              { reason: mismatch.reason },
            ),
          );
      }
      const output = built.value;
      request.log.info(
        {
          durationMs: Date.now() - started,
          promptTokens: usage.promptTokens,
          completionTokens: usage.completionTokens,
          candidateCount: result.candidates.length,
          snapshotCommit: result.snapshotCommit,
          dateUncertain: result.dateUncertain,
          decisionMode:
            result.decisionMode ?? (config.CLASSIFIER_MODE === 'strict' ? 'strict' : 'best-effort'),
          fallbackUsed: result.fallback?.used === true,
          fallbackKind: result.fallback?.kind ?? 'none',
          fallbackReason: result.fallback?.reason ?? null,
          ocrQuality: result.ocrQuality ?? 'readable',
          status: 200,
        },
        'Klassifikation abgeschlossen',
      );
      return reply
        .header('Cache-Control', 'no-store')
        .send(completion(requestId, usage, JSON.stringify(output)));
    } catch (error) {
      const message = error instanceof Error ? error.message : '';
      if (controller.signal.aborted)
        return reply
          .code(503)
          .send(
            errorBody(
              'Die Klassifikation dauerte zu lange oder wurde abgebrochen.',
              'service_unavailable',
              'server_error',
            ),
          );
      if (/kontingent/iu.test(message))
        return reply
          .code(429)
          .header('Retry-After', '30')
          .send(
            errorBody(
              'Das Modellkontingent ist vorübergehend ausgeschöpft.',
              'rate_limit_exceeded',
              'rate_limit_error',
            ),
          );
      request.log.warn(
        { durationMs: Date.now() - started, status: 503 },
        'Klassifikationsanbieter nicht verfügbar',
      );
      return reply
        .code(503)
        .send(
          errorBody(
            'Der Klassifikationsanbieter ist vorübergehend nicht verfügbar.',
            'upstream_unavailable',
            'server_error',
          ),
        );
    } finally {
      clearTimeout(timeout);
      active -= 1;
    }
  };
  app.post<{ Body: ChatRequest }>('/v1/chat/completions', chatOptions, handleChat);
}

function completion(
  id: string,
  usage: { promptTokens: number; completionTokens: number },
  content: string,
): Record<string, unknown> {
  return {
    id,
    object: 'chat.completion',
    created: Math.floor(Date.now() / 1000),
    model: MODEL,
    choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }],
    usage: {
      prompt_tokens: usage.promptTokens,
      completion_tokens: usage.completionTokens,
      total_tokens: usage.promptTokens + usage.completionTokens,
    },
  };
}

function parseMembers(raw: string): string[] {
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((item): item is string => typeof item === 'string')
      : [];
  } catch {
    return [];
  }
}

function parseAliases(raw: string): Record<string, string> {
  try {
    const parsed: unknown = JSON.parse(raw);
    return isRecord(parsed)
      ? Object.fromEntries(
          Object.entries(parsed).filter(
            (entry): entry is [string, string] => typeof entry[1] === 'string',
          ),
        )
      : {};
  } catch {
    return {};
  }
}
