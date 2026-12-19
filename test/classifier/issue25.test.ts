import Fastify from 'fastify';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createPlanService, type PlanService } from '../../src/data/index.js';
import { loadSnapshot } from '../../src/data/loader.js';
import { classifyDocument } from '../../src/classifier/pipeline.js';
import { registerClassifierRoutes } from '../../src/classifier/routes.js';
import { sanitizeDiagnosticTrace } from '../../src/classifier/diagnostics.js';
import { resolveDocumentType } from '../../src/classifier/metadata.js';
import { deriveTags } from '../../src/classifier/tags.js';
import { paperlessValue } from './paperless-value.js';
import { paperlessAi411Schema } from '../fixtures/classifier/paperless-ai-v4.11-schema.js';
import {
  createClassificationTrace,
  type ClassificationResult,
  type ClassifierOptions,
  type DateDiagnostics,
  type DocumentDates,
  type ModelClient,
  type PersonIdentity,
} from '../../src/classifier/types.js';
import type { AppConfig } from '../../src/config/env.js';

let plan: PlanService;
beforeAll(async () => {
  plan = createPlanService(
    await loadSnapshot('test/fixtures/classifier-issue25', 'issue25-synthetisch'),
  );
});

const token = 'synthetic-issue25-token-32-chars';
const member = 'Mira Beispiel';
const otherMember = 'Nora Beispiel';
const payingOffice = 'Kirchliche Kasse Musterstadt';
const person: PersonIdentity = {
  id: 'MB',
  tag: 'Person-Mira',
  display: member,
  names: [member, 'M. Beispiel'],
  aclTag: 'ACL-Christoph',
};

const options: ClassifierOptions = {
  mode: 'strict',
  maxCandidates: 12,
  archiveMembers: [member],
  aliases: { 'M. Beispiel': member },
  timeoutMs: 60_000,
  temperature: 0,
};
const personOptions: ClassifierOptions = { ...options, personIdentities: [person] };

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

const shared = {
  language: 'de',
  direction: 'incoming',
  affectedPersons: [],
  subjects: [],
  referencePeriod: null,
  objects: [] as string[],
  privateContext: true,
  ambiguous: false,
  events: [] as never[],
  abstractTerms: [] as string[],
  concreteTerms: [] as string[],
  documentTypeSynonyms: [] as string[],
  suggestedGroups: [] as string[],
  suggestedPositions: [] as string[],
  groupRationale: '',
  secondaryInformation: [] as string[],
  additionalInformation: [] as string[],
  searchTerms: [] as string[],
  jointContext: 'none' as const,
  taxRelevant: null,
  actionRequired: null,
  dates: dates(),
};

interface SalaryOverrides {
  readonly month?: string;
  readonly year?: string;
  readonly referencePeriod?: string | null;
  readonly issueDate?: string | null;
  readonly issuer?: string | null;
  readonly billingPeriod?: string | null;
}

function salaryFacts(overrides: SalaryOverrides = {}): Record<string, unknown> {
  const month = overrides.month ?? 'Juni';
  const year = overrides.year ?? '2025';
  const period =
    overrides.referencePeriod === undefined ? `${month} ${year}` : overrides.referencePeriod;
  return {
    ...shared,
    mainConcern: 'Monatliche Gehaltsmitteilung',
    searchTerms: ['Gehaltsabrechnung', 'Gehaltsmitteilung'],
    documentType: 'Gehaltsabrechnung',
    preciseDocumentType: 'Gehaltsmitteilung',
    counterparty: null,
    issuer:
      overrides.issuer === undefined
        ? 'Evangelische Landeskirche in Württemberg'
        : overrides.issuer,
    recipient: null,
    issueDate: overrides.issueDate ?? null,
    subject: `Gehaltsmitteilung ${month} ${year}`,
    suggestedGroups: ['P64'],
    suggestedPositions: ['P64.4'],
    abstractTerms: ['Gehaltsabrechnung'],
    dates: dates({
      billingPeriod: overrides.billingPeriod === undefined ? period : overrides.billingPeriod,
    }),
  };
}

interface RefundOverrides {
  readonly purpose?: string;
  readonly documentType?: string;
  readonly mainConcern?: string;
  readonly recipient?: string | null;
  readonly affected?: readonly string[];
  readonly privateContext?: boolean;
  readonly positions?: readonly string[];
  readonly subject?: string;
  readonly additional?: readonly string[];
  readonly secondary?: readonly string[];
  readonly actionRequired?: boolean | null;
}

