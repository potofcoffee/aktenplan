import type { ClassificationResult } from './types.js';

export interface PaperlessSchema {
  readonly properties: Record<string, unknown>;
  readonly required: readonly string[];
}

export function readDocumentSchema(value: unknown): PaperlessSchema | null {
  if (
    !isRecord(value) ||
    value['type'] !== 'object' ||
    !isRecord(value['properties']) ||
    !Array.isArray(value['required'])
  )
    return null;
  const required = value['required'];
  if (required.some((entry) => typeof entry !== 'string')) return null;
  let count = 0;
  const visit = (item: unknown, depth: number): boolean => {
    if (depth > 12 || ++count > 1200 || !isRecord(item)) return false;
    if (
      '$ref' in item ||
      'patternProperties' in item ||
      'allOf' in item ||
      'anyOf' in item ||
      'oneOf' in item
    )
      return false;
    for (const child of Object.values(item)) {
      if (Array.isArray(child)) {
        if (child.length > 200) return false;
        for (const entry of child) if (isRecord(entry) && !visit(entry, depth + 1)) return false;
      } else if (isRecord(child) && !visit(child, depth + 1)) return false;
    }
    return true;
  };
  if (!visit(value, 0)) return null;
  return { properties: value['properties'], required: required as string[] };
}

export function hasClassificationProfile(schema: PaperlessSchema): boolean {
  const custom = schema.properties['custom_fields'];
  if (
    !('title' in schema.properties) ||
    !('document_date' in schema.properties) ||
    !('custom_fields' in schema.properties)
  )
    return false;
  if (!schema.required.includes('title') || !schema.required.includes('document_date'))
    return false;
  if (!isRecord(custom)) return false;
  if (isRecord(custom['items']) && isRecord(custom['items']['properties'])) {
    const properties = custom['items']['properties'];
    const field = properties['field_name'];
    const value = properties['value'];
    return (
      isRecord(field) &&
      Array.isArray(field['enum']) &&
      field['enum'].includes('Aktenzeichen') &&
      isRecord(value) &&
      (value['type'] === 'string' ||
        (Array.isArray(value['type']) && value['type'].includes('string')))
    );
  }
  const textField = isRecord(custom['properties'])
    ? custom['properties']['Aktenzeichen']
    : undefined;
  return (
    isRecord(textField) &&
    (textField['type'] === 'string' ||
      (Array.isArray(textField['type']) && textField['type'].includes('string')))
  );
}

export function buildPaperlessValue(
  result: ClassificationResult,
  schema: PaperlessSchema,
): Record<string, unknown> | null {
  if (result.kind !== 'classified' || !hasClassificationProfile(schema)) return null;
  const output: Record<string, unknown> = {};
  const required = new Set(schema.required);
  for (const [field, raw] of Object.entries(schema.properties)) {
    if (field === 'created') continue;
    if (field === 'title') output[field] = enumValue(raw, result.title, required.has(field));
    else if (field === 'document_date')
      output[field] = documentDateValue(raw, result.documentDate, required.has(field));
    else if (field === 'correspondent')
      output[field] = enumValue(raw, result.correspondent, required.has(field));
    else if (field === 'document_type')
      output[field] = enumValue(raw, result.documentType, required.has(field));
    else if (field === 'language')
      output[field] =
        enumValue(
          raw,
          result.language === 'unknown' ? null : result.language,
          required.has(field),
        ) ?? emptyValue(raw);
    else if (field === 'tags') {
      const tags = tagsFor(raw, result.tags);
      if (tags === null) return null;
      output[field] = tags;
    } else if (field === 'custom_fields') {
      const fields = customFields(raw, result.code);
      if (fields === null) return null;
      output[field] = fields;
    } else if (field === 'events') {
      const events = mapEvents(raw, result.events);
      if (events === null) return null;
      output[field] = events;
    } else if (required.has(field)) output[field] = emptyValue(raw);
  }
  for (const name of required) if (!(name in output)) return null;
  for (const name of required) if (output[name] === undefined) return null;
  if (output['title'] !== result.title || output['document_date'] !== result.documentDate)
    return null;
  return output;
}

