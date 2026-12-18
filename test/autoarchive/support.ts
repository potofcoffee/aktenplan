import Database from 'better-sqlite3';
import type { PlanNode, PlanSnapshot } from '../../src/data/types.js';
import type { PlanService } from '../../src/data/index.js';
import type { ClassifyFn } from '../../src/autoarchive/processor.js';
import { initializeAutoArchiveSchema } from '../../src/autoarchive/store.js';
import type {
  AutoArchiveConfig,
  PaperlessDokument,
  AutoKlassifikation,
} from '../../src/autoarchive/types.js';
import type { ClassificationResult, ClassificationTrace } from '../../src/classifier/types.js';
import type { PaperlessClient } from '../../src/autoarchive/paperless-client.js';

export function testData(): Database.Database {
  const database = new Database(':memory:');
  initializeAutoArchiveSchema(database);
  return database;
}

export function testConfig(overrides: Partial<AutoArchiveConfig> = {}): AutoArchiveConfig {
  return {
    paperlessUrl: 'https://paperless.example.test',
    paperlessToken: 'token',
    triggerTag: 'Inbox',
    successTag: 'AI-Verarbeitet',
    testTag: 'AI-Test',
    reviewTag: 'Zuordnung prüfen',
    aclPruefenTag: 'ACL-Prüfen',
    aclFreigabeTag: 'ACL-Freigabe',
    intervallSekunden: 300,
    maxParallel: 1,
    maxVersuche: 3,
    backoffSekunden: 1,
    batchGroesse: 10,
    trockenlauf: false,
    selbstKlassifizieren: false,
    aclZuordnung: {
      'ACL-Person-1': { owner: 7, users: [{ userId: 7, permission: 1 }], groups: [] },
    },
    testGruppe: 99,
    aktenzeichenFeld: 'Aktenzeichen',
    ...overrides,
  };
}

function node(
  code: string,
  kind: PlanNode['kind'],
  parentCode: string | null,
  title = `Titel ${code}`,
): PlanNode {
  return {
    code,
    title,
    kind,
    parentCode,
    keywords: [title],
    prefix: 'P',
    classificationHint: null,
  };
}

function snapshot(commit = 'a'.repeat(40)): PlanSnapshot {
  const nodes = [
    node('P2', 'group', null),
    node('P21', 'subject', 'P2'),
    node('P21.1', 'file', 'P21'),
  ];
  return {
    nodes,
    byCode: new Map(nodes.map((entry) => [entry.code, entry])),
    children: new Map(),
    keywords: new Map(),
    keywordLabels: new Map(),
    commit,
    activatedAt: '2026-12-18T00:00:00.000Z',
    sourceFiles: [],
    metadata: {
      documentTypes: [{ name: 'Befundbericht', synonyms: [] }],
      fallbackType: 'Sonstiges',
      ambiguityHint: 'Mehrdeutig',
      tags: [
        { name: 'Zuordnung prüfen', rule: 'Prüfen' },
        { name: 'Sonstiges', rule: 'Auffangtyp' },
      ],
      personTagSource: 'secret',
      personTagsMultiple: false,
      personTagsAffectedOnly: true,
      familyPersonTag: 'Person-Familie',
      aclAllowed: ['ACL-Person-1', 'ACL-Ehepaar', 'ACL-Familie', 'ACL-Prüfen', 'ACL-Freigabe'],
      aclFreigabeTag: 'ACL-Freigabe',
      aclRules: {},
      manualOrSystemTags: ['Inbox', 'AI-Test', 'AI-Verarbeitet', 'ACL-Freigabe'],
      ambiguousSynonyms: new Map(),
      dateRules: [],
    },
  };
}

export function testPlan(commit?: string): PlanService {
  const plan = snapshot(commit);
  return { snapshot: plan } as unknown as PlanService;
}

export interface FakeDoc {
  id: number;
  title: string;
  documentDate: string | null;
  tags: string[];
  tagNames: readonly string[];
  customFields: Record<string, string>;
  owner: number | null;
  permissions: { user?: number; group?: number; permission: number }[];
  content: string;
  originalFileName: string | null;
}

