import type { ClassificationResult } from './types.js';

export interface PaperlessSchema {
  readonly properties: Record<string, unknown>;
  readonly required: readonly string[];
}

/**
 * Nur feste, unkritische Feldbezeichner dürfen in Fehlermeldungen und Logs
 * erscheinen. Schemaeigene Feldnamen oder Werte werden nie übernommen.
 */
export type PaperlessField =
  | 'classification_profile'
  | 'title'
  | 'document_date'
  | 'correspondent'
  | 'document_type'
  | 'language'
  | 'tags'
  | 'custom_fields'
  | 'custom_fields.value'
  | 'events'
  | `events[${number}].title`
  | `events[${number}].date`
  | `events[${number}].time`
  | `events[${number}].kind`
  | 'required_field';

/** Feste, maschinenlesbare Gründe; niemals Freitexte oder Feldwerte. */
export type PaperlessMismatchReason =
  | 'profile_incomplete'
  | 'field_type_unsupported'
  | 'unsupported_schema'
  | 'custom_field_unavailable'
  | 'enum_value_missing'
  | 'empty_value_not_allowed'
  | 'empty_date_not_allowed'
  | 'value_altered'
  | 'array_size_constraint'
  | 'required_field_unrepresentable';

export type PaperlessMismatchCode =
  'classification_profile_unavailable' | 'classification_profile_mismatch';

/**
 * `profile` betrifft jedes Dokument (ein generell unbrauchbares Profil),
 * `document` nur das konkrete Dokument (ein ansonsten gültiges Profil).
 */
export interface PaperlessMismatch {
  readonly code: PaperlessMismatchCode;
  readonly scope: 'profile' | 'document';
  readonly field: PaperlessField;
  readonly reason: PaperlessMismatchReason;
}

export type PaperlessValueResult =
  | { readonly ok: true; readonly value: Record<string, unknown> }
  | { readonly ok: false; readonly mismatch: PaperlessMismatch };

type FieldOutcome<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly mismatch: PaperlessMismatch };

function accepted<T>(value: T): FieldOutcome<T> {
  return { ok: true, value };
}

function rejected<T>(mismatch: PaperlessMismatch): FieldOutcome<T> {
  return { ok: false, mismatch };
}

function profileIssue(field: PaperlessField, reason: PaperlessMismatchReason): PaperlessMismatch {
  return { code: 'classification_profile_unavailable', scope: 'profile', field, reason };
}

