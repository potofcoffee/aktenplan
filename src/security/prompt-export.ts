import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import type { PlanSnapshot } from '../data/types.js';

const PROMPT_EXPORT_PATH = '/aktenplan.prompt.txt';
const naturalCollator = new Intl.Collator('de', { numeric: true, sensitivity: 'base' });

export interface PromptExport {
  readonly body: string;
  readonly entryCount: number;
  readonly byteLength: number;
  readonly etag: string;
}

function normalizedWhitespace(value: string): string {
  return value.replace(/\s+/gu, ' ').trim();
}

function normalizedLabel(value: string): string {
  return normalizedWhitespace(value).toLocaleLowerCase('de');
}

function compareNatural(left: string, right: string): number {
  return naturalCollator.compare(left, right) || (left < right ? -1 : left > right ? 1 : 0);
}

function keywordsForNode(snapshot: PlanSnapshot, code: string, title: string): string[] {
  const node = snapshot.byCode.get(code);
  if (!node) return [];
  const titleKey = normalizedLabel(title);
  const labels = new Map<string, string>();
  for (const rawKeyword of node.keywords) {
    const keyword = normalizedWhitespace(rawKeyword);
    const key = normalizedLabel(keyword);
    if (!key || key === titleKey) continue;
    const previous = labels.get(key);
    if (!previous || keyword < previous) labels.set(key, keyword);
  }
  return [...labels.values()].sort(compareNatural);
}

export function buildPromptExport(snapshot: PlanSnapshot, includeKeywords: boolean): PromptExport {
  const nodes = new Map<string, { readonly code: string; readonly title: string }>();
  for (const node of snapshot.nodes) {
    if (nodes.has(node.code)) continue;
    const title = normalizedWhitespace(node.title);
    if (!node.code.trim() || !title) throw new Error('Ungültiger Eintrag im Aktenplan-Snapshot.');
    nodes.set(node.code, { code: node.code, title });
  }
  if (nodes.size === 0) throw new Error('Der Aktenplan enthält keine exportierbaren Einträge.');

  const lines = [...nodes.values()]
    .sort((left, right) => compareNatural(left.code, right.code))
    .map(({ code, title }) => {
      const keywords = includeKeywords ? keywordsForNode(snapshot, code, title) : [];
      const hint = normalizedWhitespace(snapshot.byCode.get(code)?.classificationHint ?? '');
      return `${code} ${title}${keywords.length > 0 ? ` | ${keywords.join('; ')}` : ''}${
        hint ? ` | Hinweis: ${hint}` : ''
      }`;
    });
  const body = `${lines.join('\n')}\n`;
  return Object.freeze({
    body,
    entryCount: lines.length,
    byteLength: Buffer.byteLength(body, 'utf8'),
    etag: `"${createHash('sha256').update(body, 'utf8').digest('hex')}"`,
  });
}

export function createPromptExportSignature(secret: string, includeKeywords: boolean): string {
  const signedQuery = includeKeywords ? 'keywords=1' : 'keywords=0';
  return createHmac('sha256', secret)
    .update(`aktenplan-signed-export:v1:${PROMPT_EXPORT_PATH}?${signedQuery}`)
    .digest('hex');
}

export function verifyPromptExportSignature(
  signature: unknown,
  secret: string,
  includeKeywords: boolean,
): boolean {
  if (typeof signature !== 'string' || !/^[a-f0-9]{64}$/.test(signature)) return false;
  const actual = Buffer.from(signature, 'hex');
  const expected = Buffer.from(createPromptExportSignature(secret, includeKeywords), 'hex');
  return timingSafeEqual(actual, expected);
}

export function verifyPromptExportQuery(
  query: Readonly<Record<string, unknown>>,
  secret: string,
): boolean {
  if (Object.keys(query).some((key) => key !== 'signature' && key !== 'keywords')) return false;
  const rawKeywords = query['keywords'];
  if (rawKeywords !== undefined && rawKeywords !== '1') return false;
  return verifyPromptExportSignature(query['signature'], secret, rawKeywords === '1');
}

export function createSignedPromptExportUrl(
  baseUrl: string,
  secret: string,
  includeKeywords: boolean,
): string {
  const url = new URL(PROMPT_EXPORT_PATH, baseUrl);
  if (includeKeywords) url.searchParams.set('keywords', '1');
  url.searchParams.set('signature', createPromptExportSignature(secret, includeKeywords));
  return url.toString();
}