export function fakeDocument(overrides: Partial<FakeDoc> = {}): FakeDoc {
  const basis: FakeDoc = {
    id: 1,
    title: 'Alt',
    documentDate: '2026-01-01',
    tags: ['Inbox'],
    tagNames: ['Inbox'],
    customFields: {},
    owner: null,
    permissions: [],
    content: 'Ein Befundbericht vom 01.06.2026. Lesbar und eindeutig.',
    originalFileName: 'brief.pdf',
    ...overrides,
  };
  return { ...basis, tagNames: overrides.tagNames ?? [...basis.tags] };
}

/** Zustandsbehafteter Paperless-Ersatz mit denselben Verträgen wie der Client. */
export class FakePaperless {
  public readonly docs = new Map<number, FakeDoc>();
  public readonly patches: { id: number; patch: unknown }[] = [];
  public readonly createdTags: string[] = [];
  private readonly tagIds = new Map<string, number>([
    ['Inbox', 1],
    ['AI-Verarbeitet', 2],
    ['AI-Test', 3],
    ['Zuordnung prüfen', 4],
    ['ACL-Prüfen', 5],
    ['ACL-Freigabe', 6],
    ['ACL-Person-1', 7],
    ['Sonstiges', 8],
  ]);
  private readonly fieldIds = new Map<string, number>([['Aktenzeichen', 10]]);

  public constructor(documents: FakeDoc[] = [fakeDocument()]) {
    for (const document of documents) this.docs.set(document.id, document);
  }

  public client(): PaperlessClient {
    return this as unknown as PaperlessClient;
  }

  public getDocument(id: number): Promise<PaperlessDokument> {
    const doc = this.docs.get(id);
    if (!doc) throw new Error('Paperless-Antwort 404');
    const customFields: Record<string, unknown> = {};
    for (const [name, value] of Object.entries(doc.customFields)) {
      const fieldId = this.fieldIds.get(name);
      if (fieldId !== undefined) customFields[String(fieldId)] = value;
    }
    const benannt: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(customFields)) {
      const name = [...this.fieldIds].find(([, fieldId]) => String(fieldId) === key)?.[0];
      if (name) benannt[name] = value;
    }
    return Promise.resolve({
      id: doc.id,
      title: doc.title,
      documentDate: doc.documentDate,
      correspondent: null,
      documentType: null,
      tags: doc.tags.map((tag: string) => this.tagIds.get(tag) ?? -1),
      tagNames: [...doc.tags],
      customFields: benannt,
      owner: doc.owner,
      permissions: doc.permissions,
      originalFileName: doc.originalFileName,
      content: doc.content,
    });
  }

  public documentText(id: number): Promise<string> {
    const doc = this.docs.get(id);
    if (!doc) throw new Error('Paperless-Antwort 404');
    return Promise.resolve(doc.content);
  }

  public ensureTag(name: string): Promise<number> {
    if (/freigabe/iu.test(name)) throw new Error('Tag nicht zulässig');
    const existing = this.tagIds.get(name);
    if (existing !== undefined) return Promise.resolve(existing);
    this.tagIds.set(name, this.tagIds.size + 100);
    this.createdTags.push(name);
    return Promise.resolve(this.tagIds.get(name)!);
  }

  public applyPatch(
    id: number,
    patch: {
      title?: string;
      documentDate?: string | null;
      tagsAdd?: readonly string[];
      tagsRemove?: readonly string[];
      customFields?: Readonly<Record<string, string>>;
      owner?: number;
      permissions?: readonly { user?: number; group?: number; permission: number }[];
    },
  ): Promise<void> {
    const doc = this.docs.get(id);
    if (!doc) throw new Error('Paperless-Antwort 404');
    this.patches.push({ id, patch });
    if (patch.title !== undefined) doc.title = patch.title;
    if (patch.documentDate !== undefined) doc.documentDate = patch.documentDate;
    if (patch.owner !== undefined) doc.owner = patch.owner;
    if (patch.permissions !== undefined) doc.permissions = [...patch.permissions];
    for (const name of patch.tagsRemove ?? []) doc.tags = doc.tags.filter((tag) => tag !== name);
    for (const name of patch.tagsAdd ?? []) if (!doc.tags.includes(name)) doc.tags.push(name);
    for (const [name, value] of Object.entries(patch.customFields ?? {}))
      doc.customFields[name] = value;
    return Promise.resolve();
  }

  public listDocumentsByTag(name: string, limit: number): Promise<readonly number[]> {
    return Promise.resolve(
      [...this.docs.values()]
        .filter((doc) => doc.tags.includes(name))
        .slice(0, limit)
        .map((doc: FakeDoc) => doc.id),
    );
  }

  public readback(
    id: number,
    expected: {
      title?: string;
      documentDate?: string | null;
      tagsAdd?: readonly string[];
      tagsRemove?: readonly string[];
      customFields?: Readonly<Record<string, string>>;
      owner?: number;
      permissions?: readonly { user?: number; group?: number; permission: number }[];
    },
  ): Promise<{ ok: boolean; fehler: readonly string[] }> {
    const doc = this.docs.get(id);
    if (!doc) return Promise.resolve({ ok: false, fehler: ['dokument'] });
    const fehler: string[] = [];
    if (expected.title !== undefined && doc.title !== expected.title) fehler.push('titel');
    if (expected.documentDate !== undefined && doc.documentDate !== expected.documentDate)
      fehler.push('datum');
    for (const tag of expected.tagsAdd ?? []) if (!doc.tags.includes(tag)) fehler.push('tag');
    for (const tag of expected.tagsRemove ?? []) if (doc.tags.includes(tag)) fehler.push('tag');
    for (const [name, value] of Object.entries(expected.customFields ?? {}))
      if (doc.customFields[name] !== value) fehler.push('aktenzeichen');
    if (expected.owner !== undefined && doc.owner !== expected.owner) fehler.push('owner');
    for (const permission of expected.permissions ?? []) {
      if (
        !doc.permissions.some(
          (entry) =>
            entry.user === permission.user &&
            entry.group === permission.group &&
            entry.permission === permission.permission,
        )
      )
        fehler.push('permission');
    }
    return Promise.resolve({ ok: fehler.length === 0, fehler: [...new Set(fehler)] });
  }
}

