import { beforeAll, describe, expect, it } from 'vitest';
import { createPlanService, type PlanService } from '../../src/data/index.js';
import { loadSnapshot } from '../../src/data/loader.js';
import { buildCompactPlanOverview, buildFactsJsonSchema } from '../../src/classifier/prompt.js';
import { classifyDocument } from '../../src/classifier/pipeline.js';
import { syntheticOcr } from './ocr-fixture.js';
import {
  createClassificationTrace,
  type ClassificationResult,
  type ClassifierOptions,
  type ClassificationTrace,
  type ModelClient,
} from '../../src/classifier/types.js';

interface Scenario {
  readonly name: string;
  readonly expected: string;
  readonly facts: Record<string, unknown>;
}

let plan: PlanService;
beforeAll(async () => {
  plan = createPlanService(await loadSnapshot('test/fixtures/classifier-v3', 'v3-synthetisch'));
});

const options: ClassifierOptions = {
  mode: 'strict',
  maxCandidates: 12,
  archiveMembers: ['Erika Muster'],
  aliases: { 'Erika Muster': 'Muster, Erika' },
  timeoutMs: 60_000,
  temperature: 0,
  archiveFamily: '',
};

function base(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    mainConcern: 'Synthetischer Vorgang',
    searchTerms: ['Synthetischer Vorgang'],
    documentType: 'Synthetischer Beleg',
    language: 'de',
    direction: 'unknown',
    counterparty: null,
    issuer: null,
    recipient: null,
    affectedPersons: [],
    subjects: [],
    issueDate: '2026-06-01',
    referencePeriod: null,
    subject: 'Synthetischer Vorgang',
    additionalInformation: [],
    objects: [],
    privateContext: true,
    ambiguous: false,
    events: [],
    abstractTerms: [],
    concreteTerms: [],
    documentTypeSynonyms: [],
    suggestedGroups: [],
    suggestedPositions: [],
    groupRationale: '',
    secondaryInformation: [],
    dates: null,
    ...overrides,
  };
}

