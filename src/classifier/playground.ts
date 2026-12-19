import type { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import type Database from 'better-sqlite3';
import { z } from 'zod';
import { isSameOrigin } from '../security/origin.js';
import { getUserSession, type UserSession } from '../security/auth.js';
import { renderLayout } from '../ui/layout.js';
import type { AppConfig } from '../config/env.js';
import type { PlanService } from '../data/index.js';
import { KiClient } from './ki-client.js';
import { classifyDocument } from './pipeline.js';
import { parsePersonIdentities } from './persons.js';
import { createClassificationTrace, type ClassificationTrace } from './types.js';
import { diagnosticMarkdown, sanitizeDiagnosticTrace } from './diagnostics.js';
import { buildLearningProposals } from '../learning/proposals.js';
import type { LearningProposal } from '../learning/types.js';
import type { ClassificationResult } from './types.js';

const MAX_OCR_CHARACTERS = 100_000;
const MAX_PARALLEL = 2;
const inputSchema = z.object({
  content: z.string().min(1).max(MAX_OCR_CHARACTERS),
  fileName: z.string().max(260).nullable().default(null),
  existingTitle: z.string().max(240).nullable().default(null),
  referenceDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/u),
  paperlessInstructions: z.string().max(32_000).default(''),
  expectedCode: z.string().max(40).nullable().default(null),
  expectedDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/u)
    .nullable()
    .default(null),
  expectedCorrespondent: z.string().max(160).nullable().default(null),
  expectedTitle: z.string().max(240).nullable().default(null),
  repetitions: z.number().int().min(1).max(3).default(1),
});
const exportSchema = z.object({
  trace: z.record(z.string(), z.unknown()),
  format: z.enum(['json', 'markdown']),
  includeFacts: z.boolean().default(false),
  confirmed: z.boolean().default(false),
});
const searchSchema = z.object({ query: z.string().trim().min(1).max(200) });
const jsonObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** Optionaler Sollwertvergleich; nicht angegebene Erwartungen bleiben neutral. */
function matchesExpectation(
  result: unknown,
  field: 'code' | 'documentDate' | 'correspondent' | 'title',
  expected: string | null,
): boolean | null {
  if (expected === null) return null;
  return jsonObject(result) && result['kind'] === 'classified' && result[field] === expected;
}

function requireSession(
  request: FastifyRequest,
  reply: FastifyReply,
  database: Database.Database,
  config: AppConfig,
): UserSession | null {
  const user = getUserSession(database, request, config.NODE_ENV === 'production');
  if (user) return user;
  reply.header('Cache-Control', 'no-store').redirect('/login');
  return null;
}
function sameOrigin(request: FastifyRequest, reply: FastifyReply, config: AppConfig): boolean {
  if (isSameOrigin(request.headers, config.APP_URL)) return true;
  reply
    .code(403)
    .header('Cache-Control', 'no-store')
    .send({ fehler: 'Ungültige Herkunft der Anfrage.' });
  return false;
}
function page(content: string, user: UserSession, config: AppConfig): string {
  return renderLayout({
    title: 'Klassifikations-Playground',
    active: 'playground',
    user,
    config,
    content,
    headScripts: '<script type="module" src="/classifier-playground.js"></script>',
  });
}
function playgroundHtml(user: UserSession, config: AppConfig): string {
  return page(
    `<h1>Klassifikations-Playground</h1><p>Untersucht die aktuelle Klassifikationspipeline mit einem nicht gespeicherten Testlauf. Das Ergebnis verändert weder Dokumente noch Aktenplan.</p><div class="alert alert-warning" role="note">Der eingegebene Dokumenttext und die Hinweise werden für diese Analyse an den konfigurierten KI-Anbieter übertragen. Verwende nur Inhalte, die du dort verarbeiten lassen darfst.</div><form id="classifier-form" novalidate><div class="mb-3"><label class="form-label" for="ocr">OCR-Text</label><textarea class="form-control" id="ocr" name="content" rows="10" maxlength="100000" required></textarea><div class="form-text">Maximal 100.000 Zeichen. Der Inhalt bleibt nur für diesen Browserlauf im Arbeitsspeicher.</div></div><div class="mb-3"><label class="form-label" for="file">UTF-8-Textdatei</label><input class="form-control" id="file" type="file" accept=".txt,text/plain"><div class="form-text" id="file-status" aria-live="polite"></div></div><div class="row g-3"><div class="col-12 col-md-6"><label class="form-label" for="filename">Ursprünglicher Dateiname (optional)</label><input class="form-control" id="filename" maxlength="260"></div><div class="col-12 col-md-6"><label class="form-label" for="reference-date">Referenzdatum</label><input class="form-control" id="reference-date" type="date" required></div></div><div class="mt-3 mb-3"><label class="form-label" for="instructions">Paperless-AI-Metadatenhinweise (optional)</label><textarea class="form-control" id="instructions" rows="3" maxlength="32000"></textarea></div><div class="mb-3"><label class="form-label" for="expected">Erwartetes Aktenzeichen (optional)</label><input class="form-control" id="expected" maxlength="40" aria-describedby="expected-results"><div id="expected-results" class="list-group mt-1" role="listbox" aria-label="Aktenplansuche"></div></div><div class="row g-3"><div class="col-12 col-md-4"><label class="form-label" for="expected-date">Erwartetes Dokumentdatum (optional)</label><input class="form-control" id="expected-date" type="date"></div><div class="col-12 col-md-4"><label class="form-label" for="expected-correspondent">Erwarteter Korrespondent (optional)</label><input class="form-control" id="expected-correspondent" maxlength="160"></div><div class="col-12 col-md-4"><label class="form-label" for="expected-title">Erwarteter Titel (optional)</label><input class="form-control" id="expected-title" maxlength="240"></div></div><div class="form-check mb-3"><input class="form-check-input" id="repeat" type="checkbox"><label class="form-check-label" for="repeat">Dreimal sequenziell ausführen</label></div><button class="btn btn-primary" type="submit">Klassifikation ausführen</button><button class="btn btn-outline-secondary ms-2 d-none" id="cancel" type="button">Läufe abbrechen</button><p class="mt-3" role="status" aria-live="polite" id="run-status"></p></form><section id="results" class="mt-4" aria-live="polite"></section>`,
    user,
    config,
  );
}