function documentIssue(field: PaperlessField, reason: PaperlessMismatchReason): PaperlessMismatch {
  return { code: 'classification_profile_mismatch', scope: 'document', field, reason };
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

/**
 * Baut den Paperless-AI-Wert oder liefert einen typisierten Fehler mit
 * sicherem Feldpfad und festem Grund. Es wird nie ein undifferenziertes `null`
 * für fachlich verschiedene Inkompatibilitäten verwendet.
 */
export function buildPaperlessValue(
  result: ClassificationResult,
  schema: PaperlessSchema,
): PaperlessValueResult {
  if (result.kind !== 'classified' || !hasClassificationProfile(schema))
    return {
      ok: false,
      mismatch: profileIssue('classification_profile', 'profile_incomplete'),
    };
  const output: Record<string, unknown> = {};
  const required = new Set(schema.required);
  for (const [field, raw] of Object.entries(schema.properties)) {
    if (field === 'created') continue;
    if (field === 'title') {
      const outcome = enumValue(raw, result.title, required.has(field), 'title');
      if (!outcome.ok) return { ok: false, mismatch: outcome.mismatch };
      output[field] = outcome.value;
    } else if (field === 'document_date') {
      const outcome = documentDateValue(raw, result.documentDate, required.has(field));
      if (!outcome.ok) return { ok: false, mismatch: outcome.mismatch };
      output[field] = outcome.value;
    } else if (field === 'correspondent') {
      const outcome = enumValue(raw, result.correspondent, required.has(field), 'correspondent');
      if (!outcome.ok) return { ok: false, mismatch: outcome.mismatch };
      if (outcome.value !== undefined) output[field] = outcome.value;
    } else if (field === 'document_type') {
      const outcome = enumValue(raw, result.documentType, required.has(field), 'document_type');
      if (!outcome.ok) return { ok: false, mismatch: outcome.mismatch };
      if (outcome.value !== undefined) output[field] = outcome.value;
    } else if (field === 'language') {
      const language = result.language === 'unknown' ? null : result.language;
      const outcome = enumValue(raw, language, required.has(field), 'language');
      if (!outcome.ok) return { ok: false, mismatch: outcome.mismatch };
      if (outcome.value !== undefined) output[field] = outcome.value;
    } else if (field === 'tags') {
      const tags = tagsFor(raw, result.tags);
      if (!tags.ok) return { ok: false, mismatch: tags.mismatch };
      output[field] = tags.value;
    } else if (field === 'custom_fields') {
      const fields = customFields(raw, result.code);
      if (!fields.ok) return { ok: false, mismatch: fields.mismatch };
      output[field] = fields.value;
    } else if (field === 'events') {
      const events = mapEvents(raw, result.events);
      if (!events.ok) return { ok: false, mismatch: events.mismatch };
      output[field] = events.value;
    } else if (required.has(field)) {
      // Der Schema-Feldname ist nicht vertrauenswürdig und wird nie übernommen.
      return {
        ok: false,
        mismatch: profileIssue('required_field', 'required_field_unrepresentable'),
      };
    }
  }
  for (const name of required)
    if (!(name in output) || output[name] === undefined)
      return {
        ok: false,
        mismatch: profileIssue('required_field', 'required_field_unrepresentable'),
      };
  if (output['title'] !== result.title)
    return { ok: false, mismatch: documentIssue('title', 'value_altered') };
  if (output['document_date'] !== result.documentDate)
    return { ok: false, mismatch: documentIssue('document_date', 'value_altered') };
  return { ok: true, value: output };
}

/**
 * Ein unbekanntes Dokumentdatum wird ausdrücklich als leerer String gesendet. Nur
 * ein Enum ohne leeren Wert macht das Profil für dieses Dokument inkompatibel;
 * es wird keine globale Schemalockerung und kein anderer Datumswert erfunden.
 */
function documentDateValue(
  rule: unknown,
  value: string,
  required: boolean,
): FieldOutcome<string | null | undefined> {
  if (!value) {
    if (isRecord(rule) && Array.isArray(rule['enum']))
      return rule['enum'].includes('')
        ? accepted('')
        : rejected(documentIssue('document_date', 'empty_date_not_allowed'));
    if (
      isRecord(rule) &&
      rule['type'] !== undefined &&
      rule['type'] !== 'string' &&
      !(Array.isArray(rule['type']) && rule['type'].includes('string'))
    )
      return rejected(profileIssue('document_date', 'field_type_unsupported'));
    return accepted('');
  }
  return enumValue(rule, value, required, 'document_date');
}

function eventField(index: number, name: string): PaperlessField {
  if (name === 'title' || name === 'date' || name === 'time' || name === 'kind')
    return `events[${index}].${name}`;
  return 'events';
}

function mapEvents(
  raw: unknown,
  events: readonly { title: string; date: string; time: string; kind: string }[],
): FieldOutcome<unknown[]> {
  if (!events.length) return accepted([]);
  if (!isRecord(raw) || !isRecord(raw['items']) || !isRecord(raw['items']['properties']))
    return rejected(profileIssue('events', 'unsupported_schema'));
  const properties = raw['items']['properties'];
  const required = new Set(
    Array.isArray(raw['items']['required'])
      ? raw['items']['required'].filter((value): value is string => typeof value === 'string')
      : [],
  );
  const mapped: Array<Record<string, unknown>> = [];
  for (const [index, event] of events.entries()) {
    const source: Record<string, string> = {
      title: event.title,
      date: event.date,
      time: event.time,
      kind: event.kind,
    };
    const item: Record<string, unknown> = {};
    for (const [field, rule] of Object.entries(properties)) {
      const path: PaperlessField = eventField(index, field);
      const value = source[field];
      if (value === undefined) {
        if (required.has(field))
          return rejected(documentIssue(path, 'required_field_unrepresentable'));
        continue;
      }
      const outcome = enumValue(rule, value, required.has(field), path);
      if (!outcome.ok) return rejected(outcome.mismatch);
      if (outcome.value === undefined && required.has(field))
        return rejected(documentIssue(path, 'required_field_unrepresentable'));
      if (outcome.value !== undefined) item[field] = outcome.value;
    }
    mapped.push(item);
  }
  return accepted(mapped);
}

function customFields(
  raw: unknown,
  code: string,
): FieldOutcome<unknown[] | Record<string, unknown>> {
  if (!isRecord(raw)) return rejected(profileIssue('custom_fields', 'unsupported_schema'));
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
      return rejected(profileIssue('custom_fields', 'custom_field_unavailable'));
    if (Array.isArray(valueRule['enum']) && !valueRule['enum'].includes(code))
      return rejected(documentIssue('custom_fields.value', 'enum_value_missing'));
    return accepted([{ field_name: 'Aktenzeichen', value: code }]);
  }
  if (isRecord(raw['properties']) && isRecord(raw['properties']['Aktenzeichen'])) {
    const rule = raw['properties']['Aktenzeichen'];
    if (rule['type'] !== 'string')
      return rejected(profileIssue('custom_fields', 'custom_field_unavailable'));
    if (Array.isArray(rule['enum']) && !rule['enum'].includes(code))
      return rejected(documentIssue('custom_fields.value', 'enum_value_missing'));
    return accepted({ Aktenzeichen: code });
  }
  return rejected(profileIssue('custom_fields', 'unsupported_schema'));
}

