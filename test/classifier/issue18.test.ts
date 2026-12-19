import Fastify from 'fastify';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { loadSnapshot } from '../../src/data/loader.js';
import { createPlanService, type PlanService } from '../../src/data/index.js';
import { classifyDocument } from '../../src/classifier/pipeline.js';
import { paperlessValue } from './paperless-value.js';
import { sanitizeDiagnosticTrace } from '../../src/classifier/diagnostics.js';
import { titleFor } from '../../src/classifier/persons.js';
import { registerClassifierRoutes } from '../../src/classifier/routes.js';
import { createClassificationTrace } from '../../src/classifier/types.js';
import { paperlessAi411Schema } from '../fixtures/classifier/paperless-ai-v4.11-schema.js';
import type {
  ClassificationResult,
  ClassifierOptions,
  DocumentDates,
  ModelClient,
} from '../../src/classifier/types.js';
import type { AppConfig } from '../../src/config/env.js';

let plan: PlanService;
beforeAll(async () => {
  plan = createPlanService(
    await loadSnapshot('test/fixtures/classifier-v3', 'issue18-synthetisch'),
  );
});

const options: ClassifierOptions = {
  mode: 'strict',
  maxCandidates: 12,
  archiveMembers: [],
  aliases: {},
  timeoutMs: 60_000,
  temperature: 0,
};

function dates(overrides: Partial<DocumentDates> = {}): DocumentDates {
  return {
    explicitIssueDate: null,
    billingPeriod: null,
    contractStart: null,
    contractEnd: null,
    serviceDate: null,
    deadline: null,
    printDate: null,
    importDate: null,
    masterDataDate: null,
    birthDate: null,
    validThrough: null,
    deliveryDate: null,
    other: [],
    ...overrides,
  };
}

function base(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    mainConcern: 'Ärztlicher Befundbericht',
    searchTerms: ['Arztbrief', 'Befundbericht'],
    documentType: 'Arztbrief',
    preciseDocumentType: 'Ärztlicher Befundbericht',
    language: 'de',
    direction: 'incoming',
    counterparty: null,
    issuer: null,
    recipient: null,
    affectedPersons: [],
    subjects: [],
    issueDate: null,
    referencePeriod: null,
    subject: 'Ärztlicher Befundbericht',
    additionalInformation: [],
    objects: [],
    privateContext: true,
    ambiguous: false,
    events: [],
    abstractTerms: ['Befundbericht'],
    concreteTerms: [],
    documentTypeSynonyms: [],
    suggestedGroups: ['P2'],
    suggestedPositions: [],
    groupRationale: '',
    secondaryInformation: [],
    dates: null,
    jointContext: 'none',
    taxRelevant: null,
    actionRequired: null,
    ...overrides,
  };
}

interface RunResult {
  readonly result: ClassificationResult;
  readonly trace: ReturnType<typeof createClassificationTrace>;
  readonly calls: number;
}

async function run(
  facts: Record<string, unknown>,
  ocr: string,
  code = 'P21.1',
): Promise<RunResult> {
  const input = {
    today: '2026-12-17',
    fileName: 'synthetisch.txt',
    content: ocr,
    paperlessInstructions: '',
  };
  let calls = 0;
  const model: ModelClient = {
    complete(messages) {
      calls += 1;
      if (calls === 1) return Promise.resolve({ content: JSON.stringify(facts) });
      const payload = JSON.parse(messages[1]?.content ?? '{}') as {
        kandidaten?: Array<{ id: string; path: string[] }>;
      };
      const candidate = payload.kandidaten?.find((item) =>
        item.path.some((part) => part.startsWith(`${code} `)),
      );
      return Promise.resolve({
        content: JSON.stringify({
          candidateId: candidate?.id ?? null,
          reason: 'Synthetischer Fall',
        }),
      });
    },
    usage: () => ({ promptTokens: 0, completionTokens: 0 }),
  };
  const trace = createClassificationTrace(input, 'issue18-synthetic', plan.snapshot.commit);
  const result = await classifyDocument(
    input,
    plan,
    model,
    options,
    new AbortController().signal,
    trace,
  );
  expect(calls).toBeLessThanOrEqual(2);
  return { result, trace, calls };
}

