import Fastify from 'fastify';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { loadSnapshot } from '../../src/data/loader.js';
import { createPlanService, type PlanService } from '../../src/data/index.js';
import { classifyDocument } from '../../src/classifier/pipeline.js';
import { buildSelectionJsonSchema } from '../../src/classifier/prompt.js';
import { assessOcrQuality } from '../../src/classifier/ocr-evidence.js';
import {
  extractFileNameHints,
  extractTitleHints,
} from '../../src/classifier/secondary-evidence.js';
import { deriveTags } from '../../src/classifier/tags.js';
import { resolveDocumentType } from '../../src/classifier/metadata.js';
import { sanitizeDiagnosticTrace } from '../../src/classifier/diagnostics.js';
import { buildLearningProposals } from '../../src/learning/proposals.js';
import { registerClassifierRoutes } from '../../src/classifier/routes.js';
import { createClassificationTrace } from '../../src/classifier/types.js';
import type {
  ClassificationResult,
  ClassifierOptions,
  DocumentFacts,
  ModelClient,
} from '../../src/classifier/types.js';
import type { AppConfig } from '../../src/config/env.js';
import { paperlessAi411CorrespondentSchema } from '../fixtures/classifier/paperless-ai-v4.11-correspondent-schema.js';
import { classificationFromResult } from '../../src/autoarchive/policy.js';
import { testConfig, testPlan } from '../autoarchive/support.js';

let plan: PlanService;
beforeAll(async () => {
  plan = createPlanService(
    await loadSnapshot('test/fixtures/classifier-issue33', 'issue33-synthetisch'),
  );
});

const baseOptions: ClassifierOptions = {
  maxCandidates: 12,
  archiveMembers: ['Erika Muster'],
  aliases: { 'Erika Muster': 'Muster, Erika' },
  timeoutMs: 60_000,
  temperature: 0,
  mode: 'best-effort',
};

function facts(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    mainConcern: 'Lebensmittelbeleg über einen Einkauf',
    searchTerms: ['Lebensmittelbeleg'],
    abstractTerms: ['Lebensmittelbeleg'],
    concreteTerms: ['Lebensmittel'],
    documentType: 'Quittung',
    documentTypeSynonyms: ['Kassenbon'],
    suggestedGroups: [],
    suggestedPositions: [],
    groupRationale: '',
    secondaryInformation: [],
    preciseDocumentType: 'Lebensmittelbeleg',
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
    issueDate: '2026-06-01',
    referencePeriod: null,
    subject: 'Lebensmittelbeleg über einen Einkauf',
    additionalInformation: [],
    objects: [],
    privateContext: true,
    ambiguous: false,
    events: [],
    ...overrides,
  };
}

interface ModelScript {
  readonly extraction?: unknown;
  readonly selection?: unknown;
  readonly rawSelection?: string;
  readonly selectCode?: string;
  readonly schemas?: Record<string, unknown>[];
}

function fakeModel(script: ModelScript): ModelClient {
  const replies = [
    typeof script.extraction === 'string'
      ? script.extraction
      : JSON.stringify(script.extraction ?? facts()),
    script.rawSelection ??
      (typeof script.selection === 'string'
        ? script.selection
        : JSON.stringify(script.selection ?? { candidateId: null, reason: 'Keine Auswahl' })),
  ];
  let call = 0;
  return {
    complete(
      messages,
      schema,
    ): Promise<{
      content: string;
      promptTokens: number;
      completionTokens: number;
    }> {
      script.schemas?.push(schema);
      if (call === 1 && script.selectCode) {
        const payload = JSON.parse(messages[1]?.content ?? '{}') as {
          kandidaten?: Array<{ id: string; path: string[] }>;
        };
        const candidate = payload.kandidaten?.find((item) =>
          item.path.some((part) => part.startsWith(`${script.selectCode} `)),
        );
        call += 1;
        return Promise.resolve({
          content: JSON.stringify({
            candidateId: candidate?.id ?? null,
            reason: `Synthetische Zuordnung zu ${script.selectCode}`,
          }),
          promptTokens: 10,
          completionTokens: 5,
        });
      }
      const content = replies[Math.min(call, replies.length - 1)] ?? '{}';
      call += 1;
      return Promise.resolve({ content, promptTokens: 10, completionTokens: 5 });
    },
    usage: () => ({ promptTokens: call * 10, completionTokens: call * 5 }),
  };
}

