import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { parseDocument, type ParsedNode, isAlias, isMap, isSeq } from 'yaml';
import { z } from 'zod';
import type { NodeKind, PlanNode, PlanSnapshot } from './types.js';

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
    commit,
    activatedAt,
    sourceFiles: Object.freeze(
      sourceFiles.map((file) => Object.freeze({ ...file, document: Object.freeze(file.document) })),
    ),
  });
}