function expectUncertain(result: ClassificationResult): asserts result is ClassificationResult & {
  kind: 'classified';
} {
  expect(result.kind).toBe('classified');
  if (result.kind !== 'classified') return;
  expect(result.documentDate).toBe('');
  expect(result.dateUncertain).toBe(true);
  expect(result.facts.issueDate).toBeNull();
  expect(result.title.startsWith(`${result.code} `)).toBe(true);
  expect(result.title).not.toContain('_');
  expect(result.customFields).toEqual([{ field_name: 'Aktenzeichen', value: result.code }]);
  expect(result.tags).toContain('Zuordnung prüfen');
  expect(result.tags).not.toContain('ACL-Freigabe');
}

describe('Issue #18 – Datumsrollen mit OCR-Beleg', () => {
  it('bevorzugt bei einer Domainrechnung das Rechnungsdatum vor dem Leistungsende', async () => {
    const { result, trace } = await run(
      base({
        mainConcern: 'Domainrechnung',
        documentType: 'Rechnung',
        preciseDocumentType: 'Domainrechnung',
        subject: 'Domainrechnung',
        searchTerms: ['Domainrechnung', 'Rechnung'],
        abstractTerms: ['Rechnung'],
        issueDate: '2025-03-15',
        dates: dates({ serviceDate: '2025-03-31' }),
      }),
      'Rechnungsdatum 15.03.2025. Leistungsende 31.03.2025. Synthetische Domainrechnung.',
    );
    expect(result.kind).toBe('classified');
    if (result.kind !== 'classified') return;
    expect(result.documentDate).toBe('2025-03-15');
    expect(result.dateUncertain).toBe(false);
    expect(result.title.startsWith('P21.1_20250315')).toBe(true);
    expect(trace.dates?.selectedRole).toBe('ausstellungsdatum');
    expect(trace.dates?.selectionReason).toContain('Rollenbeleg im OCR-Text');
    expect(trace.dates?.conflicts.join(' ')).not.toContain('31.03.2025');
  });

  it('bevorzugt bei einer Lizenz „Date of issue“ vor „Valid through“', async () => {
    const { result } = await run(
      base({
        mainConcern: 'Softwarelizenz',
        documentType: 'Lizenz',
        subject: 'Softwarelizenz',
        searchTerms: ['Lizenz'],
        issueDate: '2025-06-10',
        dates: dates({ validThrough: '2027-06-09' }),
      }),
      'Date of issue: 10.06.2025. Valid through: 09.06.2027. Synthetische Lizenz.',
    );
    expect(result.kind).toBe('classified');
    if (result.kind !== 'classified') return;
    expect(result.documentDate).toBe('2025-06-10');
    expect(result.title.startsWith('P21.1_20250610')).toBe(true);
  });

  it('bevorzugt bei einem Rundschreiben das Briefdatum vor Einführungstermin und Frist', async () => {
    const { result } = await run(
      base({
        mainConcern: 'Allgemeines Rundschreiben',
        documentType: 'Schreiben',
        subject: 'Allgemeines Rundschreiben',
        searchTerms: ['Rundschreiben'],
        issueDate: '2026-01-05',
        dates: dates({ serviceDate: '2026-02-01', deadline: '2026-03-01' }),
      }),
      'Briefdatum 05.01.2026. Einführungstermin 01.02.2026. Frist 01.03.2026.',
    );
    expect(result.kind).toBe('classified');
    if (result.kind !== 'classified') return;
    expect(result.documentDate).toBe('2026-01-05');
  });

  it('bevorzugt bei einem Bescheid das Bescheiddatum vor dem Versicherungsbeginn', async () => {
    const { result } = await run(
      base({
        mainConcern: 'Leistungsbescheid',
        documentType: 'Bescheid',
        subject: 'Leistungsbescheid',
        searchTerms: ['Bescheid'],
        issueDate: '2026-04-02',
        dates: dates({ contractStart: '2026-05-01' }),
      }),
      'Bescheiddatum 02.04.2026. Versicherungsbeginn 01.05.2026.',
    );
    expect(result.kind).toBe('classified');
    if (result.kind !== 'classified') return;
    expect(result.documentDate).toBe('2026-04-02');
  });

  it('verwirft einen ungültigen Einzelwert und prüft den weiteren Beleg', async () => {
    const { result, trace } = await run(
      base({
        issueDate: '2026-02-30',
        dates: dates({ explicitIssueDate: '2026-11-20' }),
      }),
      'Ausgestellt am 20.11.2026. Synthetischer Befund.',
    );
    expect(result.kind).toBe('classified');
    if (result.kind !== 'classified') return;
    expect(result.documentDate).toBe('2026-11-20');
    expect(result.dateUncertain).toBe(false);
    expect(trace.dates?.discardedCandidates.join(' ')).toContain('ungültiger Kalendertag');
  });

  it('schließt ein historisches ELStAM-Lieferdatum aus und behält die Klassifikation', async () => {
    const { result, trace } = await run(
      base({
        mainConcern: 'Gehaltsmitteilung und Entgeltabrechnung',
        documentType: 'Gehaltsabrechnung',
        subject: 'Gehaltsmitteilung Juni 2026',
        searchTerms: ['Gehaltsmitteilung', 'Entgelt'],
        abstractTerms: ['Gehaltsabrechnung'],
        suggestedGroups: ['P64'],
        referencePeriod: 'Juni 2026',
        dates: dates({ billingPeriod: 'Juni 2026', deliveryDate: '2020-01-01' }),
      }),
      'ELStAM-Lieferdatum 01.01.2020. Abrechnungszeitraum Juni 2026.',
      'P64.4',
    );
    expectUncertain(result);
    expect(result.documentDate).not.toContain('2020');
    expect(trace.dates?.deliveryDate).toBe('2020-01-01');
    expect(trace.dates?.discardedCandidates.join(' ')).not.toContain('2020');
  });
});