function refundFacts(overrides: RefundOverrides = {}): Record<string, unknown> {
  return {
    ...shared,
    mainConcern: overrides.mainConcern ?? 'Erstattung beruflicher Auslagen',
    searchTerms: ['Auslagenerstattung', 'Buchungsbeleg Ausgabe'],
    documentType: overrides.documentType ?? 'Buchungsbestätigung',
    preciseDocumentType: 'Buchungsbeleg Ausgabe',
    counterparty: null,
    issuer: payingOffice,
    recipient: overrides.recipient === undefined ? member : overrides.recipient,
    affectedPersons: [...(overrides.affected ?? [member])],
    subjects: [...(overrides.affected ?? [member])],
    issueDate: '2025-06-04',
    subject: overrides.subject ?? 'Erstattung beruflicher Auslagen',
    suggestedGroups: ['P64'],
    suggestedPositions: [...(overrides.positions ?? ['P64.7'])],
    abstractTerms: ['Auslagenerstattung'],
    documentTypeSynonyms: ['Auslagenabrechnung'],
    additionalInformation: [
      `Auszahlung an ${overrides.recipient ?? member}`,
      ...(overrides.additional ?? []),
    ],
    secondaryInformation: [...(overrides.secondary ?? [])],
    actionRequired: overrides.actionRequired ?? null,
  };
}

function refundOcr(purpose: string, receipt = ''): string {
  return [
    'Buchungsbeleg Ausgabe',
    payingOffice,
    `Auszahlung an ${member}`,
    `Verwendungszweck ${purpose}`,
    'Belegdatum 04.06.2025',
    receipt,
  ]
    .filter(Boolean)
    .join('\n');
}

interface RunResult {
  readonly result: ClassificationResult;
  readonly trace: ReturnType<typeof createClassificationTrace>;
  readonly calls: number;
}

