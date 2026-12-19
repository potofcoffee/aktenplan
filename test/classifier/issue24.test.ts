import Fastify from 'fastify';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createPlanService, type PlanService } from '../../src/data/index.js';
import { loadSnapshot } from '../../src/data/loader.js';
import { classifyDocument } from '../../src/classifier/pipeline.js';

import { deriveTags, type TagProposal } from '../../src/classifier/tags.js';
import { resolveDocumentType } from '../../src/classifier/metadata.js';
import { registerClassifierRoutes } from '../../src/classifier/routes.js';
import { sanitizeDiagnosticTrace } from '../../src/classifier/diagnostics.js';
import { paperlessValue } from './paperless-value.js';
import { paperlessAi411Schema } from '../fixtures/classifier/paperless-ai-v4.11-schema.js';
import {
  createClassificationTrace,
  type ClassificationResult,
  type ClassifierOptions,
  type DateDiagnostics,
  type DocumentDates,
  type ModelClient,
} from '../../src/classifier/types.js';
import type { AppConfig } from '../../src/config/env.js';

let plan: PlanService;
beforeAll(async () => {
  plan = createPlanService(
    await loadSnapshot('test/fixtures/classifier-issue24', 'issue24-synthetisch'),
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
const issuer = 'Evangelische Landeskirche in Württemberg';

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

interface SalaryOverrides {
  readonly month?: string;
  readonly year?: string;
  readonly referencePeriod?: string | null;
  readonly issueDate?: string | null;
  readonly billingPeriod?: string | null;
  readonly issuer?: string | null;
  readonly deliveryDate?: string | null;
  readonly birthDate?: string | null;
  readonly contractStart?: string | null;
}

function salaryFacts(overrides: SalaryOverrides = {}): Record<string, unknown> {
  const month = overrides.month ?? 'Juni';
  const year = overrides.year ?? '2025';
  const period =
    overrides.referencePeriod === undefined ? `${month} ${year}` : overrides.referencePeriod;
  return {
    mainConcern: 'Monatliche Gehaltsmitteilung',
    searchTerms: ['Gehaltsabrechnung', 'Gehaltsmitteilung'],
    documentType: 'Gehaltsabrechnung',
    preciseDocumentType: 'Gehaltsmitteilung',
    language: 'de',
    direction: 'incoming',
    counterparty: null,
    issuer: overrides.issuer === undefined ? issuer : overrides.issuer,
    recipient: null,
    affectedPersons: [],
    subjects: [],
    issueDate: overrides.issueDate ?? null,
    referencePeriod: period,
    subject: `Gehaltsmitteilung ${month} ${year}`,
    additionalInformation: [],
    objects: [],
    privateContext: true,
    ambiguous: false,
    events: [],
    abstractTerms: ['Gehaltsabrechnung'],
    concreteTerms: [],
    documentTypeSynonyms: [],
    suggestedGroups: ['P64'],
    suggestedPositions: ['P64.4'],
    groupRationale: '',
    secondaryInformation: [],
    dates: dates({
      billingPeriod: overrides.billingPeriod === undefined ? period : overrides.billingPeriod,
      deliveryDate: overrides.deliveryDate ?? null,
      birthDate: overrides.birthDate ?? null,
      contractStart: overrides.contractStart ?? null,
    }),
    jointContext: 'none',
    taxRelevant: null,
    actionRequired: null,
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
  code = 'P64.4',
  today = '2026-12-17',
): Promise<RunResult> {
  const input = { today, fileName: 'synthetisch.txt', content: ocr, paperlessInstructions: '' };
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
        content: JSON.stringify({ candidateId: candidate?.id ?? null, reason: 'Synthetisch' }),
      });
    },
    usage: () => ({ promptTokens: 0, completionTokens: 0 }),
  };
  const trace = createClassificationTrace(input, 'issue24-synthetic', plan.snapshot.commit);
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

function expectClassified(result: ClassificationResult): asserts result is ClassificationResult & {
  kind: 'classified';
} {
  expect(result.kind, JSON.stringify(result)).toBe('classified');
}

function expectDates(trace: RunResult['trace']): DateDiagnostics {
  expect(trace.dates).not.toBeNull();
  return trace.dates as DateDiagnostics;
}

describe('Issue #24 – Abrechnungsmonat aus OCR-Beleg', () => {
  it('findet den Hauptmonat trotz Zeilenwechsel und Abrechnungsnummer ohne Modellperiode', async () => {
    const facts = salaryFacts({ referencePeriod: null, billingPeriod: null });
    const ocr =
      'Gehaltsmitteilung\n123 456 000\nfür Juni 2025\nGilt-ab 27.04.2025.\nEvangelische Landeskirche in Württemberg.';
    const { result, trace } = await run(facts, ocr);
    expectClassified(result);
    expect(result.documentDate).toBe('2025-06-01');
    expect(result.dateUncertain).toBe(false);
    expect(result.title.startsWith('P64.4_20250601')).toBe(true);
    expect(result.issueDateSource).toBe('abgeleitet:abrechnungsmonat');
    const diagnostics = expectDates(trace);
    expect(diagnostics.ruleId).toBe('elkw-gehaltsabrechnung');
    expect(diagnostics.ruleApplied).toBe(true);
    expect(diagnostics.billingMonth).toBe('2025-06');
    expect(diagnostics.ruleReason).toContain('angewendet');
    expect(diagnostics.reviewRequired).toBe(false);
  });

  it('bleibt ohne gesicherten Monat datumsfrei und begründet die Ablehnung', async () => {
    const facts = salaryFacts({ referencePeriod: null, billingPeriod: null });
    const { result, trace } = await run(
      facts,
      'Gehaltsmitteilung ohne erkennbaren Monat. Gilt-ab 27.04.2025.',
    );
    expectClassified(result);
    expect(result.documentDate).toBe('');
    expect(result.dateUncertain).toBe(true);
    expect(result.title.startsWith('P64.4 ')).toBe(true);
    expect(result.title).not.toContain('_');
    const diagnostics = expectDates(trace);
    expect(diagnostics.ruleApplied).toBe(false);
    expect(diagnostics.ruleReason).toContain('Kein eindeutiger Abrechnungsmonat');
  });

  it('lässt ein als Ausstellungsdatum ausgegebenes Gilt-ab-Datum nicht gewinnen', async () => {
    const facts = salaryFacts({
      issueDate: '2025-04-27',
      referencePeriod: null,
      billingPeriod: null,
    });
    const { result, trace } = await run(
      facts,
      'Gehaltsmitteilung 123 456 000 für Juni 2025. Gilt-ab 27.04.2025.',
    );
    expectClassified(result);
    expect(result.documentDate).toBe('2025-06-01');
    expect(result.documentDate).not.toBe('2025-04-27');
    const diagnostics = expectDates(trace);
    expect(diagnostics.discardedCandidates.join(' ')).toContain('andere Rolle');
    expect(diagnostics.ruleApplied).toBe(true);
  });

  it('schließt Eintritt und Geburtsdatum aus und behält ein belegtes Ausstellungsdatum', async () => {
    const facts = salaryFacts({
      issueDate: '2025-06-10',
      birthDate: '1980-01-02',
      contractStart: '2020-01-01',
    });
    const { result, trace } = await run(
      facts,
      'Eintrittsdatum 01.01.2020. Geburtsdatum 02.01.1980. Ausgestellt am 10.06.2025. Abrechnungszeitraum Juni 2025.',
    );
    expectClassified(result);
    expect(result.documentDate).toBe('2025-06-10');
    expect(result.issueDateSource).toBe('explizit');
    expect(expectDates(trace).selectedRole).toBe('ausstellungsdatum');
    expect(expectDates(trace).ruleApplied).toBe(false);
  });

  it('grenzt Rückrechnungen vom Hauptabrechnungsmonat ab', async () => {
    const { result, trace } = await run(
      salaryFacts(),
      'Gehaltsmitteilung für Juni 2025. Rückrechnung für März 2025. Abrechnungszeitraum Juni 2025.',
    );
    expectClassified(result);
    expect(result.documentDate).toBe('2025-06-01');
    expect(expectDates(trace).billingMonth).toBe('2025-06');
  });

  it('trennt den Aussteller von Adresszusätzen vor dem Aliasabgleich', async () => {
    const facts = salaryFacts({
      issuer: `${issuer}\nAbteilung Personal\nRotebühlplatz 41\n70178 Stuttgart`,
      referencePeriod: null,
      billingPeriod: null,
    });
    const { result, trace } = await run(
      facts,
      'Gehaltsmitteilung für Juni 2025. Evangelische Landeskirche in Württemberg.',
    );
    expectClassified(result);
    expect(result.documentDate, expectDates(trace).ruleReason ?? '').toBe('2025-06-01');
    expect(expectDates(trace).ruleApplied).toBe(true);
  });

  it('wendet keine Regel für einen nicht konfigurierten Aussteller an', async () => {
    const { result, trace } = await run(
      salaryFacts({ issuer: 'Andere Gesellschaft', referencePeriod: null, billingPeriod: null }),
      'Gehaltsmitteilung für Juni 2025. Andere Gesellschaft.',
    );
    expectClassified(result);
    expect(result.documentDate).toBe('');
    expect(expectDates(trace).ruleReason).toContain('Keine Regel');
  });

  it('liefert Datum und Titel im Paperless-AI-Vertrag', async () => {
    const { result } = await run(
      salaryFacts({ referencePeriod: null, billingPeriod: null }),
      'Gehaltsmitteilung 123 456 000 für Juni 2025.',
    );
    expectClassified(result);
    const value = paperlessValue(result, paperlessAi411Schema);
    expect(value?.['document_date']).toBe('2025-06-01');
    expect(value?.['title']).toContain('P64.4_20250601');
  });

  it('zeigt die Regelbegründung datensparsam im Diagnoseexport', async () => {
    const { trace } = await run(
      salaryFacts({ referencePeriod: null, billingPeriod: null }),
      'Gehaltsmitteilung 123 456 000 für Juni 2025.',
    );
    const exported = sanitizeDiagnosticTrace(trace, { includeFacts: true }) as {
      dates: { ruleApplied: boolean; ruleReason: string; billingMonth: string };
    };
    expect(exported.dates.ruleApplied).toBe(true);
    expect(exported.dates.ruleReason).toContain('angewendet');
    expect(exported.dates.billingMonth).toBe('[Datum]');
    expect(JSON.stringify(exported.dates)).not.toContain('2025-06');
  });
});

describe('Issue #24 – unleserliche und rollenwidrige Angaben', () => {
  it('löst bei praktisch unleserlichem OCR ohne Funktionsbeleg Review aus', async () => {
    const { result, trace } = await run(
      salaryFacts({ issueDate: '2025-06-01' }),
      'xxxx xxxx ???? unleserlich ####',
    );
    expect(result.kind).toBe('review');
    expect(trace.validation.find((rule) => rule.id === 'ocr-function-evidence')?.passed).toBe(
      false,
    );
    expect(trace.modelCalls).toHaveLength(1);
  });

  it('erkennt die Dokumentfunktion bei leserlichem Text trotz Rauschen', async () => {
    const { result } = await run(
      salaryFacts(),
      'Gehaltsmitteilung für Juni 2025. Einige Stellen sind unleserlich.',
    );
    expectClassified(result);
    expect(result.documentDate).toBe('2025-06-01');
  });

  it('speichert einen Platzhalter nicht als Korrespondenten', async () => {
    const facts = salaryFacts({ issuer: 'Arbeitgeber' });
    const { result, trace } = await run(
      facts,
      'Gehaltsmitteilung für Juni 2025. Arbeitgeber: [redigiert]. Ausgestellt am 01.06.2025.',
    );
    expectClassified(result);
    expect(result.correspondent).toBeNull();
    expect(trace.persons?.evidenceRejections.join(' ')).toContain('Platzhalter');
  });

  it('verwechselt einen Schadensort nicht mit dem Empfänger einer Schadensmeldung', async () => {
    const facts = {
      ...salaryFacts(),
      mainConcern: 'Schadensmeldung an das Mietfahrzeug',
      documentType: 'Schadensmeldung',
      preciseDocumentType: null,
      searchTerms: ['Schadensmeldung', 'Mietfahrzeug'],
      abstractTerms: ['Mietfahrzeug'],
      suggestedGroups: ['P55'],
      suggestedPositions: ['P55.1'],
      issuer: 'Musterwerk',
    };
    const { result, trace } = await run(
      facts,
      'Schadensmeldung. Schadensort: Musterwerk. Der Schaden wurde gemeldet.',
      'P55.1',
    );
    expectClassified(result);
    expect(result.correspondent).toBeNull();
    expect(trace.persons?.evidenceRejections.join(' ')).toContain('Schadensstelle');
  });
});

describe('Issue #24 – Sachzuordnung und Tags', () => {
  const proposal = (facts: Record<string, unknown>): TagProposal => {
    const typed = {
      ...salaryFacts(),
      mainConcern: 'Synthetischer Vorgang',
      documentType: 'Synthetischer Beleg',
      documentTypeSynonyms: [] as string[],
      preciseDocumentType: null,
      privateContext: true,
      ...facts,
    };
    const resolved = resolveDocumentType(
      String(typed['documentType']),
      typed['documentTypeSynonyms'],
      plan.snapshot,
    );
    return deriveTags(
      typed as unknown as Parameters<typeof deriveTags>[0],
      resolved,
      {
        tags: [],
        identities: [],
        family: false,
        ambiguous: false,
        unresolved: [],
        label: null,
        rejections: [],
      },
      '2026-12-17',
      plan.snapshot,
    );
  };

  it('gibt privaten Gehaltsnachweisen ohne dienstlichen Anlass keinen Prüfhinweis', () => {
    const tags = proposal({
      mainConcern: 'Monatliche Gehaltsmitteilung',
      documentType: 'Gehaltsabrechnung',
      additionalInformation: ['Arbeitgeber', 'Kontoauszug'],
    });
    expect(tags.tags).not.toContain('Dienstlich – prüfen');
    expect(tags.tags).not.toContain('dienstlich');
  });

  it('erkennt den kirchlichen Buchungsbeleg bei kombinierten Unterlagen als führend', () => {
    const tags = proposal({
      mainConcern: 'Kirchlicher Buchungsbeleg mit Gehaltsmitteilung',
      documentType: 'Buchungsbestätigung',
      additionalInformation: ['Gehaltsabrechnung'],
    });
    expect(tags.tags).toContain('dienstlich');
    expect(tags.tags).not.toContain('Dienstlich – prüfen');
  });

  it('begründet keinen beruflichen Bezug aus Bon, Zahlungsweg oder Erstattungsempfänger', () => {
    const tags = proposal({
      mainConcern: 'Private Gehaltsmitteilung',
      documentType: 'Gehaltsabrechnung',
      secondaryInformation: ['Kassenbon', 'Zahlungsweg', 'Empfänger der Erstattung'],
    });
    expect(tags.tags).not.toContain('Dienstlich – prüfen');
  });

  it('behält den dienstlichen Tag für rein dienstliche Originale', () => {
    const tags = proposal({ privateContext: false, mainConcern: 'Dienstliche Reisekosten' });
    expect(tags.tags).toContain('dienstlich');
    expect(tags.tags).not.toContain('Dienstlich – prüfen');
  });
});

interface SelectionCase {
  readonly name: string;
  readonly mainConcern: string;
  readonly documentType: string;
  readonly groups: readonly string[];
  readonly expected: string;
}

const selectionCases: readonly SelectionCase[] = [
  {
    name: 'Spendenbescheinigung',
    mainConcern: 'Spendenbescheinigung über eine Zuwendung',
    documentType: 'Bescheinigung',
    groups: ['P13'],
    expected: 'P13.1',
  },
  {
    name: 'Fahrschulnachweis',
    mainConcern: 'Fahrschulnachweis der Ausbildung',
    documentType: 'Bescheinigung',
    groups: ['P83'],
    expected: 'P83.1',
  },
  {
    name: 'Lohnsteuerbescheinigung',
    mainConcern: 'Lohnsteuerbescheinigung für das Jahr',
    documentType: 'Lohnsteuerbescheinigung',
    groups: ['P33'],
    expected: 'P33.1',
  },
  {
    name: 'OP-Bericht',
    mainConcern: 'OP-Bericht zur Kontoführung',
    documentType: 'OP-Bericht',
    groups: ['P31'],
    expected: 'P31.2',
  },
  {
    name: 'Kfz-Mietvertrag',
    mainConcern: 'Kfz-Mietvertrag über ein Mietfahrzeug',
    documentType: 'Kfz-Mietvertrag',
    groups: ['P55'],
    expected: 'P55.1',
  },
  {
    name: 'Leasingabrechnung',
    mainConcern: 'Leasingabrechnung für ein Fahrzeug',
    documentType: 'Leasingabrechnung',
    groups: ['P51'],
    expected: 'P51.2',
  },
];

describe('Issue #24 – datengetriebene Einzelakten- und Typauswahl', () => {
  it.each(selectionCases)('wählt $name anhand der Snapshot-Hinweise', async (item) => {
    const facts = {
      ...salaryFacts(),
      mainConcern: item.mainConcern,
      documentType: item.documentType,
      preciseDocumentType: null,
      searchTerms: [item.name],
      abstractTerms: [item.name],
      suggestedGroups: [...item.groups],
      suggestedPositions: [],
      subject: item.name,
    };
    const { result, trace } = await run(
      facts,
      `${item.name}. Ausgestellt am 01.06.2025.`,
      item.expected,
    );
    expectClassified(result);
    expect(result.code).toBe(item.expected);
    expect(
      trace.classificationHints.some(
        (hint) => hint.code === item.expected && hint.usedInSelection && hint.hint.length > 0,
      ),
    ).toBe(true);
  });

  it('bietet eine passende Einzelakte bei eindeutiger Modellvorauswahl an', async () => {
    const facts = {
      ...salaryFacts(),
      mainConcern: 'Fahrzeugbestellung',
      documentType: 'Auftragsbestätigung',
      preciseDocumentType: null,
      searchTerms: ['Fahrzeugbestellung'],
      suggestedGroups: ['P51'],
      suggestedPositions: [],
      objects: ['Synthetisches Referenzfahrzeug'],
      issueDate: '2025-06-01',
    };
    const { result, trace } = await run(
      facts,
      'Fahrzeugbestellung. Ausgestellt am 01.06.2025.',
      'P51.1-001',
    );
    expectClassified(result);
    expect(result.code).toBe('P51.1-001');
    expect(
      trace.search.candidates.find((candidate) => candidate.code === 'P51.1-001')?.origins,
    ).toContain('einzelakte');
    expect(
      trace.validation.every((rule) => rule.passed !== false),
      JSON.stringify(trace.validation.filter((rule) => rule.passed === false)),
    ).toBe(true);
  });

  it('errät keine Einzelakte ohne Modellbezug und Objektbeleg', async () => {
    const facts = {
      ...salaryFacts(),
      mainConcern: 'Fahrzeugbestellung',
      documentType: 'Auftragsbestätigung',
      preciseDocumentType: null,
      searchTerms: ['Fahrzeugbestellung'],
      suggestedGroups: ['P51'],
      suggestedPositions: [],
      objects: [],
      issueDate: '2025-06-01',
    };
    const { result, trace } = await run(
      facts,
      'Fahrzeugbestellung. Ausgestellt am 01.06.2025.',
      'P51.1-001',
    );
    expect(result.kind).toBe('review');
    expect(
      trace.search.filtered.some(
        (entry) =>
          entry.code === 'P51.1-001' &&
          entry.reason.includes('Einzelakte ohne konkreten Objektbezug'),
      ),
    ).toBe(true);
  });
});

describe('Issue #24 – optionaler und verpflichtender Korrespondent', () => {
  const token = 'synthetic-issue24-token-32-chars';
  const config = (): AppConfig =>
    ({
      CLASSIFIER_ENABLED: true,
      CLASSIFIER_TOKEN: token,
      KI_API_KEY: 'synthetic-ki-key',
      KI_BASE_URL: 'https://api.mistral.ai/v1',
      CLASSIFIER_MODEL: 'synthetic-model',
      CLASSIFIER_MAX_CANDIDATES: 12,
      CLASSIFIER_MODE: 'strict',
      CLASSIFIER_ARCHIVE_MEMBERS: '[]',
      CLASSIFIER_ALIASES: '{}',
    }) as AppConfig;

  const body = (withCorrespondent: 'none' | 'optional' | 'required'): Record<string, unknown> => {
    const properties: Record<string, unknown> = {
      ...paperlessAi411Schema.properties,
    };
    const required = [...paperlessAi411Schema.required];
    if (withCorrespondent !== 'none') {
      properties['correspondent'] =
        withCorrespondent === 'optional'
          ? { type: 'string' }
          : { type: 'string', enum: ['Beispielwerk'] };
      if (withCorrespondent === 'required') required.push('correspondent');
    }
    return {
      model: 'aktenplan-classifier',
      stream: false,
      messages: [
        { role: 'system', content: 'Analysiere das Dokument.' },
        {
          role: 'user',
          content:
            'Today\'s date: 2026-12-17\n\nDocument content:\n"""\nSynthetische Mitteilung ohne externe Gegenpartei. Ausgestellt am 01.06.2025.\n"""',
        },
      ],
      response_format: {
        type: 'json_schema',
        json_schema: {
          name: 'document_analysis',
          strict: false,
          schema: { ...paperlessAi411Schema, properties, required },
        },
      },
    };
  };

  const facts = {
    ...salaryFacts(),
    issuer: null,
    recipient: null,
    counterparty: null,
    issueDate: '2025-06-01',
  };

  afterEach(() => vi.unstubAllGlobals());

  const stubModel = (): void => {
    let index = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(() => {
        index += 1;
        const content =
          index === 1
            ? JSON.stringify(facts)
            : JSON.stringify({ candidateId: 'c1', reason: 'Synthetisch' });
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
  };

  it('klassifiziert ohne externe Gegenpartei, wenn Korrespondent optional ist', async () => {
    stubModel();
    const app = Fastify({ logger: false });
    registerClassifierRoutes(app, config(), () => plan);
    const response = await app.inject({
      method: 'POST',
      url: '/v1/chat/completions',
      headers: { authorization: `Bearer ${token}` },
      payload: body('optional'),
    });
    expect(response.statusCode, response.body).toBe(200);
    const parsed = JSON.parse(response.body) as {
      choices: Array<{ message: { content: string } }>;
    };
    const output = JSON.parse(parsed.choices[0]?.message.content ?? '{}') as Record<
      string,
      unknown
    >;
    expect(output['correspondent']).toBeUndefined();
    await app.close();
  });

  it('meldet einen verpflichtenden Korrespondenten ohne Beleg präzise als 422', async () => {
    stubModel();
    const app = Fastify({ logger: false });
    registerClassifierRoutes(app, config(), () => plan);
    const response = await app.inject({
      method: 'POST',
      url: '/v1/chat/completions',
      headers: { authorization: `Bearer ${token}` },
      payload: body('required'),
    });
    expect(response.statusCode).toBe(422);
    const error = (
      JSON.parse(response.body) as { error: { code: string; param: string; reason: string } }
    ).error;
    expect(error.code).toBe('classification_profile_mismatch');
    expect(error.param).toBe('correspondent');
    expect(error.reason).toBe('empty_value_not_allowed');
    await app.close();
  });
});