describe('Issue #18 – unsicheres Datum erhält die Klassifikation', () => {
  const uncertainCases: ReadonlyArray<readonly [string, Record<string, unknown>, string, string?]> =
    [
      [
        'nur Monat und Jahr',
        base({
          mainConcern: 'Gehaltsmitteilung und Entgeltabrechnung',
          documentType: 'Gehaltsabrechnung',
          subject: 'Gehaltsmitteilung November 2025',
          searchTerms: ['Gehaltsmitteilung', 'Entgelt'],
          abstractTerms: ['Gehaltsabrechnung'],
          suggestedGroups: ['P64'],
          referencePeriod: 'November 2025',
          dates: dates({ billingPeriod: 'November 2025' }),
        }),
        'Abrechnungszeitraum November 2025.',
        'P64.4',
      ],
      ['fehlendes Datum', base(), 'Allgemeines Schreiben ohne Datumsangabe.'],
      [
        'ungültiger Kalendertag',
        base({ issueDate: '2026-02-30', dates: dates() }),
        'Synthetischer Befund mit ungültigem Kalendertag.',
      ],
      [
        'zwei gleichrangige ungeklärte Ausstellungsdaten',
        base({
          issueDate: '2026-01-10',
          dates: dates({ explicitIssueDate: '2026-02-10' }),
        }),
        'Ausstellungsdatum 10.01.2026. Ausstellungsdatum 10.02.2026.',
      ],
    ];

  for (const [name, facts, ocr, code] of uncertainCases) {
    it(`gibt bei ${name} HTTP-200-Ergebnis mit leerem Datum und Prüfhinweis`, async () => {
      const { result, trace } = await run(facts, ocr, code);
      expectUncertain(result);
      expect(trace.dates?.reviewRequired).toBe(true);
      expect(trace.dates?.reviewReason).toBeTruthy();
      expect(trace.selection?.acceptedCode).toBe(result.code);
      expect(trace.validation.find((rule) => rule.id === 'candidates-available')?.passed).toBe(
        true,
      );
      expect(trace.validation.find((rule) => rule.id === 'title-code-consistency')?.passed).toBe(
        true,
      );
    });
  }

  it('behält das fachliche Review bei fehlendem Datum und unklarem Hauptanliegen', async () => {
    const { result, trace } = await run(
      base({ ambiguous: true }),
      'Unklarer Vorgang ohne Datumsangabe.',
    );
    expect(result.kind).toBe('review');
    expect(trace.dates?.selectedDate).toBeNull();
    expect(trace.modelCalls).toHaveLength(1);
  });

  it('behält die akzeptierte Datumswarnung als datensparsame Diagnose', async () => {
    const { trace } = await run(base(), 'Allgemeines Schreiben ohne Datumsangabe.');
    expect(trace.dates?.selectionReason).toContain('Kein belegter Datumswert');
    expect(trace.dates?.discardedCandidates).toEqual([]);
    expect(trace.selection?.rejectionReasons.join(' ')).toContain('Dokumentdatum nicht gesichert');
  });

  it('weist Datumsrolle, Auswahlgrund, verworfene Kandidaten und Prüfbedarf im Export aus', async () => {
    const { trace } = await run(
      base({ issueDate: '2025-11-01' }),
      'Allgemeines Rundschreiben vom November 2025.',
    );
    const safe = sanitizeDiagnosticTrace(trace) as {
      dates: {
        selectedRole: string;
        selectionReason: string;
        discardedCandidates: string[];
        reviewRequired: boolean;
        reviewReason: string | null;
        roleConflicts: string[];
      };
    };
    expect(safe.dates.selectedRole).toBe('fehlt');
    expect(safe.dates.selectionReason).toBeTruthy();
    expect(Array.isArray(safe.dates.discardedCandidates)).toBe(true);
    expect(safe.dates.reviewRequired).toBe(true);
    expect(safe.dates.reviewReason).toBeTruthy();
    expect(safe.dates.roleConflicts.join(' ')).toContain('OCR-Text nicht belegt');
    expect(JSON.stringify(safe)).not.toContain('2025-11-01');
  });
});

