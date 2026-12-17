import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { parseDocument, type ParsedNode, isAlias, isMap, isSeq } from 'yaml';
import { z } from 'zod';
import type { DateRule, MetadataSnapshot, NodeKind, PlanNode, PlanSnapshot } from './types.js';

const text = z.string().trim().min(1);
const hintText = z.string().trim().min(1).max(2000);
/** Rückwärtskompatibel: bisher ein reiner Titelstring, jetzt optional ein Objekt mit Hinweis. */
const positionSchema = z.union([
  text,
  z.object({ title: text, classification_hint: hintText.optional() }).strict(),
]);
const groupSchema = z
  .object({
    title: text,
    classification_hint: hintText.optional(),
    subjects: z.record(z.string(), z.array(positionSchema).min(1)),
  })
  .strict();
const planFileSchema = z
  .object({
    version: text,
    prefix: z.string().regex(/^[A-Z][A-Z0-9]*$/),
    groups: z.record(z.string(), groupSchema),
  })
  .strict();
const registerSchema = z
  .object({ status: text, akten: z.record(z.string(), positionSchema) })
  .strict();

interface Position {
  readonly title: string;
  readonly hint: string | null;
}

function position(
  value: string | { title: string; classification_hint?: string | undefined },
): Position {
  return typeof value === 'string'
    ? { title: value, hint: null }
    : { title: value.title, hint: value.classification_hint ?? null };
}
const keywordsSchema = z
  .object({ version: text, stichwoerter: z.record(text, z.array(text).min(1)) })
  .strict();

const documentTypesSchema = z
  .object({
    schema_version: z.literal(1),
    dokumenttypen: z.array(z.object({ name: text, synonyme: z.array(text) }).strict()).min(1),
    regeln: z
      .object({
        neuanlage_durch_ki: z.literal(false),
        unbekannt: text,
        pruefung_bei_unsicherheit: z.boolean(),
        hinweis: text,
      })
      .strict(),
  })
  .strict();

const tagsSchema = z
  .object({
    schema_version: z.literal(1),
    tags: z.array(z.object({ name: text, regel: text }).strict()).min(1),
    personentags: z
      .object({
        quelle: text,
        mehrfach: z.boolean(),
        nur_betroffene: z.boolean(),
        gemeinsam: text,
      })
      .strict(),
    acl: z
      .object({
        erlaubt: z.array(text).min(1),
        maximal: z.literal(1),
        freigabe_tag: text,
        freigabe_durch_ki: z.literal(false),
        regeln: z.record(text, text),
      })
      .strict(),
    manuell_oder_system: z.array(text),
    regeln: z
      .object({
        neuanlage_durch_ki: z.literal(false),
        bestehende_tags_erhalten: z.literal(true),
        sachklassifikation: text,
        historische_tags: text,
      })
      .strict(),
  })
  .strict();

const dateRulesSchema = z
  .object({
    schema_version: z.literal(1),
    regeln: z
      .array(
        z
          .object({
            id: text,
            dokumenttyp: text,
            aktenzeichen: text,
            korrespondenten: z.array(text).min(1),
            bei_fehlendem_ausstellungsdatum: z.literal('erster_tag_abrechnungsmonat'),
          })
          .strict(),
      )
      .max(100),
  })
  .strict();

const normalizeKey = (value: string): string =>
  value
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/gu, '')
    .toLocaleLowerCase('de')
    .replace(/\s+/gu, ' ')
    .trim();

/**
 * Optionales Metadata-Verzeichnis mit Datumsregeln (Issue #20). Fehlt die Datei,
 * gibt es keine Sonderregeln. Ist sie vorhanden aber ungültig, wirft die Funktion
 * und der letzte gültige Snapshot bleibt aktiv.
 */
