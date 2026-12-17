import { beforeAll, describe, expect, it } from 'vitest';
import { createPlanService, type PlanService } from '../../src/data/index.js';
import { loadSnapshot } from '../../src/data/loader.js';
import { classifyDocument } from '../../src/classifier/pipeline.js';
import { resolveDocumentType } from '../../src/classifier/metadata.js';
import { parsePersonIdentities } from '../../src/classifier/persons.js';
import { createClassificationTrace } from '../../src/classifier/types.js';
import { buildPaperlessValue } from '../../src/classifier/paperless.js';
import { paperlessAi411Schema } from '../fixtures/classifier/paperless-ai-v4.11-schema.js';
import type {
  ClassificationResult,
  ClassifierOptions,
  ModelClient,
  PersonIdentity,
} from '../../src/classifier/types.js';

let plan: PlanService;
beforeAll(async () => {
  plan = createPlanService(await loadSnapshot('test/fixtures/classifier-v3', 'v321-synthetisch'));
});

const identities: readonly PersonIdentity[] = parsePersonIdentities(
  JSON.stringify([
    {
      id: 'christoph',
      tag: 'Person-Christoph',
      display: 'Fischer, Christoph',
      names: ['Christoph Fischer', 'Fischer Christoph'],
      aclTag: 'ACL-Christoph',
    },
    {
      id: 'rebecca',
      tag: 'Person-Rebecca',
      display: 'Dernelle-Fischer, Rebecca',
      names: ['Rebecca Dernelle-Fischer', 'Rebecca Dernelle Fischer'],
      aclTag: 'ACL-Rebecca',
    },
    {
      id: 'ann-celine',
      tag: 'Person-Ann-Celine',
      display: 'Fischer, Ann-Céline',
      names: ['Ann-Céline Fischer', 'Ann-Celine Fischer'],
      aclTag: 'ACL-Ann-Celine',
    },
    {
      id: 'emma',
      tag: 'Person-Emma',
      display: 'Fischer, Emma',
      names: ['Emma Fischer'],
      aclTag: 'ACL-Emma',
    },
    {
      id: 'pia',
      tag: 'Person-Pia',
      display: 'Fischer, Pia',
      names: ['Pia Fischer'],
      aclTag: 'ACL-Pia',
    },
  ]),
);

const options: ClassifierOptions = {
  maxCandidates: 12,
  archiveMembers: [],
  aliases: {},
  archiveFamily: 'Familie Fischer',
  timeoutMs: 60_000,
  temperature: 0,
  personIdentities: identities,
  familyPersonTag: 'Person-Familie',
};

function base(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    mainConcern: 'Ärztlicher Befundbericht',
    searchTerms: ['Arztbrief', 'Befundbericht'],
    documentType: 'Arztbrief',
    preciseDocumentType: 'Ärztlicher Befundbericht',
    language: 'de',
    direction: 'incoming',
    counterparty: null,
    issuer: null,
    recipient: null,
    affectedPersons: ['Emma Fischer'],
    subjects: ['Emma Fischer'],
    issueDate: '2026-11-20',
    referencePeriod: null,
    subject: 'Ärztlicher Befundbericht',
    additionalInformation: [],
    objects: [],
    privateContext: true,
    ambiguous: false,
    events: [],
    abstractTerms: ['Befundbericht'],
    concreteTerms: [],
    documentTypeSynonyms: [],
    suggestedGroups: ['P2'],
    suggestedPositions: [],
    groupRationale: '',
    secondaryInformation: [],
    dates: null,
    jointContext: 'none',
    taxRelevant: null,
    actionRequired: null,
    ...overrides,
  };
}

interface RunResult {
  readonly result: ClassificationResult;
  readonly trace: ReturnType<typeof createClassificationTrace>;
}

