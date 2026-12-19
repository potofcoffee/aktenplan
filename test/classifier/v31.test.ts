import { beforeAll, describe, expect, it } from 'vitest';
import { createPlanService, type PlanService } from '../../src/data/index.js';
import { loadSnapshot } from '../../src/data/loader.js';
import { classifyDocument } from '../../src/classifier/pipeline.js';
import { resolveDocumentType } from '../../src/classifier/metadata.js';
import { parsePersonIdentities } from '../../src/classifier/persons.js';
import { validateExtractedFactsDetailed } from '../../src/classifier/prompt.js';
import { createClassificationTrace } from '../../src/classifier/types.js';
import { syntheticOcr } from './ocr-fixture.js';
import type {
  ClassificationResult,
  ClassifierOptions,
  ModelClient,
  PersonIdentity,
} from '../../src/classifier/types.js';

let plan: PlanService;
beforeAll(async () => {
  plan = createPlanService(await loadSnapshot('test/fixtures/classifier-v3', 'v31-synthetisch'));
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
  mode: 'strict',
  maxCandidates: 12,
  archiveMembers: [],
  aliases: {},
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

async function run(
  facts: Record<string, unknown>,
  code = 'P21.1',
): Promise<{ result: ClassificationResult; trace: ReturnType<typeof createClassificationTrace> }> {
  const input = {
    today: '2026-12-16',
    fileName: 'synthetisch.txt',
    content: syntheticOcr(facts),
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
  const trace = createClassificationTrace(input, 'v31-synthetic', plan.snapshot.commit);
  const result = await classifyDocument(
    input,
    plan,
    model,
    options,
    new AbortController().signal,
    trace,
  );
  return { result, trace };
}

function tagsOf(result: ClassificationResult): readonly string[] {
  return result.kind === 'classified' ? result.tags : [];
}

function aclTags(tags: readonly string[]): readonly string[] {
  return tags.filter((tag) => tag.startsWith('ACL-'));
}

describe('V3.1 – Metadatenverzeichnisse', () => {
  it('lädt beide Verzeichnisse mit 32 kanonischen Typen und sechs fachübergreifenden Tags', () => {
    expect(plan.snapshot.metadata.documentTypes).toHaveLength(32);
    expect(plan.snapshot.metadata.tags).toHaveLength(6);
    expect(plan.snapshot.metadata.fallbackType).toBe('Sonstiges');
    expect(plan.snapshot.metadata.aclFreigabeTag).toBe('ACL-Freigabe');
  });

  it('bildet erkannte Typen kontextabhängig auf kanonische Namen ab', () => {
    const cases: ReadonlyArray<readonly [string, string]> = [
      ['Arztbrief', 'Befundbericht'],
      ['Laborbefund', 'Befundbericht'],
      ['Besoldungsmitteilung', 'Gehaltsabrechnung'],
      ['Leasing', 'Vertrag'],
      ['Mietvertrag', 'Vertrag'],
      ['Schwerbehindertenausweis', 'Ausweis'],
      ['Merkblatt', 'Informationsmaterial'],
      ['Kassenbon', 'Quittung'],
      ['Rentenbescheid', 'Bescheid'],
    ];
    for (const [recognized, canonical] of cases)
      expect(resolveDocumentType(recognized, [], plan.snapshot).canonical).toBe(canonical);
    const precise = resolveDocumentType('Mietvertrag', [], plan.snapshot);
    expect(precise.precise).toBe('Mietvertrag');
    expect(precise.canonical).toBe('Vertrag');
    const unknown = resolveDocumentType('Fantasiebeleg', [], plan.snapshot);
    expect(unknown.canonical).toBe('Sonstiges');
    expect(unknown.unknown).toBe(true);
  });

  it('gibt ausschließlich kanonische Typen an Paperless weiter', async () => {
    const { result, trace } = await run(base({ documentType: 'Arztbrief' }));
    expect(result.kind).toBe('classified');
    if (result.kind !== 'classified') return;
    expect(result.documentType).toBe('Befundbericht');
    expect(result.canonicalDocumentType).toBe('Befundbericht');
    expect(trace.documentTypeResolution?.recognized).toBe('Arztbrief');
  });
});

describe('V3.1 – Personen und ACL', () => {
  it('vergibt bei einem Kind-Dokument nur die betroffene Person, nicht den Empfänger', async () => {
    const { result } = await run(
      base({
        mainConcern: 'Bescheid über Pia Fischer',
        affectedPersons: ['Pia Fischer'],
        subjects: ['Pia Fischer'],
        recipient: 'Christoph Fischer',
        direction: 'incoming',
      }),
    );
    expect(result.kind).toBe('classified');
    expect(tagsOf(result)).toContain('Person-Pia');
    expect(tagsOf(result)).not.toContain('Person-Christoph');
    expect(aclTags(tagsOf(result))).toEqual(['ACL-Pia']);
  });

  it('erkennt Emma auch bei einem Elternteil als Ansprechpartner', async () => {
    const { result } = await run(
      base({
        affectedPersons: ['Emma Fischer'],
        subjects: ['Emma Fischer'],
        recipient: 'Christoph Fischer',
        direction: 'incoming',
      }),
    );
    expect(tagsOf(result)).toContain('Person-Emma');
    expect(aclTags(tagsOf(result))).toEqual(['ACL-Emma']);
  });

  it('behandelt einen ausdrücklich gemeinsamen Ehevertrag als Ehepaar', async () => {
    const { result } = await run(
      base({
        mainConcern: 'Gemeinsamer Ehevertrag',
        documentType: 'Vertrag',
        preciseDocumentType: 'Ehevertrag',
        jointContext: 'couple',
        affectedPersons: ['Christoph Fischer', 'Rebecca Dernelle-Fischer'],
        subjects: ['Christoph Fischer', 'Rebecca Dernelle-Fischer'],
      }),
    );
    expect(result.kind).toBe('classified');
    expect(tagsOf(result)).toContain('Person-Christoph');
    expect(tagsOf(result)).toContain('Person-Rebecca');
    expect(aclTags(tagsOf(result))).toEqual(['ACL-Ehepaar']);
  });

  it('behandelt ein ausdrücklich an die Familie gerichtetes Schreiben als Familie', async () => {
    const { result } = await run(
      base({ jointContext: 'family', affectedPersons: ['Familie Fischer'] }),
    );
    expect(result.kind).toBe('classified');
    expect(tagsOf(result)).toContain('Person-Familie');
    expect(aclTags(tagsOf(result))).toEqual(['ACL-Familie']);
  });

  it('verlangt bei zwei Kindern und unbekannten Personen die Prüfung', async () => {
    const twoChildren = await run(
      base({
        affectedPersons: ['Emma Fischer', 'Pia Fischer'],
        subjects: ['Emma Fischer', 'Pia Fischer'],
      }),
    );
    expect(aclTags(tagsOf(twoChildren.result))).toEqual(['ACL-Prüfen']);
    expect(tagsOf(twoChildren.result)).toContain('Zuordnung prüfen');
    const unknown = await run(
      base({ affectedPersons: ['Unbekannte Person'], subjects: ['Unbekannte Person'] }),
    );
    expect(aclTags(tagsOf(unknown.result))).toEqual(['ACL-Prüfen']);
  });

  it('erkennt Namensvarianten ohne Akzent und OCR-Leerzeichen, aber nicht den bloßen Nachnamen', async () => {
    const variant = await run(
      base({ affectedPersons: ['Ann-Celine Fischer'], subjects: ['Ann-Celine Fischer'] }),
    );
    expect(tagsOf(variant.result)).toContain('Person-Ann-Celine');
    const surname = await run(base({ affectedPersons: ['Fischer'], subjects: ['Fischer'] }));
    expect(tagsOf(surname.result)).not.toContain('Person-Christoph');
    expect(aclTags(tagsOf(surname.result))).toEqual(['ACL-Prüfen']);
  });

  it('gibt niemals ACL-Freigabe aus und höchstens einen ACL-Vorschlag', async () => {
    for (const facts of [
      base(),
      base({ jointContext: 'couple', affectedPersons: ['Christoph Fischer', 'Rebecca Fischer'] }),
      base({ affectedPersons: [] }),
      base({ taxRelevant: true, actionRequired: true }),
    ]) {
      const { result } = await run(facts);
      expect(result.kind).toBe('classified');
      const tags = tagsOf(result);
      expect(tags).not.toContain('ACL-Freigabe');
      expect(aclTags(tags)).toHaveLength(1);
    }
  });

  it('vergibt keine Personen-Tags für lediglich erwähnte Personen', async () => {
    const { result } = await run(
      base({
        affectedPersons: [],
        subjects: [],
        additionalInformation: ['Ansprechpartnerin: Rebecca Dernelle-Fischer'],
      }),
    );
    expect(tagsOf(result)).not.toContain('Person-Rebecca');
    expect(aclTags(tagsOf(result))).toEqual(['ACL-Prüfen']);
  });

  it('bildet Titel deterministisch aus Aktenzeichen, Datum und Identität', async () => {
    const { result } = await run(base());
    expect(result.kind).toBe('classified');
    if (result.kind !== 'classified') return;
    expect(result.title).toBe('P21.1_20261120 Fischer, Emma Ärztlicher Befundbericht');
  });
});

describe('V3.1 – Tags, Datum und Suchbegriffe', () => {
  it('vergibt fachübergreifende Tags nur bei belegten Tatsachen', async () => {
    const tagged = await run(
      base({
        taxRelevant: true,
        actionRequired: true,
        dates: {
          explicitIssueDate: '2026-11-20',
          billingPeriod: null,
          contractStart: null,
          contractEnd: null,
          serviceDate: null,
          deadline: '2026-12-20',
          printDate: null,
          importDate: null,
          masterDataDate: null,
          birthDate: null,
          other: [],
        },
      }),
    );
    expect(tagsOf(tagged.result)).toContain('steuerrelevant');
    expect(tagsOf(tagged.result)).toContain('Frist');
    expect(tagsOf(tagged.result)).toContain('Handlungsbedarf');
    const plain = await run(base({ taxRelevant: null, actionRequired: null }));
    expect(tagsOf(plain.result)).not.toContain('steuerrelevant');
    expect(tagsOf(plain.result)).not.toContain('Handlungsbedarf');
  });

  it('verwendet Geburts-, Druck- und Stammdaten nicht als Ausstellungsdatum', () => {
    const facts = validateExtractedFactsDetailed(
      base({
        issueDate: '1980-01-01',
        dates: {
          explicitIssueDate: '1980-01-01',
          billingPeriod: null,
          contractStart: null,
          contractEnd: null,
          serviceDate: null,
          other: [],
          birthDate: '1980-01-01',
        },
      }),
      {
        today: '2026-12-16',
        snapshot: plan.snapshot,
        members: [],
        aliases: {},
        archiveFamily: '',
      },
    );
    expect(facts.facts?.dates?.birthDate).toBe('1980-01-01');
  });

  it('bewahrt gültige Suchanfragen und entfernt technische IDs', async () => {
    const { trace } = await run(
      base({ searchTerms: ['Arztbrief', 'IBAN DE89 3704 0044 0532 0130 00', 'Befundbericht'] }),
    );
    expect(trace.search.queries).toContain('Arztbrief');
    expect(trace.search.queries.join(' ')).not.toContain('DE89');
    expect(trace.search.sensitiveTermsRemoved).toBeGreaterThan(0);
  });
});
