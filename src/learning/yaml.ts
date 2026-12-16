import {
  isAlias,
  isMap,
  isSeq,
  isScalar,
  parseDocument,
  YAMLMap,
  YAMLSeq,
  type Document,
  type ParsedNode,
} from 'yaml';
import { germanCompare } from './normalize.js';

export interface KeywordAddition {
  readonly term: string;
  readonly codes: readonly string[];
}

export interface KeywordRemoval {
  readonly term: string;
  readonly code: string;
}

export function parseEditable(source: string, file: string): Document.Parsed {
  if (Buffer.byteLength(source, 'utf8') > 2_000_000)
    throw new Error(`${file}: Datei überschreitet 2 MB.`);
  const document = parseDocument(source, { schema: 'core', uniqueKeys: true, prettyErrors: false });
  if (document.errors.length > 0)
    throw new Error(`${file}: ungültiges YAML (${document.errors[0]?.message ?? 'Parsefehler'}).`);
  if (document.warnings.length > 0) throw new Error(`${file}: YAML-Warnung, Änderung abgebrochen.`);
  if (document.contents && containsAliasOrTag(document.contents))
    throw new Error(`${file}: YAML-Aliase und Tags sind nicht zulässig.`);
  return document;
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

function keywordMap(document: Document.Parsed, file: string): YAMLMap {
  const map = document.get('stichwoerter', true);
  if (!isMap(map)) throw new Error(`${file}: stichwoerter muss eine Zuordnung sein.`);
  return map;
}

function keyText(key: unknown): string | null {
  if (typeof key === 'string') return key;
  if (isScalar(key) && typeof key.value === 'string') return key.value;
  return null;
}

function sequenceStrings(sequence: YAMLSeq): string[] {
  return sequence.items
    .map((item) => keyText(item))
    .filter((item): item is string => item !== null);
}

/** Liest das Stichwortregister ohne Änderung; Mehrfachverweise bleiben erhalten. */
export function readKeywordRegister(
  source: string,
  file = 'register/stichwoerter.yaml',
): Map<string, string[]> {
  const map = keywordMap(parseEditable(source, file), file);
  const result = new Map<string, string[]>();
  for (const pair of map.items) {
    const key = keyText(pair.key);
    if (key === null || !isSeq(pair.value)) continue;
    result.set(key, sequenceStrings(pair.value));
  }
  return result;
}

function sortedMap(document: Document.Parsed, source: YAMLMap, file: string): YAMLMap {
  const target = new YAMLMap();
  if (source.commentBefore !== undefined) target.commentBefore = source.commentBefore;
  if (source.comment !== undefined) target.comment = source.comment;
  if (source.spaceBefore !== undefined) target.spaceBefore = source.spaceBefore;
  for (const pair of [...source.items].sort((a, b) =>
    germanCompare(keyText(a.key) ?? '', keyText(b.key) ?? ''),
  )) {
    if (keyText(pair.key) === null) throw new Error(`${file}: ungültiger Stichwortschlüssel.`);
    if (!isSeq(pair.value)) throw new Error(`${file}: Stichwortziel muss eine Liste sein.`);
    target.items.push(pair);
  }
  void document;
  return target;
}

function serialize(document: Document.Parsed): string {
  return document.toString({ lineWidth: 0, indent: 2 });
}

/**
 * Ergänzt Stichwörter sortiert nach deutscher Wörterbuchsortierung. Bestehende
 * Schlüssel, Kommentare und AZ-Verweise bleiben unverändert erhalten.
 */
export function applyKeywordAdditions(
  source: string,
  additions: readonly KeywordAddition[],
  file = 'register/stichwoerter.yaml',
): string {
  const document = parseEditable(source, file);
  const map = keywordMap(document, file);
  for (const addition of additions) {
    if (!addition.term || addition.codes.length === 0) continue;
    if (addition.term.length > 80 || /[\u0000-\u001f]/u.test(addition.term))
      throw new Error('Ungültiger Stichwortbegriff.');
    let pair = map.items.find((item) => keyText(item.key) === addition.term);
    if (pair && !isSeq(pair.value)) throw new Error(`${file}: Stichwortziel muss eine Liste sein.`);
    if (!pair) {
      pair = document.createPair(addition.term, document.createNode([]));
      map.items.push(pair);
    }
    if (!isSeq(pair.value)) throw new Error(`${file}: Stichwortziel muss eine Liste sein.`);
    const existing = new Set(sequenceStrings(pair.value));
    for (const code of addition.codes) {
      if (!/^[A-Za-z0-9][A-Za-z0-9.-]{0,39}$/u.test(code))
        throw new Error(`Ungültiges Aktenzeichen: ${code}`);
      if (!existing.has(code)) {
        pair.value.items.push(document.createNode(code));
        existing.add(code);
      }
    }
  }
  const ordered = sortedMap(document, map, file);
  document.set('stichwoerter', ordered);
  return serialize(document);
}

/** Entfernt ausschließlich die genannten AZ-Verweise; fremde Einträge bleiben erhalten. */
export function applyKeywordRemovals(
  source: string,
  removals: readonly KeywordRemoval[],
  file = 'register/stichwoerter.yaml',
): string {
  const document = parseEditable(source, file);
  const map = keywordMap(document, file);
  for (const removal of removals) {
    const pair = map.items.find((item) => keyText(item.key) === removal.term);
    if (!pair || !isSeq(pair.value)) continue;
    pair.value.items = pair.value.items.filter((item) => keyText(item) !== removal.code);
    if (pair.value.items.length === 0) map.items = map.items.filter((item) => item !== pair);
  }
  document.set('stichwoerter', sortedMap(document, map, file));
  return serialize(document);
}

/** Setzt einen classification_hint an einer bestehenden Position ohne AZ-Änderung. */
export function applyClassificationHint(
  source: string,
  code: string,
  hint: string,
  file: string,
): string {
  const document = parseEditable(source, file);
  if (!/^[A-Za-z0-9][A-Za-z0-9.-]{0,39}$/u.test(code)) throw new Error('Ungültiges Aktenzeichen.');
  if (!hint.trim() || hint.length > 2000) throw new Error('Ungültiger fachlicher Hinweis.');
  if (file === 'register/einzelakten.yaml') {
    const register = document.get('akten', true);
    if (!isMap(register)) throw new Error(`${file}: akten muss eine Zuordnung sein.`);
    const entry = register.get(code, true);
    if (entry === undefined) throw new Error(`Position nicht gefunden: ${code}`);
    register.set(
      code,
      typeof entry === 'string' ? { title: entry, classification_hint: hint } : entry,
    );
    if (isMap(entry)) entry.set('classification_hint', hint);
    return serialize(document);
  }
  const groups = document.get('groups', true);
  if (!isMap(groups)) throw new Error(`${file}: groups muss eine Zuordnung sein.`);
  let found = false;
  for (const groupPair of groups.items) {
    const groupCode = keyText(groupPair.key) ?? '';
    const group = groupPair.value;
    if (!isMap(group)) continue;
    if (groupCode === code) {
      group.set('classification_hint', document.createNode(hint));
      found = true;
    }
    const subjects = group.get('subjects', true);
    if (!isMap(subjects)) continue;
    for (const subjectPair of subjects.items) {
      const subjectCode = keyText(subjectPair.key) ?? '';
      const subjectList = subjectPair.value;
      if (!isSeq(subjectList)) continue;
      if (subjectCode === code) {
        setHintOnPosition(subjectList, 0, hint, document);
        found = true;
      }
      subjectList.items.forEach((_entry, index) => {
        if (`${String(subjectCode)}.${index + 1}` === code) {
          setHintOnPosition(subjectList, index, hint, document);
          found = true;
        }
      });
    }
  }
  if (!found) throw new Error(`Position nicht gefunden: ${code}`);
  return serialize(document);
}

function setHintOnPosition(
  list: YAMLSeq,
  index: number,
  hint: string,
  document: Document.Parsed,
): void {
  const entry = list.items[index];
  if (typeof entry === 'string') {
    list.set(index, document.createNode({ title: entry, classification_hint: hint }));
    return;
  }
  if (!isMap(entry)) throw new Error('Position hat ein ungültiges Format.');
  entry.set('classification_hint', document.createNode(hint));
}

/** Fügt eine manuell freigegebene Einzelakte mit vom Menschen vergebenem AZ hinzu. */
export function applySingleFile(
  source: string,
  code: string,
  title: string,
  file = 'register/einzelakten.yaml',
): string {
  const document = parseEditable(source, file);
  if (!/^.+-[A-Z0-9]*\d{3}$/u.test(code)) throw new Error('Einzelakten-AZ ist ungültig.');
  if (!title.trim() || title.length > 200) throw new Error('Ungültiger Einzeltitel.');
  const register = document.get('akten', true);
  if (!isMap(register)) throw new Error(`${file}: akten muss eine Zuordnung sein.`);
  if (register.has(code)) throw new Error(`Aktenzeichen existiert bereits: ${code}`);
  register.set(code, document.createNode(title.trim()));
  return serialize(document);
}

/** Fügt manuell eine neue Sach- oder Untergruppe ein, ohne bestehende Codes zu verschieben. */
export function applyNewPosition(
  source: string,
  parentCode: string,
  code: string,
  title: string,
  file: string,
): string {
  const document = parseEditable(source, file);
  const prefix = document.get('prefix');
  if (typeof prefix !== 'string' || !/^[A-Z][A-Z0-9]*$/u.test(prefix))
    throw new Error(`${file}: Aktenplanpräfix ist ungültig.`);
  if (!title.trim() || title.length > 200) throw new Error('Ungültiger Positionstitel.');
  const groups = document.get('groups', true);
  if (!isMap(groups)) throw new Error(`${file}: groups muss eine Zuordnung sein.`);
  const groupMatch = new RegExp(`^${prefix}\\d$`, 'u').exec(parentCode);
  if (groupMatch) {
    const group = groups.get(parentCode, true);
    if (!isMap(group)) throw new Error(`Elternposition nicht gefunden: ${parentCode}`);
    const subjects = group.get('subjects', true);
    if (!isMap(subjects)) throw new Error(`${file}: subjects muss eine Zuordnung sein.`);
    if (!new RegExp(`^${prefix}${parentCode.slice(-1)}\\d$`, 'u').test(code))
      throw new Error('Neue Sachgruppe muss zum übergeordneten Hauptgruppenbereich passen.');
    if (subjects.has(code)) throw new Error(`Aktenzeichen existiert bereits: ${code}`);
    subjects.set(code, document.createNode([title.trim()]));
    return serialize(document);
  }
  const subjectMatch = new RegExp(`^${prefix}\\d\\d$`, 'u').exec(parentCode);
  if (subjectMatch) {
    const groupCode = `${prefix}${parentCode[prefix.length]}`;
    const group = groups.get(groupCode, true);
    if (!isMap(group)) throw new Error(`Elternposition nicht gefunden: ${parentCode}`);
    const subjects = group.get('subjects', true);
    if (!isMap(subjects)) throw new Error(`${file}: subjects muss eine Zuordnung sein.`);
    const positions = subjects.get(parentCode, true);
    if (!isSeq(positions) || positions.items.length === 0)
      throw new Error(`Elternposition nicht gefunden: ${parentCode}`);
    const expectedCode = `${parentCode}.${positions.items.length}`;
    if (code !== expectedCode)
      throw new Error(`Die nächste freie Untergruppe unter ${parentCode} ist ${expectedCode}.`);
    positions.items.push(document.createNode(title.trim()));
    return serialize(document);
  }
  throw new Error(
    'Neue Positionen sind nur unter einer bestehenden Haupt- oder Sachgruppe zulässig.',
  );
}