async function run(
  facts: Record<string, unknown>,
  ocr: string,
  code = 'P21.1',
  classifierOptions: ClassifierOptions = options,
): Promise<RunResult> {
  const input = {
    today: '2026-12-17',
    fileName: 'synthetisch.txt',
    content: ocr,
    paperlessInstructions: '',
  };
  let call = 0;
  const model: ModelClient = {
    complete(messages) {
      call += 1;
      if (call === 1) return Promise.resolve({ content: JSON.stringify(facts) });
      const payload = JSON.parse(messages[1]?.content ?? '{}') as {
        kandidaten?: Array<{ id: string; path: string[] }>;
      };
      const candidate = payload.kandidaten?.find((item) =>
        item.path.some((part) => part.startsWith(`${code} `)),
      );
      return Promise.resolve({
        content: JSON.stringify({
          candidateId: candidate?.id ?? null,
          reason: 'Synthetischer Testfall',
        }),
      });
    },
    usage: () => ({ promptTokens: 0, completionTokens: 0 }),
  };
  const trace = createClassificationTrace(input, 'v321-synthetic', plan.snapshot.commit);
  const result = await classifyDocument(
    input,
    plan,
    model,
    classifierOptions,
    new AbortController().signal,
    trace,
  );
  expect(call).toBeLessThanOrEqual(2);
  return { result, trace };
}

function tagsOf(result: ClassificationResult): readonly string[] {
  return result.kind === 'classified' ? result.tags : [];
}

function aclTags(tags: readonly string[]): readonly string[] {
  return tags.filter((tag) => tag.startsWith('ACL-'));
}