async function run(
  script: ModelScript,
  overrides: Partial<ClassifierOptions> = {},
  inputOverrides: Partial<{
    content: string;
    fileName: string | null;
    existingTitle: string | null;
  }> = {},
): Promise<{ result: ClassificationResult; trace: ReturnType<typeof createClassificationTrace> }> {
  const extraction = (script.extraction ?? facts()) as Record<string, unknown>;
  const mainConcern =
    typeof extraction['mainConcern'] === 'string' ? extraction['mainConcern'] : '';
  const input = {
    today: '2026-12-19',
    fileName: inputOverrides.fileName ?? 'synthetisch.txt',
    content:
      inputOverrides.content ??
      `Lebensmittelbeleg und Quittung. Ausgestellt am 01.06.2026. ${mainConcern}`,
    paperlessInstructions: '',
    ...(inputOverrides.existingTitle ? { existingTitle: inputOverrides.existingTitle } : {}),
  };
  const trace = createClassificationTrace(input, 'synthetic-model', plan.snapshot.commit);
  const result = await classifyDocument(
    input,
    plan,
    fakeModel(script),
    { ...baseOptions, ...overrides },
    new AbortController().signal,
    trace,
  );
  return { result, trace };
}

describe('Issue #33 – Best-Effort statt fachlicher HTTP-422-Abbrüche', () => {
  it('erzwingt ein Auswahlschema mit stabilen Kandidaten-IDs und null', () => {
    const schema = buildSelectionJsonSchema([{ id: 'c1' }, { id: 'c2' }]) as {
      properties: Record<string, { enum?: unknown[] }>;
    };
    expect(schema.properties['candidateId']?.enum).toEqual(['c1', 'c2', null]);
    expect(schema.properties['alternativeCandidateId']?.enum).toEqual(['c1', 'c2', null]);
  });

  it('führt ein unklares Hauptanliegen im Best-Effort-Profil mit Prüf-Tag fort', async () => {
    const { result, trace } = await run({
      extraction: facts({ ambiguous: true }),
      selection: { candidateId: 'c1', reason: 'Bester belegter Treffer' },
    });
    expect(result.kind).toBe('classified');
    if (result.kind !== 'classified') return;
    expect(result.decisionMode).toBe('best-effort');
    expect(result.uncertain).toBe(true);
    expect(result.tags).toContain('Zuordnung prüfen');
    expect(result.customFields[0]?.value).toBe(result.code);
    expect(trace.modelCalls).toHaveLength(2);
    expect(trace.facts?.ambiguous).toBe(true);
    expect(trace.decision?.uncertainty).toBe(true);
    expect(
      trace.validation.some((rule) => rule.id === 'facts-unambiguous' && rule.passed === false),
    ).toBe(true);
  });

  it('behält den strengen Modus für Diagnostik verfügbar', async () => {
    const { result } = await run(
      {
        extraction: facts({ ambiguous: true }),
        selection: { candidateId: 'c1', reason: 'Synthetisch' },
      },
      { mode: 'strict' },
    );
    expect(result.kind).toBe('review');
  });

  it('fällt bei Enthaltung deterministisch auf den besten belegten Kandidaten zurück', async () => {
    const { result, trace } = await run({
      selection: { candidateId: null, reason: 'Keine Auswahl' },
    });
    expect(result.kind).toBe('classified');
    if (result.kind !== 'classified') return;
    expect(result.code).toBe('P80.1');
    expect(result.uncertain).toBe(true);
    expect(result.tags).toContain('Zuordnung prüfen');
    expect(result.fallback?.used).toBe(true);
    expect(result.fallback?.reason).toContain('model_abstained');
    expect(result.fallback?.alternatives.length).toBeGreaterThan(0);
    expect(result.fallback?.alternatives).not.toContain('P80.1');
    expect(trace.decision?.fallbackUsed).toBe(true);
    expect(trace.decision?.acceptedCode).toBe('P80.1');
    expect(trace.selection?.accepted).toBe(true);
  });

  it('übernimmt eine ungültige Kandidaten-ID nicht blind, sondern normalisiert und fällt zurück', async () => {
    const { result, trace } = await run({
      selection: { candidateId: 'P999.9', reason: 'Erfundenes Aktenzeichen' },
    });
    expect(result.kind).toBe('classified');
    if (result.kind !== 'classified') return;
    expect(result.code).toBe('P80.1');
    expect(result.code).not.toBe('P999.9');
    expect(result.uncertain).toBe(true);
    expect(result.tags).toContain('Zuordnung prüfen');
    expect(result.fallback?.reason).toContain('invalid_candidate_id');
    expect(trace.decision?.fallbackCodeValid).toBe(false);
    expect(trace.modelCalls).toHaveLength(2);
  });

  it('behandelt eine unparsebare Modellauswahl im Best-Effort-Profil als fachlichen Rückfall', async () => {
    const { result, trace } = await run({ rawSelection: 'kein JSON' });
    expect(result.kind).toBe('classified');
    if (result.kind !== 'classified') return;
    expect(result.code).toBe('P80.1');
    expect(result.uncertain).toBe(true);
    expect(result.fallback?.used).toBe(true);
    expect(trace.modelCalls).toHaveLength(2);
    expect(trace.status).toBe('classified');
    expect(trace.selection?.validation?.valid).toBe(false);
  });

  it('wählt bei gleichwertigen Unterpositionen die nächtgelegene gültige Oberposition', async () => {
    const { result, trace } = await run(
      {
        extraction: facts({
          mainConcern: 'Gleichwertiges Dokument',
          searchTerms: ['Gleichwertiges Dokument'],
          abstractTerms: ['Gleichwertiges Dokument'],
          concreteTerms: [],
          documentType: 'Sammelunterlage',
          documentTypeSynonyms: [],
          preciseDocumentType: null,
          subject: 'Gleichwertiges Dokument',
        }),
        selection: { candidateId: null, reason: 'Zwei gleichwertige Positionen' },
      },
      { fallbackCode: undefined },
    );
    expect(trace.search.candidates.map((candidate) => candidate.code)).toEqual(
      expect.arrayContaining(['P72.1', 'P72.2']),
    );
    expect(result.kind).toBe('classified');
    if (result.kind !== 'classified') return;
    expect(result.code).toBe('P72');
    expect(result.fallback?.kind).toBe('parent');
    expect(result.fallback?.reason).toContain('equal_candidates_parent');
    expect(result.uncertain).toBe(true);
    expect(result.tags).toContain('Zuordnung prüfen');
  });

  it('nutzt die konfigurierte, im Snapshot validierte Auffangposition bei fehlenden Treffern', async () => {
    const { result, trace } = await run(
      {
        extraction: facts({
          mainConcern: 'Xylophonunterricht im Weltraum',
          searchTerms: ['Xylophonunterricht'],
          abstractTerms: ['Xylophonunterricht'],
          concreteTerms: [],
          documentType: 'Sonstiges',
          documentTypeSynonyms: [],
          preciseDocumentType: null,
          subject: 'Xylophonunterricht im Weltraum',
        }),
        selection: { candidateId: null, reason: 'Kein Treffer' },
      },
      { fallbackCode: 'P83' },
      { content: 'Xylophonunterricht im Weltraum. Ausgestellt am 01.06.2026.' },
    );
    expect(result.kind).toBe('classified');
    if (result.kind !== 'classified') return;
    expect(result.code).toBe('P83');
    expect(result.fallback?.kind).toBe('fallback-position');
    expect(result.fallback?.reason).toContain('no_candidates');
    expect(result.tags).toContain('Zuordnung prüfen');
    expect(trace.decision?.fallbackCodeConfigured).toBe('P83');
    expect(trace.decision?.fallbackCodeValid).toBe(true);
  });

  it('meldet fehlende oder ungültige Auffangpositionen als expliziten Prüfstatus ohne erfundenes AZ', async () => {
    const extraction = facts({
      mainConcern: 'Xylophonunterricht im Weltraum',
      searchTerms: ['Xylophonunterricht'],
      abstractTerms: ['Xylophonunterricht'],
      concreteTerms: [],
      documentType: 'Sonstiges',
      documentTypeSynonyms: [],
      preciseDocumentType: null,
      subject: 'Xylophonunterricht im Weltraum',
    });
    for (const fallbackCode of [undefined, 'P999']) {
      const { result, trace } = await run(
        { extraction, selection: { candidateId: null, reason: 'Kein Treffer' } },
        { fallbackCode },
        { content: 'Xylophonunterricht im Weltraum. Ausgestellt am 01.06.2026.' },
      );
      expect(result.kind).toBe('review');
      if (result.kind !== 'review') continue;
      expect(result.reasonCode).toBe('fallback_position_missing');
      expect(result.fallbackMissing).toBe(true);
      expect(result.decisionMode).toBe('best-effort');
      expect(trace.decision?.missingFallback).toBe(true);
      expect(trace.decision?.fallbackCodeValid).toBe(false);
    }
  });

  it('halluziniert bei unleserlichem OCR keine Metadaten und nutzt die Auffangposition', async () => {
    const { result, trace } = await run(
      {
        extraction: facts({
          mainConcern: 'Medizinischer Befundbericht',
          documentType: 'Befundbericht',
          subjects: ['Erika Muster'],
          affectedPersons: ['Erika Muster'],
          issuer: 'Erfundene Klinik',
          counterparty: 'Erfundene Klinik',
          issueDate: '2026-11-20',
          subject: 'Befundbericht Erika Muster',
          affectedPersonsList: ['Erika Muster'],
        }),
        selection: { candidateId: 'c1', reason: 'Sollte nicht ausgeführt werden' },
      },
      { fallbackCode: 'P83' },
      { content: 'xxxx #### ???? ###' },
    );
    expect(result.kind).toBe('classified');
    if (result.kind !== 'classified') return;
    expect(result.code).toBe('P83');
    expect(result.documentDate).toBe('');
    expect(result.dateUncertain).toBe(true);
    expect(result.correspondent).toBeNull();
    expect(result.documentType).toBeNull();
    expect(result.personTags).toEqual([]);
    expect(result.tags).toContain('Zuordnung prüfen');
    expect(result.tags).toContain('ACL-Prüfen');
    expect(result.title).not.toContain('Muster');
    expect(result.fallback?.kind).toBe('unreadable');
    expect(result.fallback?.reason).toBe('ocr_unreadable');
    expect(result.ocrQuality).toBe('unreadable');
    expect(trace.modelCalls).toHaveLength(1);
    expect(trace.ocr.quality).toBe('unreadable');
    expect(trace.ocr.required).toBe(true);
    expect(trace.selection?.offered).toEqual([]);
  });

  it('unterscheidet echten OCR-Bedarf maschinenlesbar von fachlicher Unsicherheit', async () => {
    const { result, trace } = await run(
      {
        extraction: facts(),
        selection: { candidateId: null, reason: 'Keine Auswahl' },
      },
      { fallbackCode: undefined },
      { content: 'xxxx #### ???? ###' },
    );
    expect(result.kind).toBe('review');
    if (result.kind !== 'review') return;
    expect(result.reasonCode).toBe('ocr_unreadable');
    expect(result.fallbackMissing).toBe(true);
    expect(result.ocrQuality).toBe('unreadable');
    expect(trace.decision?.missingFallback).toBe(true);
  });

  it('verwendet aussagekräftige Dateinamen als schwache Evidenz, generische nicht', async () => {
    const { result, trace } = await run(
      {
        extraction: facts({
          mainConcern: 'Synthetischer Vorgang',
          searchTerms: [],
          abstractTerms: [],
          concreteTerms: [],
          documentType: 'Sonstiges',
          documentTypeSynonyms: [],
          preciseDocumentType: null,
          subject: 'Synthetischer Vorgang',
        }),
        selection: { candidateId: 'c1', reason: 'Sekundäre Evidenz' },
      },
      { fallbackCode: 'P83' },
      { fileName: 'scan_20261219_IMG_0042.pdf', content: 'Synthetischer Vorgang.' },
    );
    expect(trace.secondaryEvidence.fileNameHints).toEqual([]);
    expect(result.kind).toBe('classified');
    if (result.kind === 'classified') expect(result.code).toBe('P83');

    const meaningful = await run(
      {
        extraction: facts({
          mainConcern: 'Synthetischer Vorgang',
          searchTerms: [],
          abstractTerms: [],
          concreteTerms: [],
          documentType: 'Sonstiges',
          documentTypeSynonyms: [],
          preciseDocumentType: null,
          subject: 'Synthetischer Vorgang',
        }),
        selection: { candidateId: 'c1', reason: 'Sekundäre Evidenz' },
      },
      {},
      {
        fileName: '2026-12-19_Lebensmittelbeleg_Rewe.pdf',
        content: 'Synthetischer Vorgang.',
      },
    );
    expect(meaningful.trace.secondaryEvidence.fileNameHints).toContain('lebensmittelbeleg');
    expect(meaningful.trace.secondaryEvidence.used).toBe(true);
    expect(meaningful.result.kind).toBe('classified');
    if (meaningful.result.kind === 'classified') expect(meaningful.result.code).toBe('P80.1');
  });

  it('behandelt kurze lesbare Texte als lesbar und echte Rauschreste als unleserlich', () => {
    expect(assessOcrQuality('Rechnung Nr. 4711 vom 01.02.2025').quality).toBe('readable');
    expect(assessOcrQuality('Ticket').quality).toBe('readable');
    expect(assessOcrQuality('AGB').quality).toBe('readable');
    expect(assessOcrQuality('Unleserlich. Gehaltsmitteilung für Juni 2025.').quality).toBe(
      'readable',
    );
    expect(assessOcrQuality('xxxx #### ???? ###').quality).toBe('unreadable');
    expect(assessOcrQuality('   ').quality).toBe('empty');
    expect(extractFileNameHints('scan_20261219_IMG_0042.pdf')).toEqual([]);
    expect(extractFileNameHints('2026-12-19_Lebensmittelbeleg_Rewe.pdf')).toEqual([
      'lebensmittelbeleg',
      'rewe',
    ]);
    expect(extractTitleHints('Dokument 01.02.2026')).toEqual([]);
  });

  it('erweitert die Suche über Titel, Pfad, Hinweise und Metadatensynonyme', async () => {
    const { trace, result } = await run({
      extraction: facts({
        mainConcern: 'Allgemeines Schreiben zur Beitragsanpassung',
        searchTerms: [],
        abstractTerms: [],
        concreteTerms: [],
        documentType: 'Schreiben',
        documentTypeSynonyms: ['Versicherungsbeitragsanpassung'],
        preciseDocumentType: 'Versicherungsbeitragsanpassung',
        subject: 'Mitteilung zur Beitragsanpassung',
      }),
      selection: { candidateId: 'c1', reason: 'Beitragsanpassung' },
    });
    expect(result.kind).toBe('classified');
    expect(trace.search.candidates.some((candidate) => candidate.code === 'P81.2')).toBe(true);
  });

  it('kennzeichnet historische berufliche und ehrenamtliche Unterlagen ohne aktuellen Dienst-Tag', () => {
    const historicalFacts = facts({
      mainConcern: 'Gottesdienstablauf und Predigt',
      documentType: 'Schreiben',
      documentTypeSynonyms: [],
      preciseDocumentType: null,
      privateContext: false,
      secondaryInformation: ['Ökumene'],
      additionalInformation: ['Gremienprotokoll'],
    }) as unknown as DocumentFacts;
    const type = resolveDocumentType('Schreiben', [], plan.snapshot);
    const tags = deriveTags(
      historicalFacts,
      type,
      {
        tags: [],
        identities: [],
        family: false,
        ambiguous: false,
        unresolved: [],
        label: null,
        rejections: [],
      },
      '2026-12-19',
      plan.snapshot,
    );
    expect(tags.tags).not.toContain('dienstlich');
    expect(tags.tags).not.toContain('Dienstlich – prüfen');
    expect(tags.warnings.join(' ')).toContain('Historischer');
  });

  it('kennzeichnet Rückfälle transparent in Ergebnis, Entscheidung und Diagnoseexport', async () => {
    const { result, trace } = await run({
      selection: { candidateId: null, reason: 'Keine Auswahl' },
    });
    expect(result.kind).toBe('classified');
    if (result.kind !== 'classified') return;
    expect(result.decisionMode).toBe('best-effort');
    expect(result.fallback?.used).toBe(true);
    const exported = sanitizeDiagnosticTrace(trace) as {
      mode: string;
      ocr: { quality: string };
      decision: { fallbackUsed: boolean; uncertainty: boolean; alternatives: string[] };
      outcome: { decisionMode: string; uncertain: boolean; fallback: { used: boolean } };
      secondaryEvidence: { fileNameHints: string[] };
    };
    expect(exported.mode).toBe('best-effort');
    expect(exported.ocr.quality).toBe('readable');
    expect(exported.decision.fallbackUsed).toBe(true);
    expect(exported.decision.uncertainty).toBe(true);
    expect(exported.outcome.fallback.used).toBe(true);
    expect(exported.secondaryEvidence.fileNameHints).toEqual(['[redigiert]']);
  });

  it('zählt unsichere Rückfälle und Auffangpositionen nicht als qualifizierte Lernbelege', async () => {
    const specialFacts = facts({
      searchTerms: ['Lebensmittelbeleg', 'Sonderwort im Dokument'],
      abstractTerms: ['Lebensmittelbeleg', 'Sonderwort im Dokument'],
    });
    const { result } = await run(
      {
        extraction: specialFacts,
        selection: { candidateId: null, reason: 'Keine Auswahl' },
      },
      { fallbackCode: 'P83' },
      { content: 'Lebensmittelbeleg Sonderwort im Dokument. Ausgestellt am 01.06.2026.' },
    );
    expect(result.kind).toBe('classified');
    if (result.kind !== 'classified') return;
    const trace = createClassificationTrace(
      {
        today: '2026-12-19',
        fileName: 'synthetisch.txt',
        content: 'Lebensmittelbeleg Sonderwort im Dokument. Ausgestellt am 01.06.2026.',
        paperlessInstructions: '',
      },
      'synthetic-model',
      plan.snapshot.commit,
    );
    trace.facts = result.facts;
    const proposals = buildLearningProposals({
      input: {
        today: '2026-12-19',
        fileName: 'synthetisch.txt',
        content: 'Lebensmittelbeleg Sonderwort im Dokument. Ausgestellt am 01.06.2026.',
        paperlessInstructions: '',
      },
      result,
      trace,
      snapshot: plan.snapshot,
      origin: 'produktiv',
      sourceId: null,
      docKey: 'doc',
      personNames: [],
    });
    const proposal = proposals.find((entry) => entry.term === 'Sonderwort im Dokument');
    expect(proposal).toBeDefined();
    expect(proposal?.independent).toBe(false);
  });

  it.each([
    ['Gottesdienstablauf', 'P70.1', true],
    ['Predigt', 'P70.2', true],
    ['Ökumenische Zusammenarbeit', 'P71.1', true],
    ['Gremienprotokoll', 'P71.2', true],
    ['Veranstaltungsplanung', 'P72.1', true],
    ['Konzerteinladung', 'P72.2', true],
    ['Newsletter', 'P72.3', true],
    ['Kinderarbeit', 'P73.1', true],
    ['Schutzkonzept', 'P73.2', true],
    ['Vereinsarbeit', 'P74.1', true],
    ['Lebensmittelbeleg', 'P80.1', false],
    ['Kfz-Steuer', 'P81.1', false],
    ['Versicherungsbeitragsanpassung', 'P81.2', false],
    ['Medizinische Vorbereitungshinweise', 'P82.1', false],
    ['Befundbericht', 'P82.2', false],
    ['Nachruf', 'P83.1', false],
    ['Lieferschein', 'P83.2', false],
    ['Gutschein', 'P83.3', false],
    ['Ticket', 'P83.3', false],
    ['Bankmitteilung', 'P83.4', false],
    ['Führungszeugnis', 'P83.5', false],
    ['Schutzinformation', 'P83.6', false],
  ])(
    'ordnet die Dokumentfamilie %s fachlich der Position %s zu',
    async (term, expected, historical) => {
      const { result } = await run(
        {
          extraction: facts({
            mainConcern: term,
            searchTerms: [term],
            abstractTerms: [term],
            concreteTerms: [term],
            documentType: 'Sonstiges',
            documentTypeSynonyms: [],
            preciseDocumentType: null,
            subject: term,
            privateContext: historical,
          }),
          selectCode: expected,
        },
        {},
        { content: `${term}. Ausgestellt am 01.06.2026.` },
      );
      expect(result.kind, JSON.stringify(result)).toBe('classified');
      if (result.kind !== 'classified') return;
      expect(result.code).toBe(expected);
      if (historical) {
        expect(result.tags).not.toContain('dienstlich');
        expect(result.tags).not.toContain('Dienstlich – prüfen');
      }
    },
  );

  it('nutzt einen vorhandenen Titel als sekundäre Evidenz, ohne generische Namen zu einem Sachbeleg zu machen', async () => {
    const { result, trace } = await run(
      {
        extraction: facts({
          mainConcern: 'Synthetischer Vorgang',
          searchTerms: [],
          abstractTerms: [],
          concreteTerms: [],
          documentType: 'Sonstiges',
          documentTypeSynonyms: [],
          preciseDocumentType: null,
          subject: 'Synthetischer Vorgang',
        }),
        selection: { candidateId: 'c1', reason: 'Vorhandener Titel' },
      },
      {},
      {
        fileName: 'scan_0001.pdf',
        existingTitle: 'Lebensmittelbeleg',
        content: 'Synthetischer Vorgang.',
      },
    );
    expect(trace.secondaryEvidence.existingTitleHints).toContain('lebensmittelbeleg');
    expect(trace.secondaryEvidence.used).toBe(true);
    expect(result.kind).toBe('classified');
    if (result.kind === 'classified') expect(result.code).toBe('P80.1');
    expect(extractFileNameHints('Rechnung_0123.pdf')).toEqual([]);
  });

  it('behält Prüf-Tag und Rückfallinfo in der Autoarchivierung getrennt von technischen Fehlern', async () => {
    const { result, trace } = await run({
      selection: { candidateId: null, reason: 'Keine Auswahl' },
    });
    expect(result.kind).toBe('classified');
    if (result.kind !== 'classified') return;
    const kontext = {
      snapshot: plan.snapshot,
      config: testConfig(),
      zweck: 'eingang' as const,
      trockenlauf: false,
    };
    void testPlan();
    const classification = classificationFromResult(result, trace, kontext);
    expect(classification.code).toBe(result.code);
    expect(classification.fachlichUnsicher).toBe(true);
    expect(classification.aclTag).toBe('ACL-Prüfen');
  });
});

