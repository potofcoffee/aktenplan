import { createHash } from 'node:crypto';
import type { PlanSnapshot } from '../data/types.js';

export const PAPERLESS_FORMAT_PATH = '/api/exports/paperless/filename-format';

export interface PaperlessFormatExport {
  readonly body: string;
  readonly etag: string;
  readonly entryCount: number;
}

function safeSegment(code: string, title: string): string {
  if (!/^[A-Z][A-Z0-9.-]*$/u.test(code)) throw new Error('Ungültiges Aktenzeichen.');
  const label = title
    .normalize('NFC')
    .replace(/[<>:"/\\|?*\p{Cc}]/gu, '-')
    .replace(/\s+/gu, ' ')
    .trim()
    .replace(/[. ]+$/u, '');
  if (!label) throw new Error('Leere Aktenplanbezeichnung.');
  const segment = code + ' ' + label;
  if (Buffer.byteLength(segment, 'utf8') > 240)
    throw new Error('Aktenplan-Verzeichnisname zu lang.');
  return segment;
}

/** Verwendet die validierten Elternbeziehungen, niemals die Syntax des Aktenzeichens. */
export function buildPaperlessFormat(snapshot: PlanSnapshot): PaperlessFormatExport {
  if (snapshot.nodes.length === 0) throw new Error('Kein Aktenplan verfügbar.');
  const paths = new Map<string, string>();
  const resolve = (code: string, ancestors: ReadonlySet<string>): string => {
    if (ancestors.has(code)) throw new Error('Zyklische Aktenplan-Hierarchie.');
    const cached = paths.get(code);
    if (cached !== undefined) return cached;
    const node = snapshot.byCode.get(code);
    if (!node) throw new Error('Fehlender Aktenplaneintrag.');
    const segment = safeSegment(node.code, node.title);
    const parent = node.parentCode
      ? resolve(node.parentCode, new Set([...ancestors, code])) + '/'
      : '';
    const result = parent + segment;
    if (Buffer.byteLength(result, 'utf8') > 700) throw new Error('Aktenpfad zu lang.');
    paths.set(code, result);
    return result;
  };

  const codes = snapshot.nodes.map((node) => node.code).sort();
  if (new Set(codes).size !== codes.length) throw new Error('Doppelte Aktenzeichen.');
  const mapping = Object.fromEntries(codes.map((code) => [code, resolve(code, new Set())]));
  // JSON-Strings sind in Jinja quotierte Literale. Daten gelangen nie als Jinja-Code in die Vorlage.
  const body =
    '{% set aktenplan = ' +
    JSON.stringify(mapping) +
    ' %}' +
    "{% set az = custom_fields | get_cf_value('Aktenzeichen', '') | trim %}" +
    "{% set pfad = aktenplan.get(az, '_Unbekanntes-Aktenzeichen' if az else '_Ohne-Aktenzeichen') %}" +
    "{% set beschreibung = title %}" +
    "{% if az in aktenplan and (title.startswith(az ~ ' ') or title.startswith(az ~ '_') or title == az) %}" +
    '{% set beschreibung = title[(az | length):] | trim %}' +
    "{% if beschreibung.startswith('_') %}{% set beschreibung = beschreibung[1:] | trim %}{% endif %}" +
    '{% endif %}' +
    "{{ pfad }}/{{ az if az in aktenplan else ('UNBEKANNT' if az else 'UNKLASSIFIZIERT') }}" +
    "_{{ created_year }}{{ created_month }}{{ created_day }} {{ beschreibung or 'Dokument' }} [{{ doc_pk }}]\n";
  if (Buffer.byteLength(body, 'utf8') > 60_000)
    throw new Error('Paperless-Dateinamenvorlage zu groß.');
  return Object.freeze({
    body,
    etag: '"' + createHash('sha256').update(body, 'utf8').digest('hex') + '"',
    entryCount: codes.length,
  });
}