describe('V3.2.1 – Personen und ACL am OCR-Text prüfen', () => {
  it('übernimmt eine betroffene Person nur bei Sprach- und Rollenbeleg im OCR', async () => {
    const positive = await run(
      base(),
      'Synthetischer Befund. Ausgestellt am 20.11.2026. Betroffen: Emma Fischer.',
    );
    expect(tagsOf(positive.result)).toContain('Person-Emma');
    expect(aclTags(tagsOf(positive.result))).toEqual(['ACL-Emma']);
    if (positive.result.kind === 'classified')
      expect(positive.result.title).toContain('Fischer, Emma');
  });

  it('lehnt eine fremde Geburtsurkunde mit abweichendem Namen ab', async () => {
    const { result, trace } = await run(
      base({
        mainConcern: 'Geburtsurkunde',
        documentType: 'Urkunde',
        issueDate: '2018-03-20',
      }),
      'Geburtsurkunde für Anna Müller, geboren am 12.03.2018. Ausgestellt am 20.03.2018.',
    );
    expect(result.kind).toBe('classified');
    if (result.kind !== 'classified') return;
    expect(result.tags).not.toContain('Person-Emma');
    expect(result.title).not.toContain('Fischer');
    expect(aclTags(result.tags)).toEqual(['ACL-Prüfen']);
    expect(trace.persons?.evidenceRejections.join(' ')).toContain(
      'Vollständiger Personenname im OCR-Text nicht belegt',
    );
  });

  it('gibt bei „z. Hd." allein keine persönliche ACL, wohl aber bei betroffenem Kind', async () => {
    const contact = await run(
      base({ mainConcern: 'Vertrag', documentType: 'Vertrag' }),
      'Vertrag der Beispiel GmbH, z. Hd. Christoph Fischer. Ausgestellt am 20.11.2026.',
      'P21.1',
    );
    expect(tagsOf(contact.result)).not.toContain('Person-Christoph');
    expect(aclTags(tagsOf(contact.result))).toEqual(['ACL-Prüfen']);

    const affected = await run(
      base({
        mainConcern: 'Vertrag für das Kind',
        documentType: 'Vertrag',
        affectedPersons: ['Emma Fischer'],
        subjects: ['Emma Fischer'],
        recipient: 'Christoph Fischer',
      }),
      'Vertrag der Beispiel GmbH, z. Hd. Christoph Fischer. Betroffen ist das Kind Emma Fischer. Ausgestellt am 20.11.2026.',
    );
    expect(tagsOf(affected.result)).toContain('Person-Emma');
    expect(tagsOf(affected.result)).not.toContain('Person-Christoph');
    expect(aclTags(tagsOf(affected.result))).toEqual(['ACL-Emma']);
  });

  it('erzeugt aus einem allgemeinen Rundschreiben keinen Familienzugriff', async () => {
    const { result, trace } = await run(
      base({
        mainConcern: 'Schul- und Verkehrsrundschreiben',
        documentType: 'Schreiben',
        affectedPersons: ['Emma Fischer'],
        subjects: ['Emma Fischer'],
        jointContext: 'family',
        searchTerms: ['Schule', 'Verkehr'],
        abstractTerms: ['Rundschreiben'],
        issueDate: '2026-11-03',
        subject: 'Allgemeines Schulrundschreiben',
      }),
      'Allgemeines Schul- und Verkehrsrundschreiben. Ausgestellt am 03.11.2026.',
    );
    expect(result.kind).toBe('classified');
    if (result.kind !== 'classified') return;
    expect(result.tags).not.toContain('Person-Familie');
    expect(result.tags).not.toContain('Person-Emma');
    expect(aclTags(result.tags)).toEqual(['ACL-Prüfen']);
    expect(result.title).not.toContain('Fischer');
    expect(trace.tagProposal?.reviewRequired).toBe(true);
    expect(trace.selection?.rejectionReasons.join(' ')).toContain(
      'Gemeinsamer Bezug im OCR-Text nicht belegt',
    );
  });

  it('nennt eine Person trotz Akzent- und Reihenfolgevariante nur einmal im Titel', async () => {
    const { result } = await run(
      base({
        affectedPersons: ['Ann-Celine Fischer', 'Fischer Ann-Céline'],
        subjects: ['Ann-Celine Fischer', 'Fischer Ann-Céline'],
      }),
      'Ausgestellt am 20.11.2026 für Ann-Céline Fischer, auch genannt Fischer Ann-Celine.',
    );
    expect(result.kind).toBe('classified');
    if (result.kind !== 'classified') return;
    expect(result.title.match(/Fischer/gu)).toHaveLength(1);
    expect(result.title).toContain('Fischer, Ann-Céline');
    expect(aclTags(result.tags)).toEqual(['ACL-Ann-Celine']);
  });

  it('liefert bei angeforderten Tags genau einen erlaubten ACL-Vorschlag ohne ACL-Freigabe', async () => {
    const { result } = await run(
      base(),
      'Synthetischer Befund. Ausgestellt am 20.11.2026. Betroffen: Emma Fischer.',
    );
    expect(result.kind).toBe('classified');
    if (result.kind !== 'classified') return;
    expect(aclTags(result.tags)).toHaveLength(1);
    expect(result.tags).not.toContain('ACL-Freigabe');
    const restricted = {
      ...paperlessAi411Schema,
      properties: {
        ...paperlessAi411Schema.properties,
        tags: {
          type: 'array',
          items: {
            type: 'string',
            enum: ['dienstlich', 'Person-Emma', 'ACL-Emma', 'ACL-Freigabe'],
          },
          minItems: 0,
          maxItems: 5,
        },
      },
      required: [...paperlessAi411Schema.required, 'tags'],
    };
    const value = buildPaperlessValue(result, restricted);
    expect(value).not.toBeNull();
    const tags = value?.['tags'] as string[];
    expect(tags.filter((tag) => tag.toLocaleLowerCase('de').startsWith('acl-'))).toEqual([
      'ACL-Emma',
    ]);
    expect(tags).not.toContain('ACL-Freigabe');

    const missingAcl = {
      ...restricted,
      properties: {
        ...restricted.properties,
        tags: {
          type: 'array',
          items: { type: 'string', enum: ['dienstlich', 'Person-Emma'] },
          minItems: 0,
          maxItems: 5,
        },
      },
    };
    expect(buildPaperlessValue(result, missingAcl)).toBeNull();
  });
});

describe('V3.2.1 – Datum mit Fundstelle und Rolle', () => {
  it('behält die Klassifikation ohne OCR-Fundstelle, aber ohne Datum', async () => {
    const { result, trace } = await run(
      base({ issueDate: '2025-11-01' }),
      'Allgemeines Rundschreiben vom November 2025.',
    );
    expect(result.kind).toBe('classified');
    if (result.kind !== 'classified') return;
    expect(result.documentDate).toBe('');
    expect(result.dateUncertain).toBe(true);
    expect(result.tags).toContain('Zuordnung prüfen');
    expect(result.title.startsWith('P21.1 ')).toBe(true);
    expect(trace.selection?.rejectionReasons.join(' ')).toContain(
      'Explizites Ausstellungsdatum im OCR-Text nicht belegt',
    );
  });

  it('verwendet ein Geburtsdatum nicht als Ausstellungsdatum', async () => {
    const { result, trace } = await run(
      base({ issueDate: '1980-01-01' }),
      'Formular. Geboren am 01.01.1980. Ausgestellt am 20.11.2026.',
    );
    expect(result.kind).toBe('classified');
    if (result.kind !== 'classified') return;
    expect(result.documentDate).toBe('');
    expect(trace.dates?.roleConflicts.join(' ')).toContain('andere Rolle');
  });

  it('akzeptiert ein ausdrücklich genanntes Ausstellungsdatum', async () => {
    const { result, trace } = await run(
      base({ issueDate: '2026-11-20' }),
      'Ausgestellt am 20.11.2026 für Emma Fischer.',
    );
    expect(result.kind).toBe('classified');
    expect(trace.dates?.ocrEvidence).toBe('explizit');
  });
});