async function loadDateRules(
  root: string,
  onFile: (file: string, document: Record<string, unknown>) => void,
): Promise<readonly DateRule[]> {
  const file = 'metadaten/datumsregeln.yaml';
  let source: string;
  try {
    source = await readFile(path.join(root, file), 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return Object.freeze([]);
    throw error;
  }
  const document = parseYaml(source, file);
  onFile(file, document);
  const parsed = dateRulesSchema.parse(document);
  const ids = new Set<string>();
  const rules: DateRule[] = [];
  for (const rule of parsed.regeln) {
    const key = normalizeKey(rule.id);
    if (ids.has(key)) throw new Error(`${file}: doppelte Regel-ID: ${rule.id}`);
    ids.add(key);
    rules.push(
      Object.freeze({
        id: rule.id,
        dokumenttyp: rule.dokumenttyp,
        aktenzeichen: rule.aktenzeichen,
        korrespondenten: Object.freeze([...rule.korrespondenten]),
        strategie: 'erster_tag_abrechnungsmonat' as const,
      }),
    );
  }
  return Object.freeze(rules);
}

/** Lädt und validiert die fachlichen Metadatenverzeichnisse aus dem Datenrepository. */
async function loadMetadata(
  root: string,
  onFile: (file: string, document: Record<string, unknown>) => void,
): Promise<MetadataSnapshot> {
  const typeFile = 'metadaten/dokumenttypen.yaml';
  const tagFile = 'metadaten/tags.yaml';
  const typesDocument = await parseFile(path.join(root, typeFile));
  const tagsDocument = await parseFile(path.join(root, tagFile));
  onFile(typeFile, typesDocument);
  onFile(tagFile, tagsDocument);
  const types = documentTypesSchema.parse(typesDocument);
  const tags = tagsSchema.parse(tagsDocument);

  const names = new Set<string>();
  for (const entry of types.dokumenttypen) {
    const key = normalizeKey(entry.name);
    if (names.has(key))
      throw new Error(`${typeFile}: doppelter kanonischer Dokumenttyp: ${entry.name}`);
    names.add(key);
  }
  const synonyms = new Map<string, Set<string>>();
  const addSynonym = (value: string, canonical: string): void => {
    const key = normalizeKey(value);
    if (!key) return;
    const targets = synonyms.get(key) ?? new Set<string>();
    targets.add(canonical);
    synonyms.set(key, targets);
  };
  for (const entry of types.dokumenttypen) {
    addSynonym(entry.name, entry.name);
    for (const synonym of entry.synonyme) addSynonym(synonym, entry.name);
  }
  const ambiguousSynonyms = new Map<string, readonly string[]>();
  for (const [key, targets] of synonyms)
    if (targets.size > 1) ambiguousSynonyms.set(key, [...targets].sort());

  const tagNames = new Set<string>();
  for (const entry of tags.tags) {
    const key = normalizeKey(entry.name);
    if (tagNames.has(key)) throw new Error(`${tagFile}: doppelter Tag: ${entry.name}`);
    tagNames.add(key);
  }
  for (const name of tags.acl.erlaubt) {
    const key = normalizeKey(name);
    if (tagNames.has(key)) throw new Error(`${tagFile}: doppelter Tag: ${name}`);
    tagNames.add(key);
  }
  if (!tags.manuell_oder_system.includes(tags.acl.freigabe_tag))
    throw new Error(`${tagFile}: Freigabe-Tag ist nicht als manuell/system markiert.`);
  const dateRules = await loadDateRules(root, onFile);

  return Object.freeze({
    documentTypes: Object.freeze(
      types.dokumenttypen.map((entry) =>
        Object.freeze({ name: entry.name, synonyms: Object.freeze([...entry.synonyme]) }),
      ),
    ),
    fallbackType: types.regeln.unbekannt,
    ambiguityHint: types.regeln.hinweis,
    tags: Object.freeze(
      tags.tags.map((entry) => Object.freeze({ name: entry.name, rule: entry.regel })),
    ),
    personTagSource: tags.personentags.quelle,
    personTagsMultiple: tags.personentags.mehrfach,
    personTagsAffectedOnly: tags.personentags.nur_betroffene,
    familyPersonTag: tags.personentags.gemeinsam,
    aclAllowed: Object.freeze([...tags.acl.erlaubt]),
    aclFreigabeTag: tags.acl.freigabe_tag,
    aclRules: Object.freeze({ ...tags.acl.regeln }),
    manualOrSystemTags: Object.freeze([...tags.manuell_oder_system]),
    ambiguousSynonyms,
    dateRules,
  });
}

function parseYaml(source: string, file: string): Record<string, unknown> {
  if (Buffer.byteLength(source, 'utf8') > 2_000_000)
    throw new Error(`${file}: Datei überschreitet 2 MB.`);
  const doc = parseDocument(source, { schema: 'core', uniqueKeys: true, prettyErrors: false });
  if (doc.errors.length > 0)
    throw new Error(`${file}: ungültiges YAML (${doc.errors[0]?.message ?? 'Parsefehler'}).`);
  if (doc.warnings.length > 0) throw new Error(`${file}: YAML-Warnung, Validierung abgebrochen.`);
  if (doc.contents && containsAliasOrTag(doc.contents))
    throw new Error(`${file}: YAML-Aliase und Tags sind nicht zulässig.`);
  return z.record(z.string(), z.unknown()).parse(doc.toJS({ mapAsMap: false, maxAliasCount: 20 }));
}

function containsAliasOrTag(node: ParsedNode): boolean {
  if (isAlias(node)) return true;
  if ('anchor' in node && node.anchor) return true;
  if ('tag' in node && node.tag) return true;
  if (isMap(node))
    return node.items.some(
      (item) =>
        containsAliasOrTag(item.key) || (item.value !== null && containsAliasOrTag(item.value)),
    );
  if (isSeq(node)) return node.items.some((item) => item !== null && containsAliasOrTag(item));
  return false;
}

async function listYamlFiles(directory: string): Promise<string[]> {
  const entries = await readdir(directory, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    const resolved = path.join(directory, entry.name);
    if (entry.isDirectory()) files.push(...(await listYamlFiles(resolved)));
    else if (entry.isFile() && entry.name.endsWith('.yaml')) files.push(resolved);
  }
  return files.sort();
}

async function parseFile(file: string): Promise<Record<string, unknown>> {
  return parseYaml(await readFile(file, 'utf8'), path.basename(file));
}

function addNode(
  nodes: PlanNode[],
  seen: Set<string>,
  code: string,
  title: string,
  kind: NodeKind,
  prefix: string,
  parentCode: string | null,
  hint: string | null = null,
): void {
  if (seen.has(code)) throw new Error(`Doppeltes Aktenzeichen: ${code}`);
  seen.add(code);
  nodes.push({ code, title, kind, prefix, parentCode, keywords: [], classificationHint: hint });
}

export async function loadSnapshot(
  root: string,
  commit = 'unbekannt',
  activatedAt = new Date().toISOString(),
): Promise<PlanSnapshot> {
  const planFiles = await listYamlFiles(path.join(root, 'aktenplaene'));
  if (planFiles.length === 0) throw new Error('Keine Aktenplan-YAML-Dateien gefunden.');
  const nodes: PlanNode[] = [];
  const seen = new Set<string>();
  const prefixes = new Set<string>();
  const sourceFiles: Array<{ path: string; document: Record<string, unknown> }> = [];

  for (const file of planFiles) {
    const parsed = planFileSchema.parse(await parseFile(file));
    sourceFiles.push({
      path: path.relative(root, file).split(path.sep).join('/'),
      document: parsed,
    });
    const prefix = parsed.prefix;
    if (prefixes.has(prefix)) throw new Error(`Doppelter Präfix: ${prefix}`);
    prefixes.add(prefix);
    for (const [groupCode, group] of Object.entries(parsed.groups)) {
      if (!new RegExp(`^${prefix}\\d$`).test(groupCode))
        throw new Error(`Ungültige Hauptgruppe: ${groupCode}`);
      addNode(
        nodes,
        seen,
        groupCode,
        group.title,
        'group',
        prefix,
        null,
        group.classification_hint ?? null,
      );
      for (const [subjectCode, rawSubjects] of Object.entries(group.subjects)) {
        if (subjectCode !== `${groupCode}0` && !new RegExp(`^${groupCode}\\d$`).test(subjectCode))
          throw new Error(`Ungültige Sachgruppe: ${subjectCode}`);
        const positions = rawSubjects.map(position);
        const [subject, ...subsubjects] = positions;
        if (!subject) throw new Error(`Titel fehlt: ${subjectCode}`);
        addNode(
          nodes,
          seen,
          subjectCode,
          subject.title,
          'subject',
          prefix,
          groupCode,
          subject.hint,
        );
        subsubjects.forEach((entry, index) =>
          addNode(
            nodes,
            seen,
            `${subjectCode}.${index + 1}`,
            entry.title,
            'subsubject',
            prefix,
            subjectCode,
            entry.hint,
          ),
        );
      }
    }
  }

  const registerFile = 'register/einzelakten.yaml';
  const registerDocument = await parseFile(path.join(root, registerFile));
  sourceFiles.push({ path: registerFile, document: registerDocument });
  const register = registerSchema.parse(registerDocument);
  for (const [code, rawEntry] of Object.entries(register.akten)) {
    const entry = position(rawEntry);
    const parentCode = code.replace(/-\d{3}$/, '');
    const parent = nodes.find((node) => node.code === parentCode);
    if (!/^.+-\d{3}$/.test(code) || !parent)
      throw new Error(`Einzelakte ohne gültige übergeordnete Sach-/Untergruppe: ${code}`);
    if (!['subject', 'subsubject'].includes(parent.kind))
      throw new Error(`Einzelakte mit ungültiger Ebene: ${code}`);
    addNode(nodes, seen, code, entry.title, 'file', parent.prefix, parentCode, entry.hint);
  }

  const keywordPath = 'register/stichwoerter.yaml';
  const keywordDocument = await parseFile(path.join(root, keywordPath));
  sourceFiles.push({ path: keywordPath, document: keywordDocument });
  const keywordFile = keywordsSchema.parse(keywordDocument);
  const keywordMap = new Map<string, string[]>();
  const keywordLabels = new Map<string, string>();
  for (const [keyword, codes] of Object.entries(keywordFile.stichwoerter)) {
    const normalized = keyword.toLocaleLowerCase('de');
    keywordMap.set(normalized, codes);
    keywordLabels.set(normalized, keyword);
    for (const code of codes)
      if (!seen.has(code)) throw new Error(`Stichwortziel nicht vorhanden: ${keyword}`);
  }
  const codedNodes = nodes.map((node) => ({
    ...node,
    keywords: Object.entries(keywordFile.stichwoerter)
      .filter(([, codes]) => codes.includes(node.code))
      .map(([keyword]) => keyword),
  }));
  const metadata = await loadMetadata(root, (file, document) =>
    sourceFiles.push({ path: file, document }),
  );
  const byCode = new Map(codedNodes.map((node) => [node.code, node]));
  const children = new Map<string, PlanNode[]>();
  for (const node of codedNodes)
    if (node.parentCode)
      children.set(node.parentCode, [...(children.get(node.parentCode) ?? []), node]);
  return Object.freeze({
    nodes: Object.freeze(codedNodes),
    byCode,
    children,
    keywords: keywordMap,
    keywordLabels,
    metadata,
    commit,
    activatedAt,
    sourceFiles: Object.freeze(
      sourceFiles.map((file) => Object.freeze({ ...file, document: Object.freeze(file.document) })),
    ),
  });
}