const scenarios: readonly Scenario[] = [
  {
    name: 'Arztbrief mit Therapieempfehlung',
    expected: 'P21.1',
    facts: base({
      mainConcern: 'Ärztlicher Befundbericht',
      documentType: 'Arztbrief',
      searchTerms: ['Arztbrief', 'Befundbericht', 'Therapieempfehlung'],
      abstractTerms: ['ärztlicher Befund'],
      suggestedPositions: ['P21.1'],
      subject: 'Arztbrief wegen Verdachts auf Asthma bronchiale',
    }),
  },
  {
    name: 'Arztbrief zwischen zwei Arztpraxen',
    expected: 'P21.1',
    facts: base({
      mainConcern: 'Ärztlicher Befundbericht',
      documentType: 'Arztbrief',
      searchTerms: ['Arztbrief', 'Befundbericht'],
      direction: 'incoming',
      issuer: 'Praxis Alpha',
      recipient: 'Praxis Beta',
      affectedPersons: ['Erika Muster'],
      subjects: ['Erika Muster'],
      subject: 'Arztbrief wegen Verdachts auf Asthma bronchiale',
    }),
  },
  {
    name: 'eigenständiger Behandlungsplan',
    expected: 'P21.2',
    facts: base({
      mainConcern: 'Eigenständiger Behandlungsplan',
      documentType: 'Behandlungsplan',
      searchTerms: ['Behandlungsplan'],
      abstractTerms: ['Behandlungsplan'],
      subject: 'Behandlungsplan für Asthma bronchiale',
    }),
  },
  {
    name: 'Fahrzeugmietvertrag mit umfangreichen AGB',
    expected: 'P55.2',
    facts: base({
      mainConcern: 'Mietvertrag für ein Kraftfahrzeug',
      documentType: 'Mietvertrag',
      searchTerms: ['Mietvertrag', 'Mietfahrzeug'],
      abstractTerms: ['Mietfahrzeug'],
      secondaryInformation: ['Versicherungsbedingungen', 'Allgemeine Geschäftsbedingungen'],
      suggestedGroups: ['P5'],
      subject: 'Mietvertrag für Kraftfahrzeug Klasse 6',
    }),
  },
  {
    name: 'Kaufvertrag für ein eigenes Fahrzeug',
    expected: 'P51.1',
    facts: base({
      mainConcern: 'Kaufvertrag über ein Kraftfahrzeug',
      documentType: 'Kaufvertrag',
      searchTerms: ['Kaufvertrag', 'Kraftfahrzeug'],
      suggestedGroups: ['P55'],
      subject: 'Kaufvertrag Kraftfahrzeug',
    }),
  },
  {
    name: 'Versicherungsrechnung für ein bekanntes Fahrzeug',
    expected: 'P51.2',
    facts: base({
      mainConcern: 'Versicherungsrechnung für ein Kraftfahrzeug',
      documentType: 'Versicherungsrechnung',
      searchTerms: ['Versicherungsrechnung', 'Kraftfahrzeugversicherung'],
      suggestedGroups: ['P55'],
      subject: 'Versicherungsrechnung Kraftfahrzeug',
      objects: ['Synthetisches Referenzfahrzeug'],
    }),
  },
  {
    name: 'Gehaltsabrechnung mit Bankdaten',
    expected: 'P64.4',
    facts: base({
      mainConcern: 'Gehaltsabrechnung Juli 2026',
      documentType: 'Gehaltsabrechnung',
      searchTerms: ['Gehaltsabrechnung', 'IBAN DE89 3704 0044 0532 0130 00'],
      abstractTerms: ['Entgeltabrechnung'],
      secondaryInformation: ['Bankverbindung', 'Steuerdaten'],
      issueDate: '2026-07-15',
      referencePeriod: 'Juli 2026',
      direction: 'incoming',
      issuer: 'Beispielwerk',
      affectedPersons: ['Erika Muster'],
      subjects: ['Erika Muster'],
      subject: 'Gehaltsabrechnung Juli 2026',
    }),
  },
  {
    name: 'Gehaltsabrechnung mit mehreren Datumsangaben',
    expected: 'P64.4',
    facts: base({
      mainConcern: 'Gehaltsabrechnung Juli 2026',
      documentType: 'Gehaltsabrechnung',
      searchTerms: ['Gehaltsabrechnung'],
      issueDate: '2026-07-15',
      referencePeriod: 'Juli 2026',
      subject: 'Gehaltsabrechnung Juli 2026',
      dates: {
        explicitIssueDate: '2026-07-15',
        billingPeriod: 'Juli 2026',
        contractStart: '2026-01-01',
        contractEnd: null,
        serviceDate: '2026-07-31',
        other: ['Formularstand 2025-11-04', 'Geburtsdatum 1980-01-01', 'Scan 2026-08-01'],
      },
    }),
  },
  {
    name: 'Gehaltsabrechnung ohne Ausstellungsdatum',
    expected: 'P64.4',
    facts: base({
      mainConcern: 'Gehaltsabrechnung Juli 2026',
      documentType: 'Gehaltsabrechnung',
      searchTerms: ['Gehaltsabrechnung'],
      issueDate: null,
      referencePeriod: '15.07.2026',
      subject: 'Gehaltsabrechnung Juli 2026',
    }),
  },
  {
    name: 'Titel mit eingebetteten Personennamen',
    expected: 'P64.4',
    facts: base({
      mainConcern: 'Gehaltsabrechnung Juli 2026',
      documentType: 'Gehaltsabrechnung',
      searchTerms: ['Gehaltsabrechnung'],
      referencePeriod: 'Juli 2026',
      affectedPersons: ['Erika Muster'],
      subjects: ['Erika Muster'],
      subject: 'Erika Muster Gehaltsabrechnung Juli 2026',
    }),
  },
];

function runModel(extraction: Record<string, unknown>, code: string): ModelClient {
  let call = 0;
  return {
    complete(
      messages,
    ): Promise<{ content: string; promptTokens: number; completionTokens: number }> {
      call += 1;
      if (call === 1)
        return Promise.resolve({
          content: JSON.stringify(extraction),
          promptTokens: 10,
          completionTokens: 5,
        });
      const request = JSON.parse(messages[1]?.content ?? '{}') as {
        kandidaten?: Array<{ id: string; path: string[] }>;
      };
      const candidate = request.kandidaten?.find((item) =>
        item.path.some((part) => part.startsWith(`${code} `)),
      );
      return Promise.resolve({
        content: JSON.stringify({
          candidateId: candidate?.id ?? null,
          reason: `Fachliche Zuordnung zu ${code}`,
          ambiguous: false,
        }),
        promptTokens: 8,
        completionTokens: 3,
      });
    },
    usage: () => ({ promptTokens: call * 10, completionTokens: call * 5 }),
  };
}