export function registerPlaygroundRoutes(
  app: FastifyInstance,
  database: Database.Database,
  config: AppConfig,
  getPlan: () => PlanService | null,
): void {
  if (!config.CLASSIFIER_ENABLED) return;
  let active = 0;
  app.get('/classifier-playground.js', async (_request, reply) => {
    return reply
      .header('Cache-Control', 'no-store')
      .type('text/javascript; charset=utf-8')
      .send(await readFile(resolve('public/classifier-playground.js')));
  });
  app.get('/klassifikations-playground', async (request, reply) => {
    const user = requireSession(request, reply, database, config);
    if (!user) return;
    return reply
      .header('Cache-Control', 'no-store')
      .type('text/html; charset=utf-8')
      .send(playgroundHtml(user, config));
  });
  app.post<{ Body: unknown }>(
    '/api/classifier-playground/search',
    { bodyLimit: 8_192 },
    async (request, reply) => {
      if (!requireSession(request, reply, database, config) || !sameOrigin(request, reply, config))
        return;
      const parsed = searchSchema.safeParse(request.body);
      const plan = getPlan();
      if (!parsed.success || !plan)
        return reply
          .code(parsed.success ? 503 : 400)
          .header('Cache-Control', 'no-store')
          .send({ fehler: 'Die Suche ist derzeit nicht verfügbar.' });
      return reply
        .header('Cache-Control', 'no-store')
        .send(
          plan.search
            .search(parsed.data.query, 8)
            .map(({ node, excerpt }) => ({ code: node.code, title: node.title, excerpt })),
        );
    },
  );
  app.post<{ Body: unknown }>(
    '/api/classifier-playground/run',
    {
      bodyLimit: 600_000,
      config: { rateLimit: { max: 8, timeWindow: '1 minute' } },
    },
    async (request, reply) => {
      if (!requireSession(request, reply, database, config) || !sameOrigin(request, reply, config))
        return;
      const parsed = inputSchema.safeParse(request.body);
      if (!parsed.success)
        return reply
          .code(400)
          .header('Cache-Control', 'no-store')
          .send({ fehler: 'Eingabe ungültig oder zu groß.' });
      if (active >= MAX_PARALLEL)
        return reply
          .code(429)
          .header('Retry-After', '5')
          .header('Cache-Control', 'no-store')
          .send({ fehler: 'Der Playground ist ausgelastet.' });
      const plan = getPlan();
      if (!plan)
        return reply
          .code(503)
          .header('Cache-Control', 'no-store')
          .send({ fehler: 'Kein gültiger Aktenplan-Snapshot verfügbar.' });
      active += 1;
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(new Error('timeout')), 60_000);
      reply.raw.once('close', () => {
        if (!reply.raw.writableEnded) controller.abort();
      });
      const resultRuns: Array<{
        trace: ClassificationTrace;
        result: unknown;
        expectedMatch: boolean | null;
        learningProposals: LearningProposal[];
      }> = [];
      try {
        const {
          content,
          fileName,
          existingTitle,
          referenceDate,
          paperlessInstructions,
          expectedCode,
          expectedDate,
          expectedCorrespondent,
          expectedTitle,
          repetitions,
        } = parsed.data;
        const input = {
          content,
          fileName,
          today: referenceDate,
          paperlessInstructions,
          existingTitle,
        };
        for (let index = 0; index < repetitions; index += 1) {
          if (controller.signal.aborted) break;
          const trace = createClassificationTrace(
            input,
            config.CLASSIFIER_MODEL,
            plan.snapshot.commit,
          );
          const client = new KiClient(
            config.KI_API_KEY,
            config.CLASSIFIER_MODEL,
            config.CLASSIFIER_TEMPERATURE ?? 0,
            config.KI_BASE_URL,
          );
          let result: ClassificationResult;
          try {
            result = await classifyDocument(
              input,
              plan,
              client,
              {
                maxCandidates: config.CLASSIFIER_MAX_CANDIDATES,
                archiveMembers: JSON.parse(config.CLASSIFIER_ARCHIVE_MEMBERS) as string[],
                aliases: JSON.parse(config.CLASSIFIER_ALIASES) as Record<string, string>,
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
          } catch {
            result = {
              kind: 'technical_error',
              code: 'classification_error',
              message: trace.error?.message ?? 'Interner Verarbeitungsfehler.',
            };
          }
          const codeMatches = matchesExpectation(result, 'code', expectedCode);
          const learningProposals = buildLearningProposals({
            input,
            result,
            trace,
            snapshot: plan.snapshot,
            origin: 'unbekannt',
            sourceId: null,
            docKey: 'dry-run',
            personNames: parsePersonIdentities(config.CLASSIFIER_PERSONS).flatMap((person) => [
              person.display,
              ...person.names,
            ]),
          });
          resultRuns.push({ trace, result, expectedMatch: codeMatches, learningProposals });
          trace.expected = {
            code: expectedCode,
            matches: codeMatches,
            documentDate: expectedDate,
            documentDateMatches: matchesExpectation(result, 'documentDate', expectedDate),
            correspondent: expectedCorrespondent,
            correspondentMatches: matchesExpectation(
              result,
              'correspondent',
              expectedCorrespondent,
            ),
            title: expectedTitle,
            titleMatches: matchesExpectation(result, 'title', expectedTitle),
          };
        }
        return reply.header('Cache-Control', 'no-store').send({
          runs: resultRuns,
          activeDateRules: plan.snapshot.metadata.dateRules.map((rule) => rule.id),
          classifierMode: config.CLASSIFIER_MODE === 'strict' ? 'strict' : 'best-effort',
          fallbackCode: config.CLASSIFIER_FALLBACK_CODE || null,
        });
      } finally {
        clearTimeout(timeout);
        active -= 1;
      }
    },
  );
  app.post<{ Body: unknown }>(
    '/api/classifier-playground/export',
    { bodyLimit: 2_000_000 },
    async (request, reply) => {
      if (!requireSession(request, reply, database, config) || !sameOrigin(request, reply, config))
        return;
      const parsed = exportSchema.safeParse(request.body);
      if (!parsed.success || (parsed.data.includeFacts && !parsed.data.confirmed))
        return reply
          .code(400)
          .header('Cache-Control', 'no-store')
          .send({ fehler: 'Der erweiterte Export muss ausdrücklich bestätigt werden.' });
      const trace = parsed.data.trace as unknown as ClassificationTrace;
      const safe = sanitizeDiagnosticTrace(trace, { includeFacts: parsed.data.includeFacts });
      if (parsed.data.format === 'json')
        return reply
          .header('Cache-Control', 'no-store')
          .header('Content-Disposition', 'attachment; filename="klassifikationsdiagnose.json"')
          .type('application/json; charset=utf-8')
          .send(JSON.stringify(safe, null, 2));
      return reply
        .header('Cache-Control', 'no-store')
        .header('Content-Disposition', 'attachment; filename="klassifikationsdiagnose.md"')
        .type('text/markdown; charset=utf-8')
        .send(diagnosticMarkdown(safe));
    },
  );
}
