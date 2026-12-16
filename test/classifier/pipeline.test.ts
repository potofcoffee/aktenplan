import { beforeAll, describe, expect, it } from 'vitest';
import { loadSnapshot } from '../../src/data/loader.js';
import { createPlanService, type PlanService } from '../../src/data/index.js';
import { parsePaperlessInput } from '../../src/classifier/prompt.js';
import { classifyDocument } from '../../src/classifier/pipeline.js';
import type { ClassifierOptions, ModelClient } from '../../src/classifier/types.js';

let plan: PlanService;
beforeAll(async () => {
  plan = createPlanService(await loadSnapshot('test/fixtures/classifier', 'synthetic-commit'));
});

const options: ClassifierOptions = {
  maxCandidates: 12,
  archiveMembers: ['Erika Muster'],
  aliases: { 'Erika Muster': 'Muster, Erika' },
  timeoutMs: 60_000,
};

function facts(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    mainConcern: 'Gehaltsmitteilung und Entgeltabrechnung',
    searchTerms: ['Gehaltsmitteilung', 'Entgelt', 'Lohnsteuer'],
    documentType: 'Gehaltsmitteilung',
    language: 'de',
    direction: 'incoming',
    counterparty: 'Beispielwerk',
    subjects: ['Erika Muster'],
    issueDate: '2026-06-01',
    referencePeriod: 'Juni 2026',
    subject: 'Gehaltsmitteilung Juni 2026',
    additionalInformation: ['Versicherungsabzüge'],
    objects: [],
    privateContext: false,
    ambiguous: false,
    events: [],
    ...overrides,
  };
}

function fakeModel(extracted: unknown, selected: unknown): ModelClient {
  const outputs = [JSON.stringify(extracted), JSON.stringify(selected)];
  let call = 0;
  return {
    complete(): Promise<{ content: string; promptTokens: number; completionTokens: number }> {
      return Promise.resolve({
        content: outputs[call++] ?? '{}',
        promptTokens: 10,
        completionTokens: 5,
      });
    },
    usage(): { promptTokens: number; completionTokens: number } {
      return { promptTokens: call * 10, completionTokens: call * 5 };
    },
  };
}

const input = {
  today: '2026-07-30',
  fileName: 'scan-20260730.pdf',
  content: 'Gehaltsmitteilung Juni 2026. Ausgestellt am 01.06.2026 für Erika Muster.',
  paperlessInstructions: 'Bevorzugte Kurzbezeichnung im Titel.',
};

