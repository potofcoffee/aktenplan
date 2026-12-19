import { beforeAll, describe, expect, it } from 'vitest';
import { createPlanService, type PlanService } from '../../src/data/index.js';
import { loadSnapshot } from '../../src/data/loader.js';
import { buildCompactPlanOverview } from '../../src/classifier/prompt.js';
import { classifyDocument } from '../../src/classifier/pipeline.js';
import { syntheticOcr } from './ocr-fixture.js';
import {
  createClassificationTrace,
  type ClassificationResult,
  type ClassifierOptions,
  type ClassificationTrace,
  type ModelClient,
} from '../../src/classifier/types.js';

interface Offered {
  readonly id: string;
  readonly code: string;
  readonly path: readonly string[];
}
interface SelectionResponse {
  readonly candidateId: string | null;
  readonly reason: string;
  readonly ambiguous?: boolean;
  readonly alternativeCandidateId?: string | null;
}
type Selector = (offered: readonly Offered[]) => SelectionResponse;

let plan: PlanService;
beforeAll(async () => {
  plan = createPlanService(
    await loadSnapshot('test/fixtures/classifier-fachlich', 'fachlich-commit'),
  );
});

const options: ClassifierOptions = {
  mode: 'strict',
  maxCandidates: 12,
  archiveMembers: ['Erika Muster'],
  aliases: { 'Erika Muster': 'Muster, Erika' },
  timeoutMs: 60_000,
  temperature: 0,
  archiveFamily: 'Fischer',
};

function baseFacts(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    mainConcern: 'Synthetischer Vorgang',
    searchTerms: ['Synthetischer Vorgang'],
    documentType: 'Synthetischer Beleg',
    language: 'de',
    direction: 'unknown',
    counterparty: null,
    subjects: [],
    issueDate: '2026-06-01',
    referencePeriod: null,
    subject: 'Synthetischer Vorgang',
    additionalInformation: [],
    objects: [],
    privateContext: false,
    ambiguous: false,
    events: [],
    abstractTerms: [],
    concreteTerms: [],
    documentTypeSynonyms: [],
    suggestedGroups: [],
    groupRationale: '',
    secondaryInformation: [],
    ...overrides,
  };
}

function selectCode(code: string): Selector {
  return (offered) => ({
    candidateId: offered.find((item) => item.path.at(-1)?.startsWith(`${code} `))?.id ?? null,
    reason: 'Synthetische fachliche Begründung',
  });
}

function fakeModel(
  extraction: Record<string, unknown>,
  selector: Selector,
): {
  readonly client: ModelClient;
  readonly captured: Array<readonly { role: 'system' | 'user'; content: string }[]>;
} {
  const captured: Array<readonly { role: 'system' | 'user'; content: string }[]> = [];
  let call = 0;
  const client: ModelClient = {
    complete(messages) {
      captured.push(messages);
      call += 1;
      if (call === 1)
        return Promise.resolve({
          content: JSON.stringify(extraction),
          promptTokens: 20,
          completionTokens: 10,
        });
      const payload = JSON.parse(messages[1]?.content ?? '{}') as {
        kandidaten?: readonly Offered[];
      };
      const answer: SelectionResponse = selector(payload.kandidaten ?? []);
      return Promise.resolve({
        content: JSON.stringify(answer),
        promptTokens: 12,
        completionTokens: 6,
      });
    },
    usage: () => ({ promptTokens: call * 10, completionTokens: call * 5 }),
  };
  return { client, captured };
}

interface RunResult {
  readonly result: ClassificationResult;
  readonly trace: ClassificationTrace;
  readonly captured: Array<readonly { role: 'system' | 'user'; content: string }[]>;
}

async function run(
  extraction: Record<string, unknown>,
  selector: Selector = selectCode('P64.4'),
  overrides: Partial<ClassifierOptions> = {},
): Promise<RunResult> {
  const model = fakeModel(extraction, selector);
  const trace = createClassificationTrace(
    {
      today: '2026-12-16',
      fileName: 'synthetisch.txt',
      content: `${syntheticOcr(extraction)} NICHT AN DIE AUSWAHL WEITERGEBEN`,
      paperlessInstructions: 'Metadatenhinweis',
    },
    'synthetic-model',
    'fachlich-commit',
  );
  const result = await classifyDocument(
    {
      today: '2026-12-16',
      fileName: 'synthetisch.txt',
      content: `${syntheticOcr(extraction)} NICHT AN DIE AUSWAHL WEITERGEBEN`,
      paperlessInstructions: 'Metadatenhinweis',
    },
    plan,
    model.client,
    { ...options, ...overrides },
    new AbortController().signal,
    trace,
  );
  return { result, trace, captured: model.captured };
}

