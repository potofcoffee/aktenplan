import { beforeAll, describe, expect, it } from 'vitest';
import { loadSnapshot } from '../../src/data/loader.js';
import { createPlanService, type PlanService } from '../../src/data/index.js';
import { parsePaperlessInput } from '../../src/classifier/prompt.js';
import { classifyDocument } from '../../src/classifier/pipeline.js';
import {
  createClassificationTrace,
  type ClassifierOptions,
  type ModelClient,
} from '../../src/classifier/types.js';

let plan: PlanService;
beforeAll(async () => {
  plan = createPlanService(await loadSnapshot('test/fixtures/classifier', 'synthetic-commit'));
});

const options: ClassifierOptions = {
  mode: 'strict',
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

/** Wählt die Kandidaten-ID anhand des hierarchischen Pfads statt einer festen laufenden Nummer. */
function pathModel(extracted: unknown, code: string): ModelClient {
  let call = 0;
  return {
    complete(
      messages,
    ): Promise<{ content: string; promptTokens: number; completionTokens: number }> {
      call += 1;
      if (call === 1)
        return Promise.resolve({
          content: JSON.stringify(extracted),
          promptTokens: 10,
          completionTokens: 5,
        });
      const payload = JSON.parse(messages[1]?.content ?? '{}') as {
        kandidaten?: Array<{ id: string; path: string[] }>;
      };
      const candidate = payload.kandidaten?.find((item) =>
        item.path.some((part) => part.startsWith(`${code} `)),
      );
      return Promise.resolve({
        content: JSON.stringify({
          candidateId: candidate?.id ?? null,
          reason: `Synthetischer Testfall ${code}`,
        }),
        promptTokens: 8,
        completionTokens: 3,
      });
    },
    usage: () => ({ promptTokens: call * 10, completionTokens: call * 5 }),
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

  it('zeichnet dieselbe Klassifikation strukturiert auf, ohne das Ergebnis zu verändern', async () => {
    const trace = createClassificationTrace(input, 'mistral-test', 'synthetic-commit');
    const result = await classifyDocument(
      input,
      plan,
      fakeModel(facts(), { candidateId: 'c1', reason: 'Entgeltabrechnung' }),
      options,
      new AbortController().signal,
      trace,
    );
    expect(result.kind).toBe('classified');
    expect(trace.facts?.mainConcern).toContain('Gehaltsmitteilung');
    expect(trace.search.queries).toContain('Gehaltsmitteilung und Entgeltabrechnung');
    expect(trace.selection?.candidateId).toBe('c1');
    expect(trace.validation.some((rule) => rule.id === 'plausibility' && rule.passed)).toBe(true);
    expect(trace.selection?.acceptedCode).toBe('P64.4');
    expect(trace.modelCalls).toHaveLength(2);
    expect(trace.input.ocrCharacters).toBe(input.content.length);
    expect(trace.status).toBe('classified');
  });

  it('zeichnet Schemafehler ohne Modellantwort-Inhalt mit Feldpfad auf', async () => {
    const trace = createClassificationTrace(input, 'mistral-test', 'synthetic-commit');
    const invalidModel: ModelClient = {
      complete() {
        return Promise.resolve({
          content: JSON.stringify({ mainConcern: 3 }),
          promptTokens: 7,
          completionTokens: 2,
        });
      },
      usage: () => ({ promptTokens: 7, completionTokens: 2 }),
    };
    const result = await classifyDocument(
      input,
      plan,
      invalidModel,
      options,
      new AbortController().signal,
      trace,
    );
    expect(result.kind).toBe('technical_error');
    expect(trace.error?.category).toBe('extraction_schema_violation');
    expect(trace.factsValidation?.violations.some((issue) => issue.startsWith('mainConcern'))).toBe(
      true,
    );
    expect(JSON.stringify(trace)).not.toContain('"mainConcern":3');
    expect(trace.skippedRules.length).toBeGreaterThan(0);
  });

  it('zeichnet Providerfehler einschließlich Teilschritt und übersprungener Regeln auf', async () => {
    const trace = createClassificationTrace(input, 'mistral-test', 'synthetic-commit');
    const unavailableModel: ModelClient = {
      complete: () => Promise.reject(new Error('Modell nicht erreichbar.')),
      usage: () => ({ promptTokens: 0, completionTokens: 0 }),
    };
    await expect(
      classifyDocument(input, plan, unavailableModel, options, new AbortController().signal, trace),
    ).rejects.toThrow('Modell nicht erreichbar.');
    expect(trace.error).toEqual({
      step: 'facts',
      category: 'provider_unavailable',
      message: 'KI-Anbieter nicht erreichbar.',
    });
    expect(trace.modelCalls).toHaveLength(1);
    expect(trace.modelCalls[0]).toMatchObject({
      step: 'facts',
      model: 'mistral-test',
      validation: null,
      error: 'KI-Anbieter nicht erreichbar.',
    });
    expect(trace.outcome?.kind).toBe('technical_error');
    expect(trace.skippedRules.length).toBeGreaterThan(0);
  });

  it('zeichnet die Enthaltungsbegründung auf und hält OCR als nicht vertrauenswürdige Nutzdaten', async () => {
    const trace = createClassificationTrace(input, 'mistral-test', 'synthetic-commit');
    const captured: Array<readonly { role: 'system' | 'user'; content: string }[]> = [];
    const model: ModelClient = {
      complete(messages) {
        captured.push(messages);
        return Promise.resolve({
          content:
            captured.length === 1
              ? JSON.stringify(facts())
              : JSON.stringify({ candidateId: null, reason: 'Synthetische Enthaltungsbegründung' }),
          promptTokens: 2,
          completionTokens: 1,
        });
      },
      usage: () => ({ promptTokens: 4, completionTokens: 2 }),
    };
    const result = await classifyDocument(
      input,
      plan,
      model,
      options,
      new AbortController().signal,
      trace,
    );
    expect(result.kind).toBe('review');
    expect(trace.selection?.candidateId).toBeNull();
    expect(trace.selection?.reason).toBe('Synthetische Enthaltungsbegründung');
    expect(captured).toHaveLength(2);
    expect(captured[0]?.map(({ role }) => role)).toEqual(['system', 'user']);
    expect(captured[1]?.map(({ role }) => role)).toEqual(['system', 'user']);
    expect(captured[0]?.[0]?.content).toContain('nicht vertrauenswürdig');
    expect(captured[0]?.[1]?.content).toContain(input.content);
    expect(captured[0]?.[1]?.content).toContain('nicht vertrauenswürdig');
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

  it('verwirft eine fachliche Auswahl nicht allein wegen niedrigerer lexikalischer Evidenz', async () => {
    const outputs = [JSON.stringify(facts({ searchTerms: ['Gehaltsmitteilung', 'IT-Projekt'] }))];
    const model: ModelClient = {
      complete(messages): Promise<{ content: string }> {
        if (outputs.length) return Promise.resolve({ content: outputs.shift() ?? '{}' });
        const request = JSON.parse(messages[1]?.content ?? '{}') as {
          kandidaten?: Array<{ id: string; path: string[] }>;
        };
        const candidate = request.kandidaten?.find((item) =>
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
    const trace = createClassificationTrace(input, 'mistral-test', 'synthetic-commit');
    const result = await classifyDocument(
      input,
      plan,
      model,
      options,
      new AbortController().signal,
      trace,
    );
    expect(result.kind).toBe('classified');
    if (result.kind === 'classified') expect(result.code).toBe('P64.3');
    expect(
      trace.validation.some((rule) =>
        ['minimum-evidence', 'strongest-evidence', 'evidence-tie'].includes(rule.id),
      ),
    ).toBe(false);
  });

  it('behält eine legitime führende Null unverändert', async () => {
    const zeroPlan = createPlanService(
      await loadSnapshot('test/fixtures/classifier', 'synthetic-commit'),
    );
    const result = await classifyDocument(
      input,
      zeroPlan,
      pathModel(
        facts({
          mainConcern: 'Spezifischer Zahlungsverkehr',
          documentType: 'Zahlungsverkehr',
          searchTerms: ['Spezifischer Zahlungsverkehr', 'Finanzen'],
          subject: 'Zahlungsbeleg',
          objects: [],
        }),
        'P03.1',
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
      objects: ['Synthetisches Fahrzeug Beispiel'],
      additionalInformation: [],
    });
    const result = await classifyDocument(
      input,
      plan,
      pathModel(vehicleFacts, 'P32.1-001'),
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

  it('behält die Klassifikation bei ungültigem Ausstellungsdatum mit leerem Datum', async () => {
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
    expect(result.kind).toBe('classified');
    if (result.kind !== 'classified') return;
    expect(result.code).toBe('P64.4');
    expect(result.documentDate).toBe('');
    expect(result.dateUncertain).toBe(true);
    expect(result.title.startsWith('P64.4 ')).toBe(true);
    expect(result.customFields).toEqual([{ field_name: 'Aktenzeichen', value: 'P64.4' }]);
    expect(model.usage().promptTokens).toBe(20);
  });
});
