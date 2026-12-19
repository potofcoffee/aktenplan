import { beforeAll, describe, expect, it } from 'vitest';
import { createPlanService, type PlanService } from '../../src/data/index.js';
import { loadSnapshot } from '../../src/data/loader.js';
import { classifyDocument } from '../../src/classifier/pipeline.js';
import { syntheticOcr } from './ocr-fixture.js';
import {
  validateExtractedFactsDetailed,
  type NormalizationContext,
} from '../../src/classifier/prompt.js';
import {
  createClassificationTrace,
  type ClassificationResult,
  type ClassifierOptions,
  type ClassificationTrace,
  type ModelClient,
} from '../../src/classifier/types.js';

let plan: PlanService;
let otherPlan: PlanService;
beforeAll(async () => {
  plan = createPlanService(
    await loadSnapshot('test/fixtures/classifier-fachlich', 'fachlich-commit'),
  );
  otherPlan = createPlanService(await loadSnapshot('test/fixtures/synthetic', 'other-commit'));
});

const options: ClassifierOptions = {
  mode: 'strict',
  maxCandidates: 12,
  archiveMembers: [],
  aliases: {},
  timeoutMs: 60_000,
  temperature: 0,
};

function base(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    mainConcern: 'Gehaltsabrechnung',
    searchTerms: ['Gehaltsabrechnung'],
    documentType: 'Gehaltsabrechnung',
    language: 'de',
    direction: 'incoming',
    counterparty: null,
    subjects: [],
    issueDate: '2026-06-01',
    referencePeriod: null,
    subject: 'Gehaltsabrechnung Juni 2026',
    additionalInformation: [],
    objects: [],
    privateContext: false,
    ambiguous: false,
    events: [],
    abstractTerms: ['Entgelt'],
    concreteTerms: ['Gehaltsabrechnung'],
    documentTypeSynonyms: ['Entgeltabrechnung'],
    suggestedGroups: ['P64'],
    groupRationale: '',
    secondaryInformation: [],
    ...overrides,
  };
}

function context(snapshot: PlanService['snapshot']): NormalizationContext {
  return { today: '2026-12-16', snapshot, members: [], aliases: {}, archiveFamily: '' };
}

function selectFirst(offered: readonly { id: string; path: readonly string[] }[]): string | null {
  return (
    offered.find((item) => item.path.at(-1)?.startsWith('P64.4 '))?.id ?? offered[0]?.id ?? null
  );
}

interface Run {
  readonly result: ClassificationResult;
  readonly trace: ClassificationTrace;
  readonly schemas: Array<Record<string, unknown>>;
}

async function run(
  extraction: Record<string, unknown>,
  activePlan: PlanService = plan,
  candidateId: (
    offered: readonly { id: string; path: readonly string[] }[],
  ) => string | null = selectFirst,
): Promise<Run> {
  const schemas: Array<Record<string, unknown>> = [];
  let call = 0;
  const client: ModelClient = {
    complete(messages, schema) {
      call += 1;
      if (call === 1) schemas.push(schema);
      if (call === 1) return Promise.resolve({ content: JSON.stringify(extraction) });
      const payload = JSON.parse(messages[1]?.content ?? '{}') as {
        kandidaten?: readonly { id: string; path: readonly string[] }[];
      };
      return Promise.resolve({
        content: JSON.stringify({
          candidateId: candidateId(payload.kandidaten ?? []),
          reason: 'test',
        }),
      });
    },
    usage: () => ({ promptTokens: 0, completionTokens: 0 }),
  };
  const input = {
    today: '2026-12-16',
    fileName: null,
    content: syntheticOcr(extraction),
    paperlessInstructions: '',
  };
  const trace = createClassificationTrace(input, 'synthetic-model', activePlan.snapshot.commit);
  const result = await classifyDocument(
    input,
    activePlan,
    client,
    options,
    new AbortController().signal,
    trace,
  );
  return { result, trace, schemas };
}