describe('Issue #18 – Titelvarianten und Paperless-AI-Vertrag', () => {
  it('bildet beide Titelvarianten bis 128 Zeichen ohne Unterstrich im Unsicherheitsfall', () => {
    const subject =
      'Sehr ausführlicher Betreff über eine umfassende Angelegenheit mit vielen einzelnen Details und weiteren Erläuterungen sowie ergänzenden Unterlagen und Nachweisen';
    const withDate = titleFor('P21.1', '2026-11-20', 'Fischer, Emma', subject);
    const withoutDate = titleFor('P21.1', '', 'Fischer, Emma', subject);
    expect(withDate).toMatch(/^P21\.1_20261120 Fischer, Emma /u);
    expect(withDate.length).toBeLessThanOrEqual(128);
    expect(withoutDate).toMatch(/^P21\.1 Fischer, Emma /u);
    expect(withoutDate).not.toContain('_');
    expect(withoutDate.length).toBeLessThanOrEqual(128);
    expect(withoutDate.slice(-1)).not.toBe(' ');
  });

  it('serialisiert ein unbekanntes Datum ausdrücklich als leeren String ohne created', () => {
    const result = {
      kind: 'classified',
      code: 'P21.1',
      title: 'P21.1 Ärztlicher Befundbericht',
      documentDate: '',
      dateUncertain: true,
      dateReviewReason: 'Ein belegtes Dokumentdatum fehlt; fachliche Prüfung erforderlich.',
      correspondent: null,
      documentType: 'Befundbericht',
      language: 'de',
      tags: ['Zuordnung prüfen'],
      customFields: [{ field_name: 'Aktenzeichen', value: 'P21.1' }],
      events: [],
      facts: {} as ClassificationResult extends { kind: 'classified'; facts: infer F } ? F : never,
      snapshotCommit: 'synthetisch',
      candidates: [],
    } satisfies ClassificationResult;
    const value = paperlessValue(result, paperlessAi411Schema);
    expect(value).not.toBeNull();
    expect(value?.['document_date']).toBe('');
    expect(value).not.toHaveProperty('created');
    expect(value?.['title']).toBe(result.title);

    const withEnum = {
      ...paperlessAi411Schema,
      properties: {
        ...paperlessAi411Schema.properties,
        document_date: { type: 'string', enum: ['', '2026-01-01'] },
      },
    };
    expect(paperlessValue(result, withEnum)?.['document_date']).toBe('');
    const withoutEmpty = {
      ...withEnum,
      properties: {
        ...withEnum.properties,
        document_date: { type: 'string', enum: ['2026-01-01'] },
      },
    };
    expect(paperlessValue(result, withoutEmpty)).toBeNull();
  });
});