/**
 * Ein unbekanntes Dokumentdatum wird ausdrücklich als leerer String gesendet. Nur
 * ein Enum ohne leeren Wert macht das Profil inkompatibel; es wird keine globale
 * Schemalockerung und kein anderer Datumswert erfunden.
 */
function documentDateValue(
  rule: unknown,
  value: string,
  required: boolean,
): string | null | undefined {
  if (!value) {
    if (isRecord(rule) && Array.isArray(rule['enum']))
      return rule['enum'].includes('') ? '' : undefined;
    if (
      isRecord(rule) &&
      rule['type'] !== undefined &&
      rule['type'] !== 'string' &&
      !(Array.isArray(rule['type']) && rule['type'].includes('string'))
    )
      return undefined;
    return '';
  }
  return enumValue(rule, value, required);
}

/** Prüft, ob das angeforderte Profil einen leeren `document_date`-Wert darstellen kann. */
export function documentDateAllowsEmpty(schema: PaperlessSchema): boolean {
  const rule = schema.properties['document_date'];
  if (!isRecord(rule)) return false;
  if (Array.isArray(rule['enum'])) return rule['enum'].includes('');
  return (
    rule['type'] === undefined ||
    rule['type'] === 'string' ||
    (Array.isArray(rule['type']) && rule['type'].includes('string'))
  );
}

function mapEvents(
  raw: unknown,
  events: readonly { title: string; date: string; time: string; kind: string }[],
): unknown[] | null {
  if (!events.length) return [];
  if (!isRecord(raw) || !isRecord(raw['items']) || !isRecord(raw['items']['properties']))
    return null;
  const properties = raw['items']['properties'];
  const required = new Set(
    Array.isArray(raw['items']['required'])
      ? raw['items']['required'].filter((value): value is string => typeof value === 'string')
      : [],
  );
  const mapped: Array<Record<string, unknown>> = [];
  for (const event of events) {
    const source: Record<string, string> = {
      title: event.title,
      date: event.date,
      time: event.time,
      kind: event.kind,
    };
    const item: Record<string, unknown> = {};
    for (const [field, rule] of Object.entries(properties)) {
      const value = source[field];
      if (value !== undefined) {
        const allowed = enumValue(rule, value, required.has(field));
        if (allowed === undefined && required.has(field)) return null;
        if (allowed !== undefined) item[field] = allowed;
      } else if (required.has(field)) return null;
    }
    mapped.push(item);
  }
  return mapped;
}

function customFields(raw: unknown, code: string): unknown[] | Record<string, unknown> | null {
  if (!isRecord(raw)) return null;
  if (raw['type'] === 'array' && isRecord(raw['items']) && isRecord(raw['items']['properties'])) {
    const props = raw['items']['properties'];
    const nameRule = props['field_name'];
    const valueRule = props['value'];
    if (
      !isRecord(nameRule) ||
      !Array.isArray(nameRule['enum']) ||
      !nameRule['enum'].includes('Aktenzeichen') ||
      !isRecord(valueRule) ||
      (valueRule['type'] !== 'string' &&
        !(Array.isArray(valueRule['type']) && valueRule['type'].includes('string')))
    )
      return null;
    if (Array.isArray(valueRule['enum']) && !valueRule['enum'].includes(code)) return null;
    return [{ field_name: 'Aktenzeichen', value: code }];
  }
  if (isRecord(raw['properties']) && isRecord(raw['properties']['Aktenzeichen'])) {
    const rule = raw['properties']['Aktenzeichen'];
    if (rule['type'] !== 'string' || (Array.isArray(rule['enum']) && !rule['enum'].includes(code)))
      return null;
    return { Aktenzeichen: code };
  }
  return null;
}