async function run(
  facts: Record<string, unknown>,
  ocr: string,
  expectedCode: string | null,
  selectedOptions: ClassifierOptions = options,
): Promise<RunResult> {
  const input = {
    today: '2026-12-18',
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
      const candidate = expectedCode
        ? payload.kandidaten?.find((item) =>
            item.path.some((part) => part.startsWith(`${expectedCode} `)),
          )
        : undefined;
      return Promise.resolve({
        content: JSON.stringify({ candidateId: candidate?.id ?? null, reason: 'Synthetisch' }),
      });
    },
    usage: () => ({ promptTokens: 0, completionTokens: 0 }),
  };
  const trace = createClassificationTrace(input, 'issue25-synthetic', plan.snapshot.commit);
  const result = await classifyDocument(
    input,
    plan,
    model,
    selectedOptions,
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

describe('Issue #25 – verbliebene Datumsfälle', () => {
  it.each([
    [
      'Januar',
      '2025',
      '2025-06-02',
      'Gehaltsmitteilung 123 456 000 für Januar 2025. 02.06.2025.',
      '2025-01-01',
    ],
    [
      'Januar',
      '2025',
      '2025-06-02',
      'Gehaltsmitteilung\n123 456 000\nfür Januar 2025\n02.06.2025',
      '2025-01-01',
    ],
    [
      'September',
      '2025',
      '2024-11-03',
      'Gehaltsmitteilung 123 456 000 für September 2025. 03.11.2024.',
      '2025-09-01',
    ],
    [
      'März',
      '2026',
      '2025-12-15',
      'Gehaltsmitteilung 123 456 000 für März 2026. 15.12.2025.',
      '2026-03-01',
    ],
  ])(
    '%s %s überschreibt ein neutrales Bestandsdatum',
    async (month, year, oldDate, ocr, expected) => {
      const { result, trace } = await run(salaryFacts({ issueDate: oldDate }), ocr, 'P64.4');
      expectClassified(result);
      expect(result.documentDate).toBe(expected);
      expect(result.documentDate).not.toBe(oldDate);
      expect(result.issueDateSource).toBe('abgeleitet:abrechnungsmonat');
      expect(result.title.startsWith(`P64.4_${expected.replaceAll('-', '')}`)).toBe(true);
      expect(expectDates(trace).ruleApplied).toBe(true);
      expect(expectDates(trace).ruleReason).toContain('angewendet');
    },
  );

  it('wendet die Regel auch bei abweichender Ausstellervariante an', async () => {
    const { result, trace } = await run(
      salaryFacts({ issueDate: '2025-06-02', issuer: 'Ev. Landeskirche in Württemberg' }),
      'Gehaltsmitteilung für September 2025. Ev. Landeskirche in Württemberg. 02.06.2025.',
      'P64.4',
    );
    expectClassified(result);
    expect(result.documentDate).toBe('2025-09-01');
    expect(expectDates(trace).ruleApplied).toBe(true);
  });

  it('lässt ein fachfremdes Altdatum mit anderer Rolle nicht gewinnen', async () => {
    const { result, trace } = await run(
      salaryFacts({ issueDate: '2024-11-03' }),
      'Gehaltsmitteilung für Januar 2025. Gültig ab 03.11.2024.',
      'P64.4',
    );
    expectClassified(result);
    expect(result.documentDate).toBe('2025-01-01');
    expect(expectDates(trace).discardedCandidates.join(' ')).toContain('andere Rolle');
  });

  it('behält ein tatsächlich belegtes Ausstellungsdatum', async () => {
    const { result, trace } = await run(
      salaryFacts({ issueDate: '2025-01-10' }),
      'Gehaltsmitteilung für Januar 2025. Ausgestellt am 10.01.2025.',
      'P64.4',
    );
    expectClassified(result);
    expect(result.documentDate).toBe('2025-01-10');
    expect(result.issueDateSource).toBe('explizit');
    expect(expectDates(trace).ruleApplied).toBe(false);
    expect(expectDates(trace).ruleReason).toContain('Ausstellungsdatum');
  });

  it('lässt eine abweichende Modellperiode ohne OCR-Beleg nicht gewinnen', async () => {
    const { result, trace } = await run(
      salaryFacts({ issueDate: null, referencePeriod: 'Dezember 2024', billingPeriod: null }),
      'Gehaltsmitteilung 123 456 000 für Januar 2025.',
      'P64.4',
    );
    expectClassified(result);
    expect(result.documentDate).toBe('2025-01-01');
    expect(expectDates(trace).ruleApplied).toBe(true);
  });

  it('bleibt datumsfrei, wenn zwei Abrechnungsmonate im OCR belegt sind', async () => {
    const { result, trace } = await run(
      salaryFacts({ issueDate: null, referencePeriod: 'Dezember 2024', billingPeriod: null }),
      'Gehaltsmitteilung für Januar 2025. Abrechnungszeitraum Dezember 2024.',
      'P64.4',
    );
    expectClassified(result);
    expect(result.documentDate).toBe('');
    expect(result.dateUncertain).toBe(true);
    expect(expectDates(trace).ruleReason).toContain('Mehr unterschiedliche');
  });

  it('erkennt einen zweiten Abrechnungsmonat auch außerhalb der Überschrift', async () => {
    const filler = 'x'.repeat(450);
    const { result, trace } = await run(
      salaryFacts(),
      `Gehaltsmitteilung für Juni 2025. Ausgestellt am 01.06.2025. ${filler} Abrechnungszeitraum Dezember 2024.`,
      'P64.4',
    );
    expectClassified(result);
    expect(result.documentDate).toBe('');
    expect(expectDates(trace).ruleReason).toContain('Mehr unterschiedliche');
  });

  it('setzt Datum und Titelpräfix im Paperless-AI-Vertrag konsistent', async () => {
    const { result } = await run(
      salaryFacts({ issueDate: '2025-06-02' }),
      'Gehaltsmitteilung für März 2026. 02.06.2025.',
      'P64.4',
    );
    expectClassified(result);
    const value = paperlessValue(result, paperlessAi411Schema);
    expect(value?.['document_date']).toBe('2026-03-01');
    expect(value?.['title']).toContain('P64.4_20260301');
  });

  it('zeigt den ausschlaggebenden Ablehnungsgrund datensparsam im Diagnoseexport', async () => {
    const { trace } = await run(
      salaryFacts({ issueDate: '2025-01-10' }),
      'Gehaltsmitteilung für Januar 2025. Ausgestellt am 10.01.2025.',
      'P64.4',
    );
    const exported = sanitizeDiagnosticTrace(trace, { includeFacts: true }) as {
      dates: { ruleApplied: boolean; ruleReason: string };
    };
    expect(exported.dates.ruleApplied).toBe(false);
    expect(exported.dates.ruleReason).toContain('Ausstellungsdatum');
    expect(JSON.stringify(exported.dates)).not.toContain('2025-01-10');
  });

  it('macht die Erstattungskonvention im Diagnoseexport sichtbar und maskiert sie ohne Fakten', async () => {
    const { trace } = await run(
      refundFacts(),
      refundOcr('Verauslagung', 'Kassenbon\nKaufgegenstand Werkzeug'),
      'P64.7',
    );
    const detailed = sanitizeDiagnosticTrace(trace, { includeFacts: true }) as {
      refund: { detected: boolean; settled: boolean; hintCodes: string[]; reason: string };
    };
    expect(detailed.refund.detected).toBe(true);
    expect(detailed.refund.settled).toBe(true);
    expect(detailed.refund.hintCodes).toContain('P64.7');
    expect(detailed.refund.reason).toContain('Buchungsbeleg');
    const redacted = sanitizeDiagnosticTrace(trace, { includeFacts: false }) as {
      refund: { detected: boolean; reason: string };
    };
    expect(redacted.refund.detected).toBe(true);
    expect(redacted.refund.reason).toBe('[redigiert]');
  });
});

const refundVariants = [
  {
    name: 'kurzer Beleg mit schwer lesbarem Zweck',
    purpose: 'unleserlich',
    receipt: '',
  },
  {
    name: 'Beleg mit Lebensmittelbon',
    purpose: 'Verauslagung',
    receipt: 'Kassenbon Lebensmittel\nKaufdatum 02.06.2025\nKaufgegenstand Lebensmittel',
  },
  {
    name: 'Beleg mit Möbelhausbon',
    purpose: 'Verauslagung',
    receipt: 'Möbelhausbon\nKaufdatum 02.06.2025\nKaufgegenstand Bürostuhl',
  },
  {
    name: 'Beleg mit Baumarktbon',
    purpose: 'Verauslagung',
    receipt: 'Baumarktbon\nKaufdatum 02.06.2025\nKaufgegenstand Werkzeug',
  },
] as const;

describe('Issue #25 – private Auslagennachweise', () => {
  it.each(refundVariants)('ordnet $name HTTP 200 und P64.7 zu', async (variant) => {
    const facts = refundFacts({ secondary: variant.receipt ? ['Kassenbon'] : [] });
    const { result, trace } = await run(
      facts,
      refundOcr(variant.purpose, variant.receipt),
      'P64.7',
    );
    expectClassified(result);
    expect(result.code).toBe('P64.7');
    expect(result.documentType).toBe('Abrechnung');
    expect(result.correspondent).toBe(payingOffice);
    expect(result.tags).not.toContain('dienstlich');
    expect(result.tags).not.toContain('Dienstlich – prüfen');
    expect(trace.refund?.detected).toBe(true);
    expect(trace.refund?.settled).toBe(true);
    expect(
      trace.classificationHints.some((hint) => hint.code === 'P64.7' && hint.usedInSelection),
    ).toBe(true);
  });

  it('behält den Kaufgegenstand als Betreffzusatz und trennt das Kaufdatum', async () => {
    const { result, trace } = await run(
      refundFacts(),
      refundOcr('Verauslagung', 'Kassenbon\nKaufdatum 02.06.2025\nKaufgegenstand Bürostuhl'),
      'P64.7',
    );
    expectClassified(result);
    expect(result.title).toContain('Kaufgegenstand Bürostuhl');
    expect(trace.refund?.reason).toContain('Buchungsbeleg');
    expect(result.documentDate).not.toBe('2025-06-02');
  });

  it('verwendet einen Antragstyp nur bei einem tatsächlichen Antrag', async () => {
    const { result } = await run(
      refundFacts({
        documentType: 'Erstattungsantrag',
        actionRequired: true,
        subject: 'Antrag auf Auslagenerstattung',
      }),
      refundOcr('Antrag auf Auslagenerstattung'),
      'P64.7',
    );
    expectClassified(result);
    expect(result.documentType).toBe('Antrag');
  });

  it('nennt den Händler des Anhangs nicht als Korrespondenten', async () => {
    const { result, trace } = await run(
      refundFacts({ additional: ['Händler Musterhandel'] }),
      refundOcr('Verauslagung', 'Möbelhausbon Musterhandel\nKaufdatum 02.06.2025'),
      'P64.7',
    );
    expectClassified(result);
    expect(result.correspondent).toBe(payingOffice);
    expect(trace.persons?.correspondent).toBe(payingOffice);
  });

  it('erfindet keinen Zahlungsstatus ohne Beleg', async () => {
    const { result } = await run(
      refundFacts({ actionRequired: null }),
      refundOcr('Verauslagung'),
      'P64.7',
    );
    expectClassified(result);
    expect(result.tags).not.toContain('Handlungsbedarf');
  });

  it('erkennt die Auszahlung auch bei Nennung nur im Hauptanliegen', async () => {
    const facts = {
      ...refundFacts({ recipient: null, affected: [] }),
      mainConcern: `Erstattung beruflicher Auslagen an ${member}`,
      additionalInformation: [],
      subjects: [],
    };
    const { result, trace } = await run(facts, refundOcr('Verauslagung'), 'P64.7');
    expectClassified(result);
    expect(result.code).toBe('P64.7');
    expect(trace.refund?.detected).toBe(true);
  });

  it('lässt einen nicht validierten Namen nicht über den Kaufgegenstand in den Titel gelangen', async () => {
    const configuredButUnvalidated: ClassifierOptions = {
      ...options,
      archiveMembers: [member, otherMember],
      aliases: { 'N. Beispiel': otherMember },
    };
    const { result } = await run(
      refundFacts(),
      refundOcr('Verauslagung', `Kassenbon\nKaufgegenstand Geschenk für ${otherMember}`),
      'P64.7',
      configuredButUnvalidated,
    );
    expectClassified(result);
    expect(result.title).not.toContain(otherMember);
    expect(result.title).toContain('Kaufgegenstand Geschenk');
  });

  it('behält den Prüfbedarf bei einem tatsächlich unbekannten Dokumenttyp', async () => {
    const facts = {
      ...refundFacts({ documentType: 'UnbekannterSonderbeleg' }),
      documentTypeSynonyms: [],
      preciseDocumentType: null,
    };
    const { result } = await run(facts, refundOcr('Verauslagung'), 'P64.7');
    expectClassified(result);
    expect(result.tags).toContain('Zuordnung prüfen');
    expect(result.documentType).toBe('Sonstiges');
  });

  it('lehnt denselben Bon ohne Buchungsbeleg ab', async () => {
    const { result, trace } = await run(
      refundFacts({
        documentType: 'Quittung',
        mainConcern: 'Privater Einkauf',
        recipient: null,
        affected: [],
        positions: [],
        secondary: ['Kassenbon'],
      }),
      'Kassenbon Lebensmittel\nKaufdatum 02.06.2025',
      null,
    );
    expect(result.kind).not.toBe('classified');
    expect(trace.refund?.detected).toBe(false);
  });

  it('lehnt eine Auszahlung an einen fremden Zahlungsempfänger ab', async () => {
    const { result, trace } = await run(
      refundFacts({
        recipient: 'Fremde Zahlungsempfängerin',
        affected: [],
        positions: [],
      }),
      refundOcr('Verauslagung').replaceAll(member, 'Fremde Zahlungsempfängerin'),
      null,
    );
    expect(result.kind).not.toBe('classified');
    expect(trace.refund?.detected).toBe(false);
  });

  it('behält einen rein institutionellen Beleg dienstlich', async () => {
    const { result, trace } = await run(
      refundFacts({
        privateContext: false,
        recipient: null,
        affected: [],
        positions: [],
      }),
      'Buchungsbeleg Ausgabe\nKirchliche Kasse Musterstadt\nVerwendungszweck Auslage',
      null,
    );
    expect(trace.refund?.detected).toBe(false);
    if (result.kind === 'classified') expect(result.tags).toContain('dienstlich');
  });

  it('vergibt Person und ACL nur bei belegter Rolle', async () => {
    const { result } = await run(refundFacts(), refundOcr('Verauslagung'), 'P64.7', personOptions);
    expectClassified(result);
    expect(result.personTags).toContain('Person-Mira');
    expect(result.aclTag).toBe('ACL-Christoph');
    expect(result.correspondent).not.toBe(member);
  });
});

describe('Issue #25 – OCR-Beleg und Metadaten', () => {
  it('löst einen praktisch unleserlichen Scan ohne Funktionsbeleg aus', async () => {
    const { result, trace } = await run(
      salaryFacts({ issueDate: '2025-06-01' }),
      'xxxx xxxx ???? #### %%',
      'P64.4',
    );
    expect(result.kind).toBe('review');
    expect(trace.validation.find((rule) => rule.id === 'ocr-function-evidence')?.passed).toBe(
      false,
    );
    expect(trace.modelCalls).toHaveLength(1);
  });

  it('erfindet bei unleserlichem Scan keine medizinische Funktion oder einen generischen Korrespondenten', async () => {
    const facts = {
      ...salaryFacts({ issueDate: null }),
      mainConcern: 'Medizinischer Bericht',
      documentType: 'Befundbericht',
      preciseDocumentType: null,
      issuer: 'Arztpraxis oder medizinische Einrichtung',
      searchTerms: ['Befundbericht'],
      suggestedGroups: ['P21'],
      suggestedPositions: ['P21.1'],
    };
    const { result, trace } = await run(facts, 'xxxx #### ???? ###', 'P21.1');
    expect(result.kind).toBe('review');
    expect(trace.persons).toBeNull();
  });

  it.each(['Arztpraxis oder medizinische Einrichtung', 'Mietfahrzeugvermieter'])(
    'verwirft die generische Rolle „%s“ als Korrespondenten',
    async (role) => {
      const facts = {
        ...salaryFacts({ issueDate: '2025-06-01', issuer: role }),
        mainConcern: 'Synthetische Mitteilung',
        documentType: 'Schreiben',
        preciseDocumentType: null,
        searchTerms: ['Synthetische Mitteilung'],
        abstractTerms: ['Synthetische Mitteilung'],
        suggestedGroups: ['P31'],
        suggestedPositions: [],
      };
      const { result, trace } = await run(facts, `Synthetische Mitteilung. ${role}.`, 'P31.1');
      expectClassified(result);
      expect(result.correspondent).toBeNull();
      expect(trace.persons?.evidenceRejections.join(' ')).toContain('generische Rolle');
    },
  );

  it('lässt lesbare kurze Belege weiterhin zu', async () => {
    const { result } = await run(
      salaryFacts({ issueDate: '2025-06-01' }),
      'Gehaltsmitteilung für Juni 2025. Ausgestellt am 01.06.2025.',
      'P64.4',
    );
    expectClassified(result);
    expect(result.documentDate).toBe('2025-06-01');
  });

  it('lässt einen lesbaren Kurzbeleg trotz des Wortes unleserlich zu', async () => {
    const { result } = await run(
      salaryFacts({ issueDate: '2025-06-01' }),
      'Unleserlich. Gehaltsmitteilung für Juni 2025. Ausgestellt am 01.06.2025.',
      'P64.4',
    );
    expectClassified(result);
    expect(result.documentDate).toBe('2025-06-01');
  });

  it('entfernt doppelte Namen und verwaiste Präpositionen aus dem Betreff', async () => {
    const facts = {
      ...salaryFacts({ issueDate: '2025-06-01' }),
      mainConcern: 'Arbeitsunfähigkeitsbescheinigung',
      documentType: 'Bescheinigung',
      preciseDocumentType: 'Arbeitsunfähigkeitsbescheinigung',
      issuer: payingOffice,
      affectedPersons: [member],
      subjects: [member],
      subject: 'Beispiel, Mira Arbeitsunfähigkeitsbescheinigung für Mira Beispiel',
      searchTerms: ['Arbeitsunfähigkeitsbescheinigung'],
      abstractTerms: ['Arbeitsunfähigkeitsbescheinigung'],
      suggestedGroups: ['P21'],
      suggestedPositions: ['P21.2'],
    };
    const { result, trace } = await run(
      facts,
      `Arbeitsunfähigkeitsbescheinigung für ${member}. Ausgestellt am 01.06.2025.`,
      'P21.1',
      personOptions,
    );
    expectClassified(result);
    expect(result.title).toContain('Arbeitsunfähigkeitsbescheinigung');
    expect(result.title).not.toContain('für Mira Beispiel');
    expect((result.title.match(/Beispiel/gu) ?? []).length).toBeLessThanOrEqual(1);
    expect(trace.titleWork?.fallbackUsed).toBe(false);
  });

  it('verhindert, dass ein nicht validierter Name im Betreff die Personenauflösung umgeht', async () => {
    const facts = {
      ...salaryFacts({ issueDate: '2025-06-01' }),
      subject: `${otherMember} Gehaltsmitteilung`,
      affectedPersons: [],
      subjects: [],
    };
    const unvalidatedOptions: ClassifierOptions = {
      ...personOptions,
      archiveMembers: [member, otherMember],
      aliases: { 'N. Beispiel': otherMember },
    };
    const { result } = await run(
      facts,
      'Gehaltsmitteilung für Juni 2025. Ausgestellt am 01.06.2025.',
      'P64.4',
      unvalidatedOptions,
    );
    expectClassified(result);
    expect(result.title).not.toContain(otherMember);
  });
});

describe('Issue #25 – fachliche Einzelakten und Typen', () => {
  const cases = [
    {
      name: 'Spendenbescheinigung',
      concern: 'Spendenbescheinigung über eine Zuwendung',
      type: 'Bescheinigung',
      group: 'P13',
      code: 'P13.1',
      canonical: 'Bescheinigung',
    },
    {
      name: 'Fahrschulnachweis',
      concern: 'Fahrschulnachweis der Ausbildung',
      type: 'Fahrschulnachweis',
      group: 'P83',
      code: 'P83.1',
      canonical: 'Bescheinigung',
    },
    {
      name: 'Lohnsteuerbescheinigung',
      concern: 'Lohnsteuerbescheinigung für das Jahr',
      type: 'Lohnsteuerbescheinigung',
      group: 'P33',
      code: 'P33.1',
      canonical: 'Bescheinigung',
    },
    {
      name: 'OP-Bericht',
      concern: 'OP-Bericht zur Kontoführung',
      type: 'OP-Bericht',
      group: 'P31',
      code: 'P31.2',
      canonical: 'Abrechnung',
    },
    {
      name: 'Mietwagenvertrag',
      concern: 'Mietwagenvertrag über ein Mietfahrzeug',
      type: 'Kfz-Mietvertrag',
      group: 'P55',
      code: 'P55.1',
      canonical: 'Vertrag',
    },
  ] as const;

  it.each(cases)('löst $name fachlich auf', async (item) => {
    const facts = {
      ...salaryFacts({ issueDate: '2025-06-01' }),
      mainConcern: item.concern,
      documentType: item.type,
      preciseDocumentType: null,
      searchTerms: [item.name],
      abstractTerms: [item.name],
      suggestedGroups: [item.group],
      suggestedPositions: [],
      subject: item.name,
    };
    const { result } = await run(facts, `${item.name}. Ausgestellt am 01.06.2025.`, item.code);
    expectClassified(result);
    expect(result.code).toBe(item.code);
    expect(result.documentType).toBe(item.canonical);
    const resolved = resolveDocumentType(item.type, [], plan.snapshot);
    expect(resolved.canonical).toBe(item.canonical);
  });

  it('bietet eine Fahrzeug-Einzelakte nur bei eindeutigem Objektbezug an', async () => {
    const facts = {
      ...salaryFacts({ issueDate: '2025-06-01' }),
      mainConcern: 'Fahrzeugbestellung',
      documentType: 'Auftragsbestätigung',
      preciseDocumentType: null,
      searchTerms: ['Fahrzeugbestellung'],
      suggestedGroups: ['P51'],
      suggestedPositions: [],
      objects: ['Synthetisches Referenzfahrzeug'],
    };
    const { result } = await run(
      facts,
      'Fahrzeugbestellung. Ausgestellt am 01.06.2025.',
      'P51.1-001',
    );
    expectClassified(result);
    expect(result.code).toBe('P51.1-001');
  });
});

describe('Issue #25 – HTTP-Vertrag', () => {
  const config = (): AppConfig =>
    ({
      CLASSIFIER_ENABLED: true,
      CLASSIFIER_TOKEN: token,
      KI_API_KEY: 'synthetic-ki-key',
      KI_BASE_URL: 'https://api.mistral.ai/v1',
      CLASSIFIER_MODEL: 'synthetic-model',
      CLASSIFIER_MAX_CANDIDATES: 12,
      CLASSIFIER_MODE: 'strict',
      CLASSIFIER_ARCHIVE_MEMBERS: JSON.stringify([member]),
      CLASSIFIER_ALIASES: JSON.stringify({ 'M. Beispiel': member }),
      CLASSIFIER_PERSONS: JSON.stringify([person]),
    }) as AppConfig;

  const body = (
    withCorrespondent: 'none' | 'optional' | 'required',
    ocr = refundOcr('Verauslagung', 'Kassenbon\nKaufdatum 02.06.2025\nKaufgegenstand Werkzeug'),
  ): Record<string, unknown> => {
    const properties: Record<string, unknown> = { ...paperlessAi411Schema.properties };
    const required = [...paperlessAi411Schema.required];
    if (withCorrespondent !== 'none') {
      properties['correspondent'] =
        withCorrespondent === 'optional'
          ? { type: 'string' }
          : { type: 'string', enum: [payingOffice] };
      if (withCorrespondent === 'required') required.push('correspondent');
    }
    return {
      model: 'aktenplan-classifier',
      stream: false,
      messages: [
        { role: 'system', content: 'Analysiere das Dokument.' },
        {
          role: 'user',
          content: `Today's date: 2026-12-18\n\nDocument content:\n"""\n${ocr}\n"""`,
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

  afterEach(() => vi.unstubAllGlobals());

  const stubModel = (
    facts: Record<string, unknown> = refundFacts(),
    selection: Record<string, unknown> = { candidateId: 'c1', reason: 'Synthetisch' },
  ): void => {
    let index = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(() => {
        index += 1;
        const content = index === 1 ? JSON.stringify(facts) : JSON.stringify(selection);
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

  it.each(refundVariants)('liefert für $name HTTP 200 mit P64.7', async (variant) => {
    stubModel(refundFacts({ secondary: variant.receipt ? ['Kassenbon'] : [] }));
    const app = Fastify({ logger: false });
    registerClassifierRoutes(app, config(), () => plan);
    const response = await app.inject({
      method: 'POST',
      url: '/v1/chat/completions',
      headers: { authorization: `Bearer ${token}` },
      payload: body('optional', refundOcr(variant.purpose, variant.receipt)),
    });
    expect(response.statusCode, response.body).toBe(200);
    const parsed = JSON.parse(response.body) as {
      choices: Array<{ message: { content: string } }>;
    };
    const output = JSON.parse(parsed.choices[0]?.message.content ?? '{}') as Record<
      string,
      unknown
    >;
    expect(output['title']).toContain('P64.7_');
    expect(output['document_date']).toBe('2025-06-04');
    expect(JSON.stringify(output)).toContain('P64.7');
    expect(JSON.stringify(output)).not.toContain('Dienstlich – prüfen');
    await app.close();
  });

  it.each([
    {
      name: 'Bon ohne Buchungsbeleg',
      facts: refundFacts({
        documentType: 'Quittung',
        mainConcern: 'Privater Einkauf',
        recipient: null,
        affected: [],
        positions: [],
        secondary: ['Kassenbon'],
      }),
      ocr: 'Kassenbon Lebensmittel\nKaufdatum 02.06.2025',
    },
    {
      name: 'fremder Zahlungsempfänger',
      facts: refundFacts({
        recipient: 'Fremde Zahlungsempfängerin',
        affected: [],
        positions: [],
      }),
      ocr: refundOcr('Verauslagung').replaceAll(member, 'Fremde Zahlungsempfängerin'),
    },
  ])('vergibt bei $name keine private Erstattung', async (item) => {
    stubModel(item.facts, { candidateId: null, reason: 'Synthetisch' });
    const app = Fastify({ logger: false });
    registerClassifierRoutes(app, config(), () => plan);
    const response = await app.inject({
      method: 'POST',
      url: '/v1/chat/completions',
      headers: { authorization: `Bearer ${token}` },
      payload: body('optional', item.ocr),
    });
    expect(response.statusCode, response.body).toBe(422);
    const error = (JSON.parse(response.body) as { error: { code: string } }).error;
    expect(error.code).toBe('classification_review_required');
    expect(response.body).not.toContain('P64.7');
    await app.close();
  });

  it('meldet einen verpflichtenden Korrespondenten bei generischer Rolle präzise als 422', async () => {
    stubModel({
      ...salaryFacts({ issueDate: '2025-06-01', issuer: 'Mietfahrzeugvermieter' }),
      mainConcern: 'Synthetische Mitteilung',
      documentType: 'Schreiben',
      preciseDocumentType: null,
      abstractTerms: ['Synthetische Mitteilung'],
      suggestedGroups: ['P31'],
      suggestedPositions: [],
    });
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

describe('Issue #25 – Tag-Ableitung ohne pauschalen Diensthinweis', () => {
  const proposal = (facts: Record<string, unknown>): ReturnType<typeof deriveTags> => {
    const typed = {
      ...shared,
      mainConcern: 'Synthetischer Vorgang',
      documentType: 'Synthetischer Beleg',
      privateContext: true,
      ...facts,
    };
    const resolved = resolveDocumentType(String(typed['documentType']), [], plan.snapshot);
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
      '2026-12-18',
      plan.snapshot,
    );
  };

  it('gibt einem kirchlichen Formular ohne Erstattungsbeleg weiterhin einen Prüfhinweis', () => {
    const tags = proposal({
      mainConcern: 'Kirchlicher Buchungsbeleg',
      documentType: 'Buchungsbestätigung',
    });
    expect(tags.tags).toContain('Dienstlich – prüfen');
  });

  it('behält dienstliche Originale ohne private Auszahlung dienstlich', () => {
    const tags = proposal({ privateContext: false, mainConcern: 'Dienstliche Reisekosten' });
    expect(tags.tags).toContain('dienstlich');
  });
});