/**
 * Leerer Wert, den das Feld-Schema tatsächlich zulässt und den der
 * Paperless-AI-Applier als Nichtänderung behandelt. Bevorzugt wird `null` nur,
 * wenn das Profil ihn ausdrücklich erlaubt; sonst der zulässige leere String.
 * Ein Enum ohne Leerwert liefert bewusst keinen Ersatzwert.
 */
function emptyRepresentation(rule: unknown): { readonly value: string | null } | null {
  if (!isRecord(rule)) return { value: '' };
  const enumValues = Array.isArray(rule['enum']) ? rule['enum'] : null;
  const allowsString = stringType(rule['type']);
  const allowsNull = nullType(rule['type']) || rule['nullable'] === true;
  if (enumValues) {
    if (allowsNull && enumValues.includes(null)) return { value: null };
    if (allowsString && enumValues.includes('')) return { value: '' };
    return null;
  }
  if (allowsNull) return { value: null };
  if (allowsString) return { value: '' };
  return null;
}

function nullType(value: unknown): boolean {
  return value === 'null' || (Array.isArray(value) && value.includes('null'));
}

function enumValue(
  rule: unknown,
  value: string | null,
  required: boolean,
  field: PaperlessField,
): FieldOutcome<string | null | undefined> {
  const allowsString = !isRecord(rule) || stringType(rule['type']);
  const allowsNull = isRecord(rule) && (nullType(rule['type']) || rule['nullable'] === true);
  if (isRecord(rule) && rule['type'] !== undefined && !allowsString && !allowsNull)
    return rejected(profileIssue(field, 'field_type_unsupported'));
  if (value) {
    if (!allowsString)
      return required ? rejected(documentIssue(field, 'enum_value_missing')) : accepted(undefined);
    if (isRecord(rule) && Array.isArray(rule['enum'])) {
      const enumValues = rule['enum'] as unknown[];
      const match = enumValues.find(
        (candidate: unknown) =>
          typeof candidate === 'string' &&
          candidate.toLocaleLowerCase('de') === value.toLocaleLowerCase('de'),
      );
      if (typeof match === 'string') return accepted(match);
      if (required) return rejected(documentIssue(field, 'enum_value_missing'));
      const optionalEmpty = emptyRepresentation(rule);
      return accepted(optionalEmpty ? optionalEmpty.value : undefined);
    }
    return accepted(value);
  }
  if (!required) return accepted(undefined);
  const empty = emptyRepresentation(rule);
  return empty !== null
    ? accepted(empty.value)
    : rejected(documentIssue(field, 'empty_value_not_allowed'));
}

/**
 * Übernimmt die vom Klassifikator bereits validierten Tags. Ein vorhandenes Enum
 * legt nur die Schreibweise fest; es wird nichts hinzugefügt. Vorschläge, die das
 * Schema nicht darstellen kann, machen das Profil inkompatibel statt sie stillschweigend
 * zu verlieren – insbesondere Personen- und ACL-Tags.
 */
function tagsFor(rule: unknown, proposed: readonly string[]): FieldOutcome<string[]> {
  if (!isRecord(rule) || rule['type'] !== 'array')
    return rejected(profileIssue('tags', 'field_type_unsupported'));
  const items = rule['items'];
  if (!isRecord(items) || !stringType(items['type']))
    return rejected(profileIssue('tags', 'field_type_unsupported'));
  const minimum = optionalLimit(rule['minItems']);
  const maximum = optionalLimit(rule['maxItems']);
  const lower = minimum ?? 0;
  const upper = maximum ?? Number.POSITIVE_INFINITY;
  if (minimum === null || maximum === null || upper < lower)
    return rejected(profileIssue('tags', 'unsupported_schema'));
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
      if (match === undefined) return rejected(documentIssue('tags', 'enum_value_missing'));
      value = match;
    }
    if (isAclFreigabe(value)) continue;
    const key = tagKey(value);
    if (seen.has(key)) continue;
    seen.add(key);
    selected.push(value);
  }
  return selected.length >= lower && selected.length <= upper
    ? accepted(selected)
    : rejected(documentIssue('tags', 'array_size_constraint'));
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