describe('Issue #33 – Paperless-AI-Vertrag im Best-Effort-Profil', () => {
  const token = 'synthetic-issue33-token-with-32-characters';
  const appConfig = (overrides: Record<string, unknown> = {}): AppConfig =>
    ({
      CLASSIFIER_ENABLED: true,
      CLASSIFIER_TOKEN: token,
      KI_API_KEY: 'synthetic-ki-key',
      KI_BASE_URL: 'https://api.mistral.ai/v1',
      CLASSIFIER_MODEL: 'synthetic-model',
      CLASSIFIER_MAX_CANDIDATES: 12,
      CLASSIFIER_ARCHIVE_MEMBERS: '[]',
      CLASSIFIER_ALIASES: '{}',
      CLASSIFIER_MODE: 'best-effort',
      ...overrides,
    }) as AppConfig;

  afterEach(() => vi.unstubAllGlobals());

  function stubSequence(replies: readonly unknown[]): void {
    let index = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(() => {
        const content = JSON.stringify(replies[Math.min(index, replies.length - 1)] ?? {});
        index += 1;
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
  }

  const body = (
    content = 'Lebensmittelbeleg Quittung. Ausgestellt am 01.06.2026.',
  ): Record<string, unknown> => ({
    model: 'aktenplan-classifier',
    stream: false,
    messages: [
      { role: 'system', content: 'Analysiere das Dokument.' },
      {
        role: 'user',
        content: `Today's date: 2026-12-19\nOriginal file name: 2026-12-19_Lebensmittelbeleg.pdf\n\nDocument content:\n"""\n${content}\n"""`,
      },
    ],
    response_format: {
      type: 'json_schema',
      json_schema: {
        name: 'document_analysis',
        strict: false,
        schema: paperlessAi411CorrespondentSchema,
      },
    },
  });

  it('liefert bei fachlichem Rückfall eine erfolgreiche Paperless-kompatible Antwort mit gültigem AZ und Prüf-Tag', async () => {
    stubSequence([
      facts({ ambiguous: true }),
      { candidateId: 'P999.9', reason: 'Ungültige Auswahl' },
    ]);
    const app = Fastify({ logger: false });
    registerClassifierRoutes(app, appConfig(), () => plan);
    const response = await app.inject({
      method: 'POST',
      url: '/v1/chat/completions',
      headers: { authorization: `Bearer ${token}` },
      payload: body(),
    });
    expect(response.statusCode, response.body).toBe(200);
    const parsed = JSON.parse(response.body) as {
      choices: Array<{ message: { content: string } }>;
    };
    const output = JSON.parse(parsed.choices[0]?.message.content ?? '{}') as Record<
      string,
      unknown
    >;
    expect(plan.snapshot.byCode.has('P80.1')).toBe(true);
    expect(output['custom_fields']).toEqual([{ field_name: 'Aktenzeichen', value: 'P80.1' }]);
    expect(output['title']).toMatch(/^P80\.1_20260601/u);
    expect(output['document_date']).toBe('2026-06-01');
    expect(output['tags']).toContain('Zuordnung prüfen');
    expect(output['tags']).not.toContain('ACL-Freigabe');
    expect(output['correspondent']).toBe('');
    await app.close();
  });

  it('meldet OCR-Bedarf ohne Auffangposition maschinenlesbar, ohne technischen Fehler daraus zu machen', async () => {
    stubSequence([facts()]);
    const app = Fastify({ logger: false });
    registerClassifierRoutes(app, appConfig({ CLASSIFIER_FALLBACK_CODE: '' }), () => plan);
    const response = await app.inject({
      method: 'POST',
      url: '/v1/chat/completions',
      headers: { authorization: `Bearer ${token}` },
      payload: body('xxxx #### ???? ###'),
    });
    expect(response.statusCode).toBe(422);
    const error = (
      JSON.parse(response.body) as {
        error: {
          code: string;
          reasonCode?: string;
          ocrRequired?: boolean;
          fallbackMissing?: boolean;
        };
      }
    ).error;
    expect(error.code).toBe('classification_review_required');
    expect(error.reasonCode).toBe('ocr_unreadable');
    expect(error.ocrRequired).toBe(true);
    expect(error.fallbackMissing).toBe(true);
    await app.close();
  });

  it('lässt technische Fehler auch im Best-Effort-Profil technische Fehler bleiben', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.resolve(new Response('{}', { status: 503 }))),
    );
    const app = Fastify({ logger: false });
    registerClassifierRoutes(app, appConfig(), () => plan);
    const response = await app.inject({
      method: 'POST',
      url: '/v1/chat/completions',
      headers: { authorization: `Bearer ${token}` },
      payload: body(),
    });
    expect(response.statusCode).toBe(503);
    expect((JSON.parse(response.body) as { error: { code: string } }).error.code).toBe(
      'upstream_unavailable',
    );
    await app.close();
  });

  it('hält den strengen Modus über die Konfiguration verfügbar', async () => {
    stubSequence([facts({ ambiguous: true })]);
    const app = Fastify({ logger: false });
    registerClassifierRoutes(app, appConfig({ CLASSIFIER_MODE: 'strict' }), () => plan);
    const response = await app.inject({
      method: 'POST',
      url: '/v1/chat/completions',
      headers: { authorization: `Bearer ${token}` },
      payload: body(),
    });
    expect(response.statusCode).toBe(422);
    expect((JSON.parse(response.body) as { error: { code: string } }).error.code).toBe(
      'classification_review_required',
    );
    await app.close();
  });
});