interface Run {
  readonly result: ClassificationResult;
  readonly trace: ClassificationTrace;
  readonly prompts: string[];
}

async function run(scenario: Scenario): Promise<Run> {
  const input = {
    today: '2026-12-16',
    fileName: 'synthetisch.txt',
    content: syntheticOcr(scenario.facts),
    paperlessInstructions: '',
  };
  const trace = createClassificationTrace(input, 'v3-synthetic', plan.snapshot.commit);
  const prompts: string[] = [];
  const baseModel = runModel(scenario.facts, scenario.expected);
  const model: ModelClient = {
    complete(messages, schema, signal, maxTokens, temperature) {
      prompts.push(messages[1]?.content ?? '');
      return baseModel.complete(messages, schema, signal, maxTokens, temperature);
    },
    usage: () => baseModel.usage(),
  };
  const result = await classifyDocument(
    input,
    plan,
    model,
    options,
    new AbortController().signal,
    trace,
  );
  return { result, trace, prompts };
}

describe('Klassifikationspipeline V3 – fachliche Zuverlässigkeit', () => {
  it('nimmt alle Haupt-, Sach- und Untergruppen in die Übersicht auf, aber keine Einzelakten', () => {
    const overview = buildCompactPlanOverview(plan.snapshot);
    expect(overview.text).toContain('P21.1 Befundberichte');
    expect(overview.text).toContain('P64.4 Entgelt und Bezüge');
    expect(overview.text).toContain('Hinweis (Fachdaten)');
    expect(overview.text).not.toContain('P56.1-001');
    expect(overview.truncated).toBe(false);
  });

  it('erzeugt die Positions-Enum aus Haupt-, Sach- und Untergruppen ohne Einzelakten', () => {
    const properties = buildFactsJsonSchema(plan.snapshot)['properties'] as Record<
      string,
      { items?: { enum?: string[] } }
    >;
    const positions = properties['suggestedPositions']?.items?.enum ?? [];
    expect(positions).toContain('P21.1');
    expect(positions).toContain('P64.4');
    expect(positions).not.toContain('P56.1-001');
  });

  it.each(scenarios)(
    'bietet die korrekte Position an und klassifiziert: $name',
    async (scenario) => {
      const { result, trace } = await run(scenario);
      expect(
        trace.search.candidates.some((candidate) => candidate.code === scenario.expected),
        `${scenario.name}: Position ${scenario.expected} wurde nicht angeboten. Kandidaten: ${trace.search.candidates.map((candidate) => candidate.code).join(', ')}`,
      ).toBe(true);
      expect(result.kind, JSON.stringify(result)).toBe('classified');
      if (result.kind === 'classified') expect(result.code).toBe(scenario.expected);
    },
  );

  it('übernimmt bei zwei externen Stellen den Aussteller als Korrespondent', async () => {
    const scenario = scenarios.find((item) => item.name === 'Arztbrief zwischen zwei Arztpraxen')!;
    const { result, trace } = await run(scenario);
    expect(result.kind).toBe('classified');
    if (result.kind !== 'classified') return;
    expect(result.correspondent).toBe('Praxis Alpha');
    expect(trace.persons?.correspondentRole).toBe('issuer');
    expect(result.title).not.toContain('Praxis');
  });

  it('leitet das Dokumentdatum aus einem belegten Abrechnungsdatum ab', async () => {
    const scenario = scenarios.find(
      (item) => item.name === 'Gehaltsabrechnung ohne Ausstellungsdatum',
    )!;
    const { result, trace } = await run(scenario);
    expect(result.kind).toBe('classified');
    if (result.kind !== 'classified') return;
    expect(result.documentDate).toBe('2026-07-15');
    expect(result.issueDateSource).toBe('abgeleitet:abrechnungszeitraum');
    expect(trace.dates?.source).toBe('abgeleitet:abrechnungszeitraum');
    expect(trace.normalizationWarnings.some((entry) => entry.includes('abgeleitet'))).toBe(true);
  });

  it('gibt bei nur bekanntem Monat und Jahr kein erfundenes Datum zurück', async () => {
    const scenario = scenarios.find(
      (item) => item.name === 'Gehaltsabrechnung ohne Ausstellungsdatum',
    )!;
    const { result, trace } = await run({
      ...scenario,
      facts: base({
        mainConcern: 'Gehaltsabrechnung Juli 2026',
        documentType: 'Gehaltsabrechnung',
        searchTerms: ['Gehaltsabrechnung'],
        issueDate: null,
        referencePeriod: 'Juli 2026',
        subject: 'Gehaltsabrechnung Juli 2026',
      }),
    });
    expect(result.kind).toBe('classified');
    if (result.kind !== 'classified') return;
    expect(result.documentDate).toBe('');
    expect(result.dateUncertain).toBe(true);
    expect(trace.dates?.selectedDate).toBeNull();
    expect(trace.dates?.discardedCandidates.join(' ')).not.toContain('01.11');
  });

  it('behält ein explizites Ausstellungsdatum neben vielen Nebeninformationen', async () => {
    const scenario = scenarios.find(
      (item) => item.name === 'Gehaltsabrechnung mit mehreren Datumsangaben',
    )!;
    const { result, trace } = await run(scenario);
    expect(result.kind).toBe('classified');
    if (result.kind !== 'classified') return;
    expect(result.documentDate).toBe('2026-07-15');
    expect(result.issueDateSource).toBe('explizit');
    expect(trace.dates?.conflicts).toEqual([]);
    expect(trace.dates?.otherDates).toContain('Formularstand 2025-11-04');
  });

  it('bereinigt Namen am Rand und greift bei Vollsätzen auf die Ersatzregel zurück', async () => {
    const scenario = scenarios.find(
      (item) => item.name === 'Titel mit eingebetteten Personennamen',
    )!;
    const first = await run(scenario);
    expect(first.result.kind).toBe('classified');
    if (first.result.kind !== 'classified') return;
    expect(first.result.title).toContain('Muster, Erika');
    expect(first.result.title.match(/Muster/gu)).toHaveLength(1);
    expect(first.trace.titleWork?.fallbackUsed).toBe(false);

    const sentence = {
      ...scenario,
      name: 'Vollsatz im Betreff',
      facts: base({
        mainConcern: 'Gehaltsabrechnung Juli 2026',
        documentType: 'Gehaltsabrechnung',
        searchTerms: ['Gehaltsabrechnung'],
        referencePeriod: 'Juli 2026',
        affectedPersons: ['Erika Muster'],
        subjects: ['Erika Muster'],
        subject: 'Der Arztbrief wurde für Erika Muster erstellt.',
      }),
    };
    const second = await run(sentence);
    expect(second.result.kind).toBe('classified');
    if (second.result.kind !== 'classified') return;
    expect(second.result.title).toContain('Gehaltsabrechnung Juli 2026');
    expect(second.result.title).not.toContain('erstellt');
    expect(second.trace.titleWork?.fallbackUsed).toBe(true);
  });

  it('entfernt sensible Suchbegriffe zentral und weist die Anzahl in der Diagnose aus', async () => {
    const scenario = scenarios.find((item) => item.name === 'Gehaltsabrechnung mit Bankdaten')!;
    const { result, trace, prompts } = await run(scenario);
    expect(result.kind).toBe('classified');
    expect(trace.search.sensitiveTermsRemoved).toBeGreaterThan(0);
    expect(trace.search.queries.join(' ')).not.toContain('DE89');
    expect(prompts[1]).not.toContain('DE89');
  });

  it('gibt fachliche Hinweise als Daten an die zweite Stufe weiter', async () => {
    const scenario = scenarios[0]!;
    const { trace, prompts } = await run(scenario);
    expect(trace.classificationHints.some((entry) => entry.code === 'P21.1')).toBe(true);
    expect(prompts[1]).toContain('Fachdaten:');
    expect(prompts[1]).toContain('Befundberichte und Arztbriefe');
  });
});