describe('Fachliche Überarbeitung der Klassifikationspipeline', () => {
  it('erzeugt die vollständige Übersicht mit Untergruppen, ohne Einzelakten und Stichwortlisten', () => {
    const overview = buildCompactPlanOverview(plan.snapshot);
    expect(overview.text).toContain('P21 Medizinische Versorgung');
    expect(overview.text).toContain('P21.1 Befundberichte');
    expect(overview.text).toContain('P64.4 Entgelt und Bezüge');
    expect(overview.text).not.toContain('P51.1-001');
    expect(overview.text).not.toContain('Gehaltsabrechnung:');
    expect(overview.entries).toBe(
      plan.snapshot.nodes.filter((node) => node.kind !== 'file').length,
    );
    expect(overview.truncated).toBe(false);
  });

  it('klassifiziert einen ärztlichen Befundbericht über abstrakte Kategorien', async () => {
    const { result, trace } = await run(
      baseFacts({
        mainConcern: 'Ärztlicher Befundbericht',
        documentType: 'Arztbericht',
        searchTerms: ['Diagnose Alpha', 'Medikament Beta', 'Untersuchung Gamma'],
        abstractTerms: ['ärztlicher Befund', 'medizinischer Bericht', 'medizinische Versorgung'],
        concreteTerms: ['Diagnose Alpha', 'Medikament Beta'],
        suggestedGroups: ['P21'],
        groupRationale: 'Medizinischer Befundbericht des privaten Archivs.',
      }),
      selectCode('P21.1'),
    );
    expect(result.kind).toBe('classified');
    if (result.kind !== 'classified') return;
    expect(result.code).toBe('P21.1');
    expect(trace.search.candidates.some((candidate) => candidate.code === 'P21.1')).toBe(true);
    expect(
      trace.search.candidates.some((candidate) => candidate.origins.includes('hierarchie')),
    ).toBe(true);
  });

  it('klassifiziert einen Fahrzeugmietvertrag trotz Versicherungsbedingungen als Mietfahrzeug', async () => {
    const { result, trace } = await run(
      baseFacts({
        mainConcern: 'Mietvertrag für einen Transporter',
        documentType: 'Mietvertrag',
        searchTerms: ['Mietvertrag', 'Versicherungsbedingungen'],
        abstractTerms: ['Mietfahrzeuge', 'Mobilität'],
        concreteTerms: ['Transporter', 'Versicherungsbedingungen'],
        suggestedGroups: ['P55'],
      }),
      selectCode('P55.2'),
    );
    expect(result.kind).toBe('classified');
    if (result.kind !== 'classified') return;
    expect(result.code).toBe('P55.2');
    expect(result.candidates.map((candidate) => candidate.code)).not.toContain('P51.2');
    expect(trace.validation.some((rule) => rule.id === 'plausibility' && rule.passed)).toBe(true);
  });

  it('behält eine Gehaltsabrechnung bei lexikalischem Gleichstand und Versicherungsbeiträgen', async () => {
    const { result, trace } = await run(
      baseFacts({
        mainConcern: 'Gehaltsabrechnung',
        documentType: 'Gehaltsabrechnung',
        documentTypeSynonyms: ['Entgeltabrechnung'],
        searchTerms: ['Gehaltsabrechnung', 'Krankenversicherungsbeitrag'],
        abstractTerms: ['Besoldung', 'Entgelt'],
        concreteTerms: ['Krankenversicherungsbeitrag'],
        secondaryInformation: ['Krankenversicherung'],
        suggestedGroups: ['P64'],
      }),
      selectCode('P64.4'),
    );
    expect(result.kind).toBe('classified');
    if (result.kind !== 'classified') return;
    expect(result.code).toBe('P64.4');
    expect(result.candidates.map((candidate) => candidate.code)).not.toContain('P51.2');
    expect(trace.validation.some((rule) => rule.passed === false)).toBe(false);
    expect(
      trace.validation.some((rule) =>
        ['minimum-evidence', 'strongest-evidence', 'evidence-tie'].includes(rule.id),
      ),
    ).toBe(false);
  });

  it('begrenzt mehr als zwölf Suchbegriffe unter Bevorzugung abstrakter Begriffe', async () => {
    const { result, trace } = await run(
      baseFacts({
        searchTerms: Array.from({ length: 15 }, (_, index) => `Nebendetail ${index + 1}`),
        abstractTerms: ['abstrakter Hauptbegriff'],
        documentType: 'Gehaltsabrechnung',
        mainConcern: 'Gehaltsabrechnung',
        suggestedGroups: ['P64'],
      }),
      selectCode('P64.4'),
    );
    expect(result.kind).toBe('classified');
    expect(trace.facts?.searchTerms).toHaveLength(12);
    expect(trace.facts?.searchTerms[0]).toBe('abstrakter Hauptbegriff');
    expect(trace.normalizationWarnings.some((warning) => warning.includes('auf 12 begrenzt'))).toBe(
      true,
    );
  });

  it('verwirft eine überlange Uhrzeit, ohne die Klassifikation zu blockieren', async () => {
    const { result, trace } = await run(
      baseFacts({
        mainConcern: 'Gehaltsabrechnung',
        documentType: 'Gehaltsabrechnung',
        suggestedGroups: ['P64'],
        events: [
          {
            title: 'Besprechung',
            date: '2026-12-20',
            time: '09:30:00 Uhr am Dienstagmorgen',
            kind: 'Termin',
          },
        ],
      }),
      selectCode('P64.4'),
    );
    expect(result.kind).toBe('classified');
    expect(trace.facts?.events).toHaveLength(0);
    expect(
      trace.normalizationWarnings.some((warning) => warning.includes('ungültiger Uhrzeit')),
    ).toBe(true);
  });

  it('verwirft einen ungültigen Einzeltermin und behält gültige Termine', async () => {
    const { result } = await run(
      baseFacts({
        mainConcern: 'Gehaltsabrechnung',
        documentType: 'Gehaltsabrechnung',
        suggestedGroups: ['P64'],
        events: [
          { title: 'Gültiger Termin', date: '2027-01-10', time: '10:30', kind: 'Termin' },
          { title: 'Unbekannte Art', date: '2027-01-11', time: '11:00', kind: 'Sonstiges' },
        ],
      }),
      selectCode('P64.4'),
    );
    expect(result.kind).toBe('classified');
    if (result.kind !== 'classified') return;
    expect(result.events).toEqual([
      { title: 'Gültiger Termin', date: '2027-01-10', time: '10:30', kind: 'Termin' },
    ]);
  });

  it('unterstützt einen gültigen ganztägigen Termin', async () => {
    const { result } = await run(
      baseFacts({
        mainConcern: 'Gehaltsabrechnung',
        documentType: 'Gehaltsabrechnung',
        suggestedGroups: ['P64'],
        events: [{ title: 'Ganztägige Frist', date: '2027-02-01', time: '', kind: 'Frist' }],
      }),
      selectCode('P64.4'),
    );
    expect(result.kind).toBe('classified');
    if (result.kind !== 'classified') return;
    expect(result.events).toEqual([
      { title: 'Ganztägige Frist', date: '2027-02-01', time: '', kind: 'Frist' },
    ]);
  });

  it('verwirft vergangene Ereignisse als Termine', async () => {
    const { result, trace } = await run(
      baseFacts({
        mainConcern: 'Gehaltsabrechnung',
        documentType: 'Gehaltsabrechnung',
        suggestedGroups: ['P64'],
        events: [{ title: 'Vertragsunterzeichnung', date: '2026-01-05', time: '', kind: 'Termin' }],
      }),
      selectCode('P64.4'),
    );
    expect(result.kind).toBe('classified');
    expect(trace.facts?.events).toHaveLength(0);
    expect(
      trace.normalizationWarnings.some((warning) => warning.includes('vergangene Termine')),
    ).toBe(true);
  });

  it('löst einen Personennamen mit Anrede deterministisch auf', async () => {
    const { result } = await run(
      baseFacts({
        mainConcern: 'Gehaltsabrechnung',
        documentType: 'Gehaltsabrechnung',
        subjects: ['Frau Dr. Erika Muster'],
        suggestedGroups: ['P64'],
      }),
      selectCode('P64.4'),
    );
    expect(result.kind).toBe('classified');
    if (result.kind !== 'classified') return;
    expect(result.title).toContain('Muster, Erika');
  });

  it('verwendet nur tatsächlich betroffene Archivpersonen', async () => {
    const { result } = await run(
      baseFacts({
        mainConcern: 'Gehaltsabrechnung',
        documentType: 'Gehaltsabrechnung',
        subjects: ['Erika Muster', 'Herr Thomas Schmidt'],
        suggestedGroups: ['P64'],
      }),
      selectCode('P64.4'),
    );
    expect(result.kind).toBe('classified');
    if (result.kind !== 'classified') return;
    expect(result.title).toContain('Muster, Erika');
    expect(result.title).not.toContain('Schmidt');
  });

  it('stellt einen gemeinsamen Familienbezug als Familie dar', async () => {
    const { result } = await run(
      baseFacts({
        mainConcern: 'Familienunterlagen',
        documentType: 'Sammelmappe',
        subjects: ['Familie Fischer'],
        objects: ['Familienmappe'],
        suggestedGroups: ['P13'],
      }),
      () => ({ candidateId: 'c1', reason: 'Familienbezug' }),
    );
    expect(result.kind).toBe('classified');
    if (result.kind !== 'classified') return;
    expect(result.title).toContain('Familie Fischer');
    expect(result.title).not.toContain('Fischer, Familie');
  });

  it('entfernt eine doppelte Namensangabe aus dem Betreff', async () => {
    const { result } = await run(
      baseFacts({
        mainConcern: 'Gehaltsabrechnung',
        documentType: 'Gehaltsabrechnung',
        subjects: ['Erika Muster'],
        subject: 'Erika Muster Gehaltsabrechnung Juni 2026',
        suggestedGroups: ['P64'],
      }),
      selectCode('P64.4'),
    );
    expect(result.kind).toBe('classified');
    if (result.kind !== 'classified') return;
    expect(result.title.match(/Muster/gu)).toHaveLength(1);
    expect(result.title).toContain('Gehaltsabrechnung Juni 2026');
  });

  it('verwirft eine ungültige Sachgruppenvorauswahl und lässt die lexikalische Suche greifen', async () => {
    const { result, trace } = await run(
      baseFacts({
        mainConcern: 'Gehaltsabrechnung',
        documentType: 'Gehaltsabrechnung',
        suggestedGroups: ['P99', 'P64'],
      }),
      selectCode('P64.4'),
    );
    expect(result.kind).toBe('classified');
    expect(trace.suggestedGroups?.invalid).toContain('P99');
    expect(trace.suggestedGroups?.valid).toContain('P64');
    expect(
      trace.normalizationWarnings.some((warning) => warning.includes('ungültige Vorschläge')),
    ).toBe(true);
  });

  it('bevorzugt eine passende Einzelakte bei eindeutigem Objektbezug', async () => {
    const { result, trace } = await run(
      baseFacts({
        mainConcern: 'Fahrzeugbestellung',
        documentType: 'Bestellung',
        searchTerms: ['Fahrzeugbestellung'],
        objects: ['Synthetische Fahrzeugbestellung'],
        suggestedGroups: ['P51'],
      }),
      selectCode('P51.1-001'),
    );
    expect(result.kind).toBe('classified');
    if (result.kind !== 'classified') return;
    expect(result.code).toBe('P51.1-001');
    expect(
      trace.search.candidates.find((candidate) => candidate.code === 'P51.1-001')?.origins,
    ).toContain('einzelakte');
  });

  it('bietet eine Einzelakte ohne ausreichenden Objektbezug gar nicht erst an', async () => {
    const { result, trace } = await run(
      baseFacts({
        mainConcern: 'Fahrzeugbestellung',
        documentType: 'Bestellung',
        searchTerms: ['Fahrzeugbestellung'],
        suggestedGroups: ['P51'],
      }),
      selectCode('P51.1-001'),
    );
    expect(result.kind).toBe('review');
    expect(result.kind !== 'classified' || result.code !== 'P51.1-001').toBe(true);
    expect(
      trace.search.filtered.some(
        (entry) =>
          entry.code === 'P51.1-001' &&
          entry.reason.includes('Einzelakte ohne konkreten Objektbezug'),
      ),
    ).toBe(true);
  });

  it('führt eine tatsächliche fachliche Mehrdeutigkeit zur manuellen Prüfung', async () => {
    const { result, trace } = await run(
      baseFacts({
        mainConcern: 'Gehaltsabrechnung',
        documentType: 'Gehaltsabrechnung',
        suggestedGroups: ['P64'],
      }),
      (offered) => ({
        candidateId: offered[0]?.id ?? null,
        reason: 'Zwei Positionen gleich plausibel',
        ambiguous: true,
      }),
    );
    expect(result.kind).toBe('review');
    expect(trace.selection?.rejectionReasons).toContain('Fachliche Mehrdeutigkeit');
  });

  it('führt eine von der Extraktion festgestellte Mehrdeutigkeit zur manuellen Prüfung', async () => {
    const { result, trace } = await run(
      baseFacts({
        mainConcern: 'Unklarer Vorgang',
        documentType: 'Unbekannt',
        ambiguous: true,
      }),
      selectCode('P64.4'),
    );
    expect(result.kind).toBe('review');
    expect(trace.modelCalls).toHaveLength(1);
  });

  it('lehnt eine Enthaltung und eine ungültige Kandidaten-ID kontrolliert ab', async () => {
    const abstain = await run(
      baseFacts({ mainConcern: 'Unbekannt', documentType: 'Beleg' }),
      () => ({
        candidateId: null,
        reason: 'Kein Treffer',
      }),
    );
    expect(abstain.result.kind).toBe('review');
    const invented = await run(
      baseFacts({ mainConcern: 'Gehaltsabrechnung', suggestedGroups: ['P64'] }),
      () => ({
        candidateId: 'P064.4',
        reason: 'Erfundenes Aktenzeichen',
      }),
    );
    expect(invented.result.kind).toBe('review');
    expect(invented.trace.selection?.code).toBeNull();
  });

  it('entfernt unnötige personenbezogene Identifikationsnummern vor der zweiten Stufe', async () => {
    const { result, trace, captured } = await run(
      baseFacts({
        mainConcern: 'Gehaltsabrechnung',
        documentType: 'Gehaltsabrechnung',
        suggestedGroups: ['P64'],
        additionalInformation: ['Steuer-ID 12 345 678 901', 'SV-Nummer AB123456789'],
        counterparty: 'Beispielwerk, IBAN DE89 3704 0044 0532 0130 00',
        subject: 'Gehaltsabrechnung mit Steuer-ID 12 345 678 901',
      }),
      selectCode('P64.4'),
    );
    expect(result.kind).toBe('classified');
    const selectionPayload = captured[1]?.[1]?.content ?? '';
    expect(selectionPayload).not.toContain('12 345 678 901');
    expect(selectionPayload).not.toContain('DE89');
    expect(selectionPayload).not.toContain('SYNTHETISCHER OCR-TEXT');
    expect(selectionPayload).not.toContain('Beispielwerk');
    expect(JSON.stringify(trace.facts)).not.toContain('Steuer-ID');
    expect(
      trace.normalizationWarnings.some((warning) => warning.includes('Identifikationsmerkmale')),
    ).toBe(true);
  });

  it('gibt das erwartete Aktenzeichen nicht an die Modellprompts weiter', async () => {
    const { captured, trace } = await run(
      baseFacts({ mainConcern: 'Gehaltsabrechnung', suggestedGroups: ['P64'] }),
      selectCode('P64.4'),
    );
    trace.expected = { code: 'P99.9', matches: false };
    const prompts = captured
      .flatMap((messages) => messages.map((message) => message.content))
      .join('\n');
    expect(prompts).not.toContain('P99.9');
  });
});
