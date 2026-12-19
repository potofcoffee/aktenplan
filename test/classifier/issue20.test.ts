import { beforeAll, describe, expect, it } from 'vitest';
import { loadSnapshot } from '../../src/data/loader.js';
import { createPlanService, type PlanService } from '../../src/data/index.js';
import { classifyDocument } from '../../src/classifier/pipeline.js';
import { paperlessValue } from './paperless-value.js';
import { sanitizeDiagnosticTrace } from '../../src/classifier/diagnostics.js';
import { createClassificationTrace } from '../../src/classifier/types.js';
import { paperlessAi411Schema } from '../fixtures/classifier/paperless-ai-v4.11-schema.js';
import type {
  ClassificationResult,
  ClassifierOptions,
  DocumentDates,
  ModelClient,
} from '../../src/classifier/types.js';

let plan: PlanService;
let plainPlan: PlanService;
beforeAll(async () => {
  plan = createPlanService(
    await loadSnapshot('test/fixtures/classifier-issue20', 'issue20-synthetisch'),
  );
  plainPlan = createPlanService(
    await loadSnapshot('test/fixtures/classifier-v3', 'issue20-ohne-regel'),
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

interface SalaryFacts {
  readonly month: string;
  readonly year: string;
  readonly type?: string;
  readonly code?: string;
  readonly employer?: string;
  readonly issueDate?: string | null;
  readonly billingPeriod?: string | null;
  readonly extraMonth?: string | null;
  readonly deliveryDate?: string | null;
  readonly subject?: string;
}

function salaryFacts(overrides: Partial<SalaryFacts> = {}): Record<string, unknown> {
  const month = overrides.month ?? 'Oktober';
  const year = overrides.year ?? '2024';
  return {
    mainConcern: 'Monatliche Gehaltsmitteilung',
    searchTerms: ['Gehaltsabrechnung', 'Gehaltsmitteilung'],
    documentType: overrides.type ?? 'Gehaltsabrechnung',
    preciseDocumentType: 'Gehaltsmitteilung',
    language: 'de',
    direction: 'incoming',
    counterparty: null,
    issuer: overrides.employer ?? issuer,
    recipient: null,
    affectedPersons: [],
    subjects: [],
    issueDate: overrides.issueDate ?? null,
    referencePeriod: overrides.billingPeriod ?? `${month} ${year}`,
    subject: overrides.subject ?? `Gehaltsmitteilung ${month} ${year}`,
    additionalInformation: [],
    objects: [],
    privateContext: true,
    ambiguous: false,
    events: [],
    abstractTerms: ['Gehaltsabrechnung'],
    concreteTerms: [],
    documentTypeSynonyms: [],
    suggestedGroups: ['P6'],
    suggestedPositions: ['P64.4'],
    groupRationale: '',
    secondaryInformation: [],
    dates: dates({
      billingPeriod: overrides.billingPeriod ?? `${month} ${year}`,
      deliveryDate: overrides.deliveryDate ?? null,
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
  usePlainPlan = false,
  code = 'P64.4',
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
        content: JSON.stringify({ candidateId: candidate?.id ?? null, reason: 'Synthetisch' }),
      });
    },
    usage: () => ({ promptTokens: 0, completionTokens: 0 }),
  };
  const trace = createClassificationTrace(input, 'issue20-synthetic', plan.snapshot.commit);
  const result = await classifyDocument(
    input,
    usePlainPlan ? plainPlan : plan,
    model,
    options,
    new AbortController().signal,
    trace,
  );
  expect(calls).toBeLessThanOrEqual(2);
  return { result, trace, calls };
}

function ocrFor(month: string, year: string, extra = ''): string {
  return `Gehaltsmitteilung ${month} ${year}. ${issuer}. Abrechnungszeitraum ${month} ${year}. ${extra}`;
}

function expectDerived(
  result: ClassificationResult,
  expected: string,
): asserts result is ClassificationResult & { kind: 'classified' } {
  expect(result.kind).toBe('classified');
  if (result.kind !== 'classified') return;
  expect(result.documentDate).toBe(expected);
  expect(result.dateUncertain).toBe(false);
  expect(result.dateReviewReason).toBeNull();
  expect(result.issueDateSource).toBe('abgeleitet:abrechnungsmonat');
  expect(result.facts.issueDate).toBe(expected);
  expect(result.title.startsWith(`P64.4_${expected.replaceAll('-', '')}`)).toBe(true);
  expect(result.tags).not.toContain('Zuordnung prüfen');
}

function expectUncertain(
  result: ClassificationResult,
): asserts result is ClassificationResult & { kind: 'classified' } {
  expect(result.kind).toBe('classified');
  if (result.kind !== 'classified') return;
  expect(result.documentDate).toBe('');
  expect(result.dateUncertain).toBe(true);
  expect(result.title.startsWith('P64.4 ')).toBe(true);
  expect(result.tags).toContain('Zuordnung prüfen');
}

describe('Issue #20 – Archivdatum aus dem Abrechnungsmonat', () => {
  it('setzt den Monatsersten bei ELStAM-Lieferdatum aus dem Vorjahr', async () => {
    const { result, trace } = await run(
      salaryFacts({ deliveryDate: '2023-12-06' }),
      ocrFor('Oktober', '2024', 'ELStAM-Lieferdatum 06.12.2023.'),
    );
    expectDerived(result, '2024-10-01');
    expect(trace.dates?.ruleId).toBe('elkw-gehaltsabrechnung');
    expect(trace.dates?.billingMonth).toBe('2024-10');
    expect(trace.dates?.dateOrigin).toBe('Archivdatum aus Abrechnungsmonat');
    expect(trace.dates?.explicitIssueDate).toBeNull();
    expect(trace.dates?.reviewRequired).toBe(false);
    expect(trace.selection?.rejectionReasons).not.toContain(
      'Ein belegtes Dokumentdatum fehlt; fachliche Prüfung erforderlich.',
    );
  });

  it.each([
    ['Juni', '2026', '2026-06-01'],
    ['Juli', '2026', '2026-07-01'],
  ])('setzt den Monatsersten für %s %s', async (month, year, expected) => {
    const { result } = await run(salaryFacts({ month, year }), ocrFor(month, year));
    expectDerived(result, expected);
  });

  it('lässt ein belegtes Ausstellungsdatum Vorrang haben', async () => {
    const { result, trace } = await run(
      salaryFacts({ month: 'Juli', year: '2026', issueDate: '2026-06-25' }),
      'Gehaltsmitteilung Juli 2026. Ausgestellt am 25.06.2026. Abrechnungszeitraum Juli 2026.',
    );
    expect(result.kind).toBe('classified');
    if (result.kind !== 'classified') return;
    expect(result.documentDate).toBe('2026-06-25');
    expect(result.title.startsWith('P64.4_20260625')).toBe(true);
    expect(result.issueDateSource).toBe('explizit');
    expect(trace.dates?.ruleId).toBeNull();
  });

  it.each([
    ['abweichendes Aktenzeichen', { code: 'P64.3' }, 'P64.3'],
    ['anderer Dokumenttyp', { type: 'Bescheid' }, 'P64.4'],
    ['anderer Arbeitgeber', { employer: 'Andere Gesellschaft' }, 'P64.4'],
    ['Lohnsteuerbescheinigung', { type: 'Lohnsteuerbescheinigung' }, 'P64.4'],
  ])('wendet die Regel nicht an: %s', async (_label, overrides, code) => {
    const value = overrides as Partial<SalaryFacts>;
    const { result, trace } = await run(salaryFacts(value), ocrFor('Oktober', '2024'), false, code);
    expect(trace.dates?.ruleId ?? null).toBeNull();
    if (result.kind === 'classified') expect(result.documentDate).toBe('');
    else expect(result.kind).toBe('review');
  });

  it('lehnt zwei unklare Abrechnungsmonate ohne eindeutigen Beleg ab', async () => {
    const { result } = await run(
      salaryFacts({ billingPeriod: 'Juni 2026 / Juli 2026' }),
      ocrFor('Juni', '2026') + ' Abrechnungszeitraum Juli 2026.',
    );
    expectUncertain(result);
  });

  // Issue #24: Ein eindeutiger, im OCR-Überschriftskopf belegter Monat genügt,
  // auch wenn die Modellperiode kein Jahr nennt.
  it('verwendet den OCR-Monat, wenn die Modellperiode kein Jahr nennt', async () => {
    const { result } = await run(salaryFacts({ billingPeriod: 'Juli' }), ocrFor('Juli', '2026'));
    expectDerived(result, '2026-07-01');
  });

  it('behält das V3.2.2-Verhalten ohne Regeldatei', async () => {
    const { result } = await run(salaryFacts(), ocrFor('Oktober', '2024'), true);
    expectUncertain(result);
  });

  it('liefert denselben Wert in der Paperless-Antwort und redigiert die Diagnose', async () => {
    const { result, trace } = await run(salaryFacts(), ocrFor('Oktober', '2024'));
    expectDerived(result, '2024-10-01');
    const value = paperlessValue(result, paperlessAi411Schema);
    expect(value.document_date).toBe('2024-10-01');
    expect(value.title).toContain('P64.4_20241001');
    const exported = sanitizeDiagnosticTrace(trace, { includeFacts: true });
    expect(exported.dates?.billingMonth).toBe('[Datum]');
    expect(JSON.stringify(exported.dates)).not.toContain('2024-10');
    expect(exported.dates?.ruleId).toBe('elkw-gehaltsabrechnung');
  });
});
