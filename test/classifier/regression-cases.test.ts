import { beforeAll, describe, expect, it } from 'vitest';
import { createPlanService, type PlanService } from '../../src/data/index.js';
import { loadSnapshot } from '../../src/data/loader.js';
import { classifyDocument } from '../../src/classifier/pipeline.js';
import type { ClassifierOptions, ModelClient } from '../../src/classifier/types.js';

const options: ClassifierOptions = {
  mode: 'strict',
  maxCandidates: 12,
  archiveMembers: [],
  aliases: {},
  timeoutMs: 60_000,
};
let plan: PlanService;
let individualPlan: PlanService;
beforeAll(async () => {
  plan = createPlanService(
    await loadSnapshot('test/fixtures/classifier-regressions', 'synthetic-regression'),
  );
  individualPlan = createPlanService(
    await loadSnapshot(
      'test/fixtures/classifier-regressions-individual',
      'synthetic-regression-with-file',
    ),
  );
});

interface Scenario {
  readonly name: string;
  readonly expected: string;
  readonly mainConcern: string;
  readonly searchTerms: string[];
  readonly objects?: string[];
  readonly privateContext?: boolean;
  readonly plan?: 'general' | 'individual';
}
const cases: readonly Scenario[] = [
  {
    name: 'Gehaltsmitteilung',
    expected: 'P64.4',
    mainConcern: 'Gehaltsmitteilung über Entgelt',
    searchTerms: ['Gehaltsmitteilung', 'Entgeltabrechnung', 'Lohnsteuer'],
  },
  {
    name: 'Mietvertrag für Transporter',
    expected: 'P55.2',
    mainConcern: 'Mietvertrag für Transporter',
    searchTerms: ['Mietvertrag', 'Transporter'],
  },
  {
    name: 'Schadensbericht zu Mietfahrzeug',
    expected: 'P55.2',
    mainConcern: 'Schadensbericht zu Mietfahrzeug',
    searchTerms: ['Schadensbericht', 'Mietfahrzeug'],
  },
  {
    name: 'Ärztlicher Befundbericht',
    expected: 'P21.1',
    mainConcern: 'Ärztlicher Befundbericht',
    searchTerms: ['Ärztlicher Befund', 'Befundbericht'],
  },
  {
    name: 'Kindergeldnachweis',
    expected: 'P13.1',
    mainConcern: 'Kindergeldnachweis',
    searchTerms: ['Kindergeldnachweis', 'Leistungsnachweis'],
  },
  {
    name: 'Fahrzeugleasing ohne Einzelakte',
    expected: 'P51.1',
    mainConcern: 'Fahrzeugleasing',
    searchTerms: ['Fahrzeugleasing', 'Leasingvertrag'],
  },
  {
    name: 'Fahrzeugbestellung mit vorhandener Einzelakte',
    expected: 'P51.1-001',
    mainConcern: 'Fahrzeugbestellung',
    searchTerms: ['Fahrzeugbestellung'],
    objects: ['Synthetische Fahrzeugbestellung'],
    plan: 'individual',
  },
  {
    name: 'Persönliche Kopie eines Erstattungsbelegs',
    expected: 'P64.4',
    mainConcern: 'Persönliche Kostenerstattung',
    searchTerms: ['Kostenerstattung', 'privater Erstattungsbeleg'],
    privateContext: true,
  },
];

function modelFor(scenario: Scenario): ModelClient {
  const facts = {
    mainConcern: scenario.mainConcern,
    searchTerms: scenario.searchTerms,
    documentType: 'Synthetischer Beleg',
    language: 'de',
    direction: 'unknown',
    counterparty: null,
    subjects: [],
    issueDate: '2026-06-01',
    referencePeriod: null,
    subject: 'Synthetischer Vorgang',
    additionalInformation: [],
    objects: scenario.objects ?? [],
    privateContext: scenario.privateContext ?? false,
    ambiguous: false,
    events: [],
  };
  let call = 0;
  return {
    complete(
      messages,
    ): Promise<{ content: string; promptTokens: number; completionTokens: number }> {
      call += 1;
      if (call === 1)
        return Promise.resolve({
          content: JSON.stringify(facts),
          promptTokens: 10,
          completionTokens: 5,
        });
      const request = JSON.parse(messages[1]?.content ?? '{}') as {
        kandidaten?: Array<{ id: string; path: string[] }>;
      };
      const candidate = request.kandidaten?.find((item) =>
        item.path.some((part) => part.startsWith(`${scenario.expected} `)),
      );
      return Promise.resolve({
        content: JSON.stringify({
          candidateId: candidate?.id ?? null,
          reason: 'Synthetischer Testfall',
        }),
        promptTokens: 8,
        completionTokens: 3,
      });
    },
    usage: () => ({ promptTokens: 18, completionTokens: 8 }),
  };
}

describe('Synthetische Klassifikationsregressionen', () => {
  it.each(cases)('$name soll $expected vorschlagen', async (scenario) => {
    const activePlan = scenario.plan === 'individual' ? individualPlan : plan;
    const result = await classifyDocument(
      {
        today: '2026-12-16',
        fileName: 'synthetisch.txt',
        content: `Synthetischer Dokumentfall: ${scenario.name}. Ausgestellt am 01.06.2026.`,
        paperlessInstructions: '',
      },
      activePlan,
      modelFor(scenario),
      options,
      new AbortController().signal,
    );
    expect(result.kind, JSON.stringify(result)).toBe('classified');
    if (result.kind === 'classified') expect(result.code).toBe(scenario.expected);
  });
});