export function classifiedResult(
  overrides: Partial<Extract<ClassificationResult, { kind: 'classified' }>> = {},
): ClassificationResult {
  return {
    kind: 'classified',
    code: 'P21.1',
    title: 'P21.1_20260601 Mustermann, Hans Befund',
    documentDate: '2026-06-01',
    correspondent: null,
    documentType: 'Befundbericht',
    language: 'de',
    tags: ['ACL-Person-1'],
    customFields: [{ field_name: 'Aktenzeichen', value: 'P21.1' }],
    events: [],
    facts: {} as never,
    dateUncertain: false,
    dateReviewReason: null,
    aclTag: 'ACL-Person-1',
    aclRule: 'Eindeutig betroffene Person.',
    snapshotCommit: 'a'.repeat(40),
    candidates: [],
    ...overrides,
  };
}

export function klassifikation(overrides: Partial<AutoKlassifikation> = {}): AutoKlassifikation {
  return {
    code: 'P21.1',
    title: 'Neuer Titel',
    documentDate: '2026-06-01',
    correspondent: null,
    documentType: 'Befundbericht',
    tags: ['ACL-Person-1'],
    aclTag: 'ACL-Person-1',
    customFields: { Aktenzeichen: 'P21.1' },
    dateUncertain: false,
    personConfident: true,
    fachlichUnsicher: false,
    snapshotCommit: 'a'.repeat(40),
    quelle: 'aktenplan',
    ...overrides,
  };
}

export function classifyFertig(result: ClassificationResult = classifiedResult()): ClassifyFn {
  return () => Promise.resolve(result);
}

export function classifyFehler(meldung: string): ClassifyFn {
  return () => Promise.reject(new Error(meldung));
}

export function traceMitKandidaten(): ClassificationTrace {
  return {
    selection: {
      offered: [
        { code: 'P21.1', evidence: 4, offered: true },
        { code: 'P21', evidence: 4, offered: true },
      ],
    },
  } as unknown as ClassificationTrace;
}