describe('Dreistufige Extraktionsvalidierung', () => {
  it('generiert die Sachgruppen-Enum dynamisch aus dem fixierten Snapshot', async () => {
    const first = await run(base(), otherPlan);
    const second = await run(base());
    const enumOf = (schema: Record<string, unknown> | undefined): string[] => {
      const properties = schema?.['properties'] as
        Record<string, Record<string, unknown>> | undefined;
      const items = properties?.['suggestedGroups']?.['items'] as { enum?: string[] } | undefined;
      return items?.enum ?? [];
    };
    expect(enumOf(first.schemas[0])).toEqual(expect.arrayContaining(['A1', 'A11', 'A12']));
    expect(enumOf(first.schemas[0])).not.toContain('P21');
    expect(enumOf(first.schemas[0])).not.toContain('A11.1');
    expect(enumOf(first.schemas[0])).not.toContain('A11.1-001');
    expect(enumOf(second.schemas[0])).toEqual(expect.arrayContaining(['P21', 'P64']));
    expect(enumOf(second.schemas[0])).not.toContain('A1');
  });

  it('löst Aktenzeichen allein und Aktenzeichen plus eindeutige Bezeichnung auf', () => {
    const result = validateExtractedFactsDetailed(
      base({
        suggestedGroups: ['P21', 'P21 Medizinische Versorgung', 'P21 – Medizinische Versorgung'],
      }),
      context(plan.snapshot),
    );
    expect(result.facts?.suggestedGroups).toEqual(['P21']);
    expect(result.violations).toEqual([]);
    expect(result.discarded).toEqual([]);
  });

  it('verwirft falsche Bezeichnungen und erfundene Codes ohne blind zu kürzen', () => {
    const result = validateExtractedFactsDetailed(
      base({
        suggestedGroups: [
          'P999 Unbekannt',
          'P21 Falsche Bezeichnung',
          'P21 Medizinische Versorgung und Yet Another Detail',
          'P21.1 Medizinische Versorgung',
        ],
      }),
      context(plan.snapshot),
    );
    expect(result.facts?.suggestedGroups).toEqual([]);
    expect(result.discarded.some((value) => value.includes('P999 Unbekannt'))).toBe(true);
    expect(result.discarded.some((value) => value.includes('P21 Falsche Bezeichnung'))).toBe(true);
    expect(result.suggestedGroups?.invalid).toHaveLength(4);
  });

  it('behält gültige Vorschläge neben verworfenen und begrenzt auf drei', () => {
    const result = validateExtractedFactsDetailed(
      base({
        suggestedGroups: [
          'P21 Medizinische Versorgung',
          'P999 Unbekannt',
          'P21 Falsche Bezeichnung',
          'P64',
          'P55',
          'P13',
        ],
      }),
      context(plan.snapshot),
    );
    expect(result.facts?.suggestedGroups).toEqual(['P21', 'P64', 'P55']);
    expect(result.suggestedGroups?.invalid).toEqual(['P999 Unbekannt', 'P21 Falsche Bezeichnung']);
    expect(result.normalizations.some((value) => value.includes('auf 3 gültige'))).toBe(true);
  });

  it('klassifiziert trotz überlanger Sachgruppenbezeichnung und weist die Abweichung aus', async () => {
    const { result, trace } = await run(base({ suggestedGroups: ['P21 Medizinische Versorgung'] }));
    expect(result.kind).toBe('classified');
    expect(trace.factsValidation?.valid).toBe(true);
    expect(
      trace.factsValidation?.schemaDeviations?.some((value) => value.includes('suggestedGroups.0')),
    ).toBe(true);
    expect(trace.factsValidation?.discarded).toEqual([]);
    expect(trace.suggestedGroups?.valid).toContain('P21');
  });

  it('repariert überlange optionale Felder, ohne die Extraktion zu vernichten', async () => {
    const long = (prefix: string): string => `${prefix} ${'x'.repeat(110)}`;
    const { result, trace } = await run(
      base({
        searchTerms: Array.from({ length: 20 }, (_, i) => long(`Suchbegriff ${i}`)),
        abstractTerms: Array.from({ length: 16 }, (_, i) => long(`Abstrakt ${i}`)),
        concreteTerms: Array.from({ length: 16 }, (_, i) => long(`Konkret ${i}`)),
        documentTypeSynonyms: Array.from({ length: 12 }, (_, i) => long(`Synonym ${i}`)),
        secondaryInformation: Array.from({ length: 12 }, (_, i) => long(`Nebeninfo ${i}`)),
        additionalInformation: Array.from({ length: 14 }, (_, i) => long(`Zusatz ${i}`)),
        objects: Array.from({ length: 14 }, (_, i) => long(`Objekt ${i}`)),
        subjects: Array.from({ length: 12 }, (_, i) => long(`Person ${i}`)),
        counterparty: long('Beispielwerk'),
        groupRationale: long('Begründung'),
        language: 'de',
        direction: 'incoming',
        privateContext: 'true',
        ambiguous: 'false',
        events: [
          {
            title: long('Langer Termin'),
            date: '2027-01-10',
            time: '10:30',
            kind: 'Termin',
          },
          { title: 'Ungültige Uhrzeit', date: '2027-01-11', time: '25:99', kind: 'Termin' },
        ],
      }),
    );
    expect(result.kind).toBe('classified');
    const validation = trace.factsValidation;
    expect(validation?.valid).toBe(true);
    expect(validation?.schemaDeviations?.length ?? 0).toBeGreaterThan(0);
    expect(validation?.schemaDeviations?.some((value) => value.includes('searchTerms'))).toBe(true);
    expect(validation?.normalizations?.some((value) => value.includes('gekürzt'))).toBe(true);
    expect(
      validation?.normalizations?.some((value) => value.includes('zu true normalisiert')),
    ).toBe(true);
    expect(validation?.discarded?.some((value) => value.includes('ungültiger Uhrzeit'))).toBe(true);
    expect(trace.facts?.searchTerms).toHaveLength(12);
    expect(trace.facts?.abstractTerms).toHaveLength(10);
    expect(trace.facts?.concreteTerms).toHaveLength(16);
    expect(trace.facts?.documentTypeSynonyms).toHaveLength(8);
    expect(trace.facts?.secondaryInformation).toHaveLength(6);
    expect(trace.facts?.additionalInformation).toHaveLength(10);
    expect(trace.facts?.objects).toHaveLength(10);
    expect(trace.facts?.subjects).toHaveLength(8);
  });

  it('verwirft ungültige einzelne Listeneinträge und behält die übrigen', () => {
    const result = validateExtractedFactsDetailed(
      base({
        searchTerms: ['Gehaltsabrechnung', 42, null, { value: 'x' }, 'Entgelt'],
        subjects: ['Erika Muster', 7, 'Thomas Schmidt'],
        events: [
          { title: 'Gültig', date: '2027-01-01', time: '', kind: 'Termin' },
          'kein Terminobjekt',
        ],
      }),
      context(plan.snapshot),
    );
    expect(result.facts?.searchTerms).toEqual([
      'Entgelt',
      'Entgeltabrechnung',
      'Gehaltsabrechnung',
    ]);
    expect(result.facts?.subjects).toEqual(['Erika Muster', 'Thomas Schmidt']);
    expect(result.facts?.events).toHaveLength(1);
    expect(result.discarded.some((value) => value.includes('ungültige Listeneinträge'))).toBe(true);
    expect(result.discarded.some((value) => value.includes('ohne gültige Struktur'))).toBe(true);
  });

  it('lässt die lexikalische Suche bei ausschließlich ungültigen Sachgruppen laufen', async () => {
    const { result, trace } = await run(
      base({ suggestedGroups: ['P999 Unbekannt', 'P21 Falsche Bezeichnung'] }),
    );
    expect(result.kind).toBe('classified');
    expect(trace.suggestedGroups?.valid).toEqual([]);
    expect(trace.suggestedGroups?.invalid).toHaveLength(2);
    expect(
      trace.search.candidates.some((candidate) => candidate.origins.includes('lexikalisch')),
    ).toBe(true);
  });

  it('weist tatsächlich nicht reparierbare Fehler getrennt aus', async () => {
    const { result, trace } = await run(base({ mainConcern: '   ' }));
    expect(result.kind).toBe('technical_error');
    expect(trace.modelCalls).toHaveLength(1);
    expect(trace.factsValidation?.valid).toBe(false);
    expect(trace.factsValidation?.violations.length).toBeGreaterThan(0);
    expect(trace.factsValidation?.schemaDeviations).toEqual([]);
  });
});