describe('Parser und Klassifikationskern', () => {
  it('erhält innere Anführungszeichen und erkennt den festen Dokumentrahmen', () => {
    const parsed = parsePaperlessInput(
      'Today\'s date: 2026-07-30\nOriginal file name: scan.pdf\n\nDocument content:\n"""\nText """mit Zitat""" bleibt"\n"""',
    );
    expect(parsed?.content).toBe('Text """mit Zitat""" bleibt"');
    expect(
      parsePaperlessInput(
        'Today\'s date: 2026-07-30\n\nDocument content:\n"""\nx\n"""',
        'Hinweis für Dokumenttyp',
      )?.paperlessInstructions,
    ).toBe('Hinweis für Dokumenttyp');
    expect(
      parsePaperlessInput('Today\'s date: 2026-02-30\n\nDocument content:\n"""\nx\n"""'),
    ).toBeNull();
    expect(parsePaperlessInput('OCR: beliebiges Format')).toBeNull();
  });

  it('ordnet die synthetische Gehaltsmitteilung P64.4 mit dem Ausstellungsdatum zu', async () => {
    const result = await classifyDocument(
      input,
      plan,
      fakeModel(facts(), { candidateId: 'c1', reason: 'Entgeltabrechnung' }),
      options,
      new AbortController().signal,
    );
    expect(result.kind).toBe('classified');
    if (result.kind !== 'classified') return;
    expect(result.code).toBe('P64.4');
    expect(result.candidates.map((candidate) => candidate.code)).toContain('P64.4');
    expect(result.candidates.map((candidate) => candidate.code)).not.toContain('P64.3');
    expect(result.title).toBe('P64.4_20260601 Muster, Erika Gehaltsmitteilung Juni 2026');
    expect(result.documentDate).toBe('2026-06-01');
    expect(result.correspondent).toBe('Beispielwerk');
    expect(result.customFields).toEqual([{ field_name: 'Aktenzeichen', value: 'P64.4' }]);
  });

  it('lehnt fremde Kurz-IDs und erfundene Aktenzeichen ohne Reparatur ab', async () => {
    const result = await classifyDocument(
      input,
      plan,
      fakeModel(facts(), { candidateId: 'P064.4', reason: 'erfunden' }),
      options,
      new AbortController().signal,
    );
    expect(result.kind).toBe('review');
  });

  it('meldet einen gültigen, aber fachlich unpassenden IT-Treffer mit Evidenzprüfung', async () => {
    const outputs = [JSON.stringify(facts({ searchTerms: ['Gehaltsmitteilung', 'IT-Projekt'] }))];
    const model: ModelClient = {
      complete(messages): Promise<{ content: string }> {
        if (outputs.length) return Promise.resolve({ content: outputs.shift() ?? '{}' });
        const request = JSON.parse(messages[1]?.content ?? '{}') as {
          candidates?: Array<{ id: string; path: string[] }>;
        };
        const candidate = request.candidates?.find((item) =>
          item.path.some((part) => part.startsWith('P64.3 ')),
        );
        return Promise.resolve({
          content: JSON.stringify({
            candidateId: candidate?.id ?? 'missing',
            reason: 'IT-Projekt',
          }),
        });
      },
      usage(): { promptTokens: number; completionTokens: number } {
        return { promptTokens: 0, completionTokens: 0 };
      },
    };
    const result = await classifyDocument(
      input,
      plan,
      model,
      options,
      new AbortController().signal,
    );
    expect(result.kind).toBe('review');
    if (result.kind === 'review') expect(result.message).toMatch(/fachlich nicht ausreichend/u);
  });

  it('behält eine legitime führende Null unverändert', async () => {
    const zeroPlan = createPlanService(
      await loadSnapshot('test/fixtures/classifier', 'synthetic-commit'),
    );
    const result = await classifyDocument(
      input,
      zeroPlan,
      fakeModel(
        facts({
          mainConcern: 'Spezifischer Zahlungsverkehr',
          searchTerms: ['Spezifischer Zahlungsverkehr', 'Finanzen'],
          subject: 'Zahlungsbeleg',
          objects: [],
        }),
        { candidateId: 'c1', reason: 'Zahlungsverkehr' },
      ),
      options,
      new AbortController().signal,
    );
    expect(result.kind).toBe('classified');
    if (result.kind === 'classified') expect(result.code).toBe('P03.1');
    expect(zeroPlan.snapshot.byCode.has('P03.1')).toBe(true);
  });

  it('bevorzugt die eindeutige Fahrzeug-Einzelakte vor einer allgemeinen Zahlungsposition', async () => {
    const vehicleFacts = facts({
      mainConcern: 'Werkstattreparatur am bezeichneten Fahrzeug',
      searchTerms: ['Fahrzeug', 'Werkstattrechnung'],
      documentType: 'Werkstattrechnung',
      subjects: [],
      subject: 'Werkstattrechnung Fahrzeug',
      objects: ['Musterwagen'],
      additionalInformation: [],
    });
    const result = await classifyDocument(
      input,
      plan,
      fakeModel(vehicleFacts, {
        candidateId: 'c1',
        reason: 'Werkstattrechnung für das identifizierte Fahrzeug',
      }),
      options,
      new AbortController().signal,
    );
    expect(result.kind).toBe('classified');
    if (result.kind === 'classified') expect(result.code).toBe('P32.1-001');
  });

  it('klassifiziert private Gehaltsunterlagen mit privatem Kontext unter P64.4', async () => {
    const result = await classifyDocument(
      input,
      plan,
      fakeModel(facts({ privateContext: true }), { candidateId: 'c1', reason: 'Bezüge' }),
      options,
      new AbortController().signal,
    );
    expect(result.kind).toBe('classified');
    if (result.kind !== 'classified') return;
    expect(result.code).toBe('P64.4');
    expect(result.customFields).toEqual([{ field_name: 'Aktenzeichen', value: 'P64.4' }]);
  });

  it('gibt bei ungültigem Ausstellungsdatum keine Teilklassifikation zurück', async () => {
    const model = fakeModel(facts({ issueDate: '2026-02-30' }), {
      candidateId: 'c1',
      reason: 'Entgelt',
    });
    const result = await classifyDocument(
      input,
      plan,
      model,
      options,
      new AbortController().signal,
    );
    expect(result.kind).toBe('review');
    expect(model.usage().promptTokens).toBe(10);
  });
});