function enumValue(
  rule: unknown,
  value: string | null,
  required: boolean,
): string | null | undefined {
  if (
    isRecord(rule) &&
    rule['type'] !== undefined &&
    rule['type'] !== 'string' &&
    !(Array.isArray(rule['type']) && rule['type'].includes('string'))
  )
    return undefined;
  if (value) {
    if (isRecord(rule) && Array.isArray(rule['enum'])) {
      const enumValues = rule['enum'] as unknown[];
      const match = enumValues.find(
        (candidate: unknown) =>
          typeof candidate === 'string' &&
          candidate.toLocaleLowerCase('de') === value.toLocaleLowerCase('de'),
      );
      if (typeof match === 'string') return match;
      return required ? undefined : emptyEnum(rule['enum']);
    }
    return value;
  }
  return required ? emptyEnum(isRecord(rule) ? rule['enum'] : undefined) : undefined;
}

function emptyEnum(value: unknown): string | undefined {
  return Array.isArray(value)
    ? value.find((entry): entry is string => typeof entry === 'string' && entry === '')
    : undefined;
}

function emptyValue(rule: unknown): unknown {
  if (!isRecord(rule)) return '';
  if (Array.isArray(rule['enum'])) return emptyEnum(rule['enum']);
  if (rule['type'] === 'array') return [];
  if (rule['type'] === 'boolean') return false;
  if (rule['type'] === 'integer' || rule['type'] === 'number') return 0;
  if (Array.isArray(rule['type']) && rule['type'].includes('null')) return null;
  if (rule['type'] === 'string') return '';
  return undefined;
}

/**
 * Übernimmt die vom Klassifikator bereits validierten Tags. Ein vorhandenes Enum
 * legt nur die Schreibweise fest; es wird nichts hinzugefügt. Vorschläge, die das
 * Schema nicht darstellen kann, machen es inkompatibel statt sie stillschweigend
 * zu verlieren – insbesondere Personen- und ACL-Tags.
 */
function tagsFor(rule: unknown, proposed: readonly string[]): string[] | null {
  if (!isRecord(rule) || rule['type'] !== 'array') return null;
  const items = rule['items'];
  if (!isRecord(items) || !stringType(items['type'])) return null;
  const minimum = optionalLimit(rule['minItems']);
  const maximum = optionalLimit(rule['maxItems']);
  if (minimum === null || maximum === null) return null;
  const lower = minimum ?? 0;
  const upper = maximum ?? Number.POSITIVE_INFINITY;
  if (upper < lower) return null;
  const allowed = Array.isArray(items['enum'])
    ? items['enum'].filter((value): value is string => typeof value === 'string')
    : null;
  const selected: string[] = [];
  const seen = new Set<string>();
  for (const tag of proposed) {
    if (isAclFreigabe(tag)) continue;
    let value = tag;
    if (allowed) {
      const match = allowed.find((candidate) => tagKey(candidate) === tagKey(tag));
      if (match === undefined) return null;
      value = match;
    }
    if (isAclFreigabe(value)) continue;
    const key = tagKey(value);
    if (seen.has(key)) continue;
    seen.add(key);
    selected.push(value);
  }
  return selected.length >= lower && selected.length <= upper ? selected : null;
}

function stringType(value: unknown): boolean {
  return (
    value === undefined ||
    value === 'string' ||
    (Array.isArray(value) && value.some((entry) => entry === 'string'))
  );
}

function optionalLimit(value: unknown): number | null | undefined {
  if (value === undefined) return undefined;
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function tagKey(value: string): string {
  return value
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/gu, '')
    .toLocaleLowerCase('de')
    .trim();
}

/** ACL-Freigabe bleibt in jeder Schreibweise ausgeschlossen. */
function isAclFreigabe(value: string): boolean {
  return tagKey(value).replace(/[^\p{L}\p{N}]/gu, '') === 'aclfreigabe';
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