describe('Issue #18 – HTTP-Vertrag', () => {
  const token = 'synthetic-issue18-token-with-32-chars';
  const appConfig = (): AppConfig =>
    ({
      CLASSIFIER_ENABLED: true,
      CLASSIFIER_TOKEN: token,
      KI_API_KEY: 'synthetic-ki-key',
      KI_BASE_URL: 'https://api.mistral.ai/v1',
      CLASSIFIER_MODEL: 'mistral-small-latest',
      CLASSIFIER_MAX_CANDIDATES: 12,
      CLASSIFIER_MODE: 'strict',
      CLASSIFIER_ARCHIVE_MEMBERS: '[]',
      CLASSIFIER_ALIASES: '{}',
    }) as AppConfig;

  const body = (schema: Record<string, unknown>): Record<string, unknown> => ({
    model: 'aktenplan-classifier',
    stream: false,
    messages: [
      { role: 'system', content: 'Analysiere das Dokument.' },
      {
        role: 'user',
        content:
          'Today\'s date: 2026-12-17\n\nDocument content:\n"""\nAllgemeines Schreiben ohne Datumsangabe.\n"""',
      },
    ],
    response_format: {
      type: 'json_schema',
      json_schema: { name: 'document_analysis', strict: false, schema },
    },
  });

  const profile = {
    ...paperlessAi411Schema,
    properties: {
      ...paperlessAi411Schema.properties,
      tags: {
        type: 'array',
        items: {
          type: 'string',
          enum: ['dienstlich', 'ACL-Prüfen', 'Zuordnung prüfen', 'ACL-Freigabe'],
        },
        minItems: 0,
        maxItems: 5,
      },
    },
    required: [...paperlessAi411Schema.required, 'tags'],
  };

  const facts = {
    mainConcern: 'Ärztlicher Befundbericht',
    searchTerms: ['Befundbericht'],
    abstractTerms: ['Befundbericht'],
    concreteTerms: [],
    documentType: 'Arztbrief',
    documentTypeSynonyms: [],
    suggestedGroups: ['P2'],
    suggestedPositions: [],
    groupRationale: '',
    secondaryInformation: [],
    preciseDocumentType: 'Ärztlicher Befundbericht',
    jointContext: 'none',
    taxRelevant: null,
    actionRequired: null,
    issuer: null,
    recipient: null,
    affectedPersons: [],
    correspondenceRole: 'none',
    dates: null,
    language: 'de',
    direction: 'incoming',
    counterparty: null,
    subjects: [],
    issueDate: null,
    referencePeriod: null,
    subject: 'Ärztlicher Befundbericht',
    additionalInformation: [],
    objects: [],
    privateContext: true,
    ambiguous: false,
    events: [],
  };

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('antwortet bei unsicherem Datum mit 200, leerem document_date und Prüftag', async () => {
    let index = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(() => {
        index += 1;
        const content =
          index === 1
            ? JSON.stringify(facts)
            : JSON.stringify({ candidateId: 'c1', reason: 'Fachlich' });
        return Promise.resolve(
          new Response(
            JSON.stringify({
              choices: [{ message: { content } }],
              usage: { prompt_tokens: 10, completion_tokens: 5 },
            }),
            { status: 200 },
          ),
        );
      }),
    );
    const app = Fastify({ logger: false });
    registerClassifierRoutes(app, appConfig(), () => plan);
    const response = await app.inject({
      method: 'POST',
      url: '/v1/chat/completions',
      headers: { authorization: `Bearer ${token}` },
      payload: body(profile),
    });
    expect(response.statusCode, response.body).toBe(200);
    const parsed = JSON.parse(response.body) as {
      choices: Array<{ message: { content: string } }>;
    };
    const output = JSON.parse(parsed.choices[0]?.message.content ?? '{}') as Record<
      string,
      unknown
    >;
    expect(output['document_date']).toBe('');
    expect(output['title']).toMatch(/^P21\.1 /u);
    expect(output['tags']).toContain('Zuordnung prüfen');
    expect(output['tags']).not.toContain('ACL-Freigabe');
    expect(output).not.toHaveProperty('created');
    await app.close();
  });

  it('behält HTTP 422 bei fehlendem Datum und unklarem Hauptanliegen', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => {
        const content = JSON.stringify({ ...facts, ambiguous: true });
        return Promise.resolve(
          new Response(
            JSON.stringify({
              choices: [{ message: { content } }],
              usage: { prompt_tokens: 10, completion_tokens: 5 },
            }),
            { status: 200 },
          ),
        );
      }),
    );
    const app = Fastify({ logger: false });
    registerClassifierRoutes(app, appConfig(), () => plan);
    const response = await app.inject({
      method: 'POST',
      url: '/v1/chat/completions',
      headers: { authorization: `Bearer ${token}` },
      payload: body(profile),
    });
    expect(response.statusCode).toBe(422);
    expect((JSON.parse(response.body) as { error: { code: string } }).error.code).toBe(
      'classification_review_required',
    );
    await app.close();
  });

  it('meldet ein Profil ohne leeren document_date-Wert nachvollziehbar', async () => {
    let index = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(() => {
        index += 1;
        const content =
          index === 1
            ? JSON.stringify(facts)
            : JSON.stringify({ candidateId: 'c1', reason: 'Fachlich' });
        return Promise.resolve(
          new Response(
            JSON.stringify({
              choices: [{ message: { content } }],
              usage: { prompt_tokens: 10, completion_tokens: 5 },
            }),
            { status: 200 },
          ),
        );
      }),
    );
    const incompatible = {
      ...paperlessAi411Schema,
      properties: {
        ...paperlessAi411Schema.properties,
        document_date: { type: 'string', enum: ['2026-01-01'] },
      },
    };
    const app = Fastify({ logger: false });
    registerClassifierRoutes(app, appConfig(), () => plan);
    const response = await app.inject({
      method: 'POST',
      url: '/v1/chat/completions',
      headers: { authorization: `Bearer ${token}` },
      payload: body(incompatible),
    });
    expect(response.statusCode).toBe(422);
    const error = (
      JSON.parse(response.body) as {
        error: { code: string; param: string; reason: string };
      }
    ).error;
    expect(error.code).toBe('classification_profile_mismatch');
    expect(error.param).toBe('document_date');
    expect(error.reason).toBe('empty_date_not_allowed');
    await app.close();
  });
});