describe('V3.2.1 – Titel, Typen und Kaufgegenstand', () => {
  it('kürzt den Titel an einer Wortgrenze und behält Aktenzeichen und Datum', async () => {
    const longSubject =
      'Sehr ausführlicher Betreff über eine umfassende Angelegenheit mit vielen einzelnen Details und weiteren Erläuterungen sowie ergänzenden Unterlagen und Nachweisen';
    const { result } = await run(
      base({ subject: longSubject }),
      'Ausgestellt am 20.11.2026 für Emma Fischer. ' + longSubject,
    );
    expect(result.kind).toBe('classified');
    if (result.kind !== 'classified') return;
    expect(result.title.length).toBeLessThanOrEqual(128);
    expect(result.title.startsWith('P21.1_20261120')).toBe(true);
    expect(result.title.slice(-1)).not.toBe(' ');
    const tail = result.title.split(' ').at(-1) ?? '';
    expect(longSubject.includes(tail) || tail === 'Fischer,').toBe(true);
  });

  it('bildet kanonische Typen aus Funktion, präzisem Typ und Synonymen', () => {
    const cases: ReadonlyArray<readonly [string, string[], string, string]> = [
      ['Bescheid', [], 'BAföG-Bescheid', 'Bescheid'],
      ['Bescheid', [], 'Leistungsbescheid', 'Bescheid'],
      ['Rechnung', [], 'Domainrechnung', 'Rechnung'],
      ['Bescheinigung', [], 'Lohnsteuerbescheinigung', 'Bescheinigung'],
      ['Gehaltsabrechnung', [], 'Allgemeines Gehaltsrundschreiben', 'Schreiben'],
    ];
    for (const [raw, synonyms, precise, expected] of cases)
      expect(resolveDocumentType(raw, synonyms, plan.snapshot, precise).canonical).toBe(expected);
  });

  it('berücksichtigt den Kaufgegenstand bei Rechnungen', async () => {
    const cases: ReadonlyArray<readonly [string, string, string[]]> = [
      ['Routermiete', 'Rechnung', ['Routermiete', 'Miete']],
      ['Buchkauf', 'Rechnung', ['Buchkauf', 'Buch']],
      ['Stoffkauf', 'Rechnung', ['Stoffkauf', 'Stoff']],
      ['Krankheitshilfe', 'Rechnung', ['Krankheitshilfe']],
      ['Jugendticket-Abo', 'Rechnung', ['Jugendticket', 'Abo']],
      ['Lohnsteuerbescheinigung', 'Bescheinigung', ['Lohnsteuerbescheinigung', 'Lohnsteuer']],
    ];
    const codes = ['I21', 'P82.1', 'P43.6', 'P22.3', 'P53.3', 'P33.4'];
    for (const [index, [term, documentType, terms]] of cases.entries()) {
      const { result } = await run(
        base({
          mainConcern: `Rechnung über ${term}`,
          documentType,
          preciseDocumentType: term,
          affectedPersons: [],
          subjects: [],
          searchTerms: terms,
          abstractTerms: terms,
          concreteTerms: terms,
          objects: [term],
          subject: `Rechnung ${term}`,
        }),
        `Synthetische Rechnung über ${term}. Ausgestellt am 20.11.2026.`,
        codes[index],
      );
      expect(result.kind, term).toBe('classified');
      if (result.kind !== 'classified') continue;
      expect(result.code, term).toBe(codes[index]);
    }
  });
});
