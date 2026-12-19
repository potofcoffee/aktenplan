import Fastify from 'fastify';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createPlanService, type PlanService } from '../../src/data/index.js';
import { loadSnapshot } from '../../src/data/loader.js';
import {
  buildPaperlessValue,
  readDocumentSchema,
  type PaperlessMismatch,
  type PaperlessSchema,
} from '../../src/classifier/paperless.js';
import { registerClassifierRoutes } from '../../src/classifier/routes.js';
import type { ClassificationResult } from '../../src/classifier/types.js';
import type { AppConfig } from '../../src/config/env.js';
import { paperlessAi411CorrespondentSchema } from '../fixtures/classifier/paperless-ai-v4.11-correspondent-schema.js';

let plan: PlanService;
beforeAll(async () => {
  plan = createPlanService(
    await loadSnapshot('test/fixtures/classifier-issue24', 'issue31-synthetisch'),
  );
});

const baseResult = {
  kind: 'classified',
  code: 'P31',
  title: 'P31_20250601 Allgemeine Geschäftsbedingungen',
  documentDate: '2025-06-01',
  dateUncertain: false,
  dateReviewReason: null,
  correspondent: null,
  documentType: 'Informationsmaterial',
  language: 'de',
  tags: [],
  customFields: [{ field_name: 'Aktenzeichen', value: 'P31' }],
  events: [],
  facts: {} as ClassificationResult extends { kind: 'classified'; facts: infer F } ? F : never,
  snapshotCommit: 'synthetisch',
  candidates: [],
} satisfies ClassificationResult;

function schemaWithCorrespondent(rule: unknown, required: boolean): PaperlessSchema {
  const parsed = readDocumentSchema({
    type: 'object',
    additionalProperties: false,
    properties: {
      title: { type: 'string' },
      document_date: { type: 'string' },
      correspondent: rule,
      custom_fields: {
        type: 'array',
        items: {
          type: 'object',
          required: ['field_name', 'value'],
          properties: {
            field_name: { type: 'string', enum: ['Aktenzeichen'] },
            value: { type: 'string' },
          },
        },
      },
    },
    required: ['title', 'document_date', 'custom_fields', ...(required ? ['correspondent'] : [])],
  });
  expect(parsed).not.toBeNull();
  return parsed!;
}

function schemaWithField(
  field: 'document_type' | 'language',
  rule: unknown,
  required: boolean,
): PaperlessSchema {
  const parsed = readDocumentSchema({
    type: 'object',
    additionalProperties: false,
    properties: {
      title: { type: 'string' },
      document_date: { type: 'string' },
      custom_fields: {
        type: 'array',
        items: {
          type: 'object',
          required: ['field_name', 'value'],
          properties: {
            field_name: { type: 'string', enum: ['Aktenzeichen'] },
            value: { type: 'string' },
          },
        },
      },
      [field]: rule,
    },
    required: ['title', 'document_date', 'custom_fields', ...(required ? [field] : [])],
  });
  expect(parsed).not.toBeNull();
  return parsed!;
}

function okValue(result: ClassificationResult, schema: PaperlessSchema): Record<string, unknown> {
  const outcome = buildPaperlessValue(result, schema);
  expect(outcome.ok).toBe(true);
  if (!outcome.ok) throw new Error('Gültiger Wert erwartet');
  return outcome.value;
}

function mismatchFor(result: ClassificationResult, schema: PaperlessSchema): PaperlessMismatch {
  const outcome = buildPaperlessValue(result, schema);
  expect(outcome.ok).toBe(false);
  if (outcome.ok) throw new Error('Profilfehler erwartet');
  return outcome.mismatch;
}

describe('Issue #31 – fehlender Korrespondent im Paperless-AI-Adapter', () => {
  it('lässt ein optionales Feld bei fehlendem Wert weg und erhält Titel und Aktenzeichen', () => {
    const value = okValue(baseResult, schemaWithCorrespondent({ type: 'string' }, false));
    expect(value).not.toHaveProperty('correspondent');
    expect(JSON.stringify(value)).not.toContain('correspondent');
    expect(value['title']).toBe(baseResult.title);
    expect(value['custom_fields']).toEqual([{ field_name: 'Aktenzeichen', value: 'P31' }]);
  });

  it('liefert bei einem nullable Pflichtfeld null als schema-konforme Nichtänderung', () => {
    for (const rule of [
      { type: ['string', 'null'] },
      { type: 'string', nullable: true },
      { type: ['string', 'null'], enum: ['Beispielwerk', null] },
    ]) {
      const value = okValue(baseResult, schemaWithCorrespondent(rule, true));
      expect(value).toHaveProperty('correspondent');
      expect(value['correspondent']).toBeNull();
      const roundTrip: unknown = JSON.parse(JSON.stringify(value));
      expect(roundTrip).toMatchObject({ correspondent: null });
    }
  });

  it('liefert bei einem zulässigen leeren String einen leeren String', () => {
    for (const rule of [
      { type: 'string' },
      { type: 'string', enum: ['Beispielwerk', ''] },
      { type: ['string', 'null'], enum: ['Beispielwerk', ''] },
    ]) {
      const value = okValue(baseResult, schemaWithCorrespondent(rule, true));
      expect(value['correspondent']).toBe('');
      expect(JSON.parse(JSON.stringify(value))).toMatchObject({ correspondent: '' });
    }
  });

  it('meldet ein Pflicht-Enum ohne Leerwert präzise, aber ohne Werte oder Inhalte', () => {
    const mismatch = mismatchFor(
      baseResult,
      schemaWithCorrespondent({ type: 'string', enum: ['Beispielwerk'] }, true),
    );
    expect(mismatch).toEqual({
      code: 'classification_profile_mismatch',
      scope: 'document',
      field: 'correspondent',
      reason: 'empty_value_not_allowed',
    });
    const serialized = JSON.stringify(mismatch);
    expect(serialized).not.toContain('Beispielwerk');
    expect(serialized).not.toContain('Allgemeine Geschäftsbedingungen');
    expect(serialized).not.toContain('P31');
  });

  it('überträgt bekannte Korrespondenten unverändert', () => {
    const values = [
      okValue(
        { ...baseResult, correspondent: 'Beispielwerk' },
        schemaWithCorrespondent({ type: 'string' }, true),
      ),
      okValue(
        { ...baseResult, correspondent: 'Beispielwerk' },
        schemaWithCorrespondent({ type: 'string', enum: ['beispielwerk', ''] }, true),
      ),
    ];
    expect(values[0]?.['correspondent']).toBe('Beispielwerk');
    expect(values[1]?.['correspondent']).toBe('beispielwerk');
  });

  it('behandelt fehlende Dokumenttypen und unbekannte Sprachen vergleichbar', () => {
    const optionalType = okValue(
      { ...baseResult, documentType: '' },
      schemaWithField('document_type', { type: 'string' }, false),
    );
    expect(optionalType).not.toHaveProperty('document_type');

    const requiredType = okValue(
      { ...baseResult, documentType: '' },
      schemaWithField('document_type', { type: 'string' }, true),
    );
    expect(requiredType['document_type']).toBe('');

    expect(
      mismatchFor(
        { ...baseResult, documentType: '' },
        schemaWithField('document_type', { type: 'string', enum: ['Informationsmaterial'] }, true),
      ),
    ).toMatchObject({
      field: 'document_type',
      reason: 'empty_value_not_allowed',
      scope: 'document',
    });

    const unknownLanguage = okValue(
      { ...baseResult, language: 'unknown' },
      schemaWithField('language', { type: 'string' }, true),
    );
    expect(unknownLanguage['language']).toBe('');

    const optionalLanguage = okValue(
      { ...baseResult, language: 'unknown' },
      schemaWithField('language', { type: 'string' }, false),
    );
    expect(optionalLanguage).not.toHaveProperty('language');

    expect(
      mismatchFor(
        { ...baseResult, language: 'unknown' },
        schemaWithField('language', { type: 'string', enum: ['de'] }, true),
      ),
    ).toMatchObject({
      field: 'language',
      reason: 'empty_value_not_allowed',
      scope: 'document',
    });
  });

  it('behält ein leeres Terminarray als schema-konforme Nichtänderung', () => {
    const value = okValue(
      { ...baseResult, events: [] },
      readDocumentSchema({
        ...paperlessAi411CorrespondentSchema,
        properties: {
          ...paperlessAi411CorrespondentSchema.properties,
          correspondent: { type: 'string' },
        },
      })!,
    );
    expect(value['events']).toEqual([]);
    expect(value['document_type']).toBe('Informationsmaterial');
    expect(value['language']).toBe('de');
  });
});

describe('Issue #31 – realistisches Paperless-AI-Schema und Applier-Verhalten', () => {
  const token = 'synthetic-issue31-token-32-chars';
  const config = (): AppConfig =>
    ({
      CLASSIFIER_ENABLED: true,
      CLASSIFIER_TOKEN: token,
      KI_API_KEY: 'synthetic-ki-key',
      KI_BASE_URL: 'https://api.mistral.ai/v1',
      CLASSIFIER_MODEL: 'synthetic-model',
      CLASSIFIER_MAX_CANDIDATES: 12,
      CLASSIFIER_MODE: 'strict',
      CLASSIFIER_ARCHIVE_MEMBERS: '[]',
      CLASSIFIER_ALIASES: '{}',
    }) as AppConfig;

  const agbOcr = [
    'Allgemeine Geschäftsbedingungen',
    'Allgemeine Bedingungen für Verträge.',
    'Ausgestellt am 01.06.2025.',
  ].join('\n');

  const agbFacts = {
    mainConcern: 'Allgemeine Geschäftsbedingungen',
    searchTerms: ['Allgemeine Geschäftsbedingungen'],
    documentType: 'Informationsmaterial',
    preciseDocumentType: null,
    language: 'de',
    direction: 'incoming',
    counterparty: null,
    issuer: null,
    recipient: null,
    affectedPersons: [],
    subjects: [],
    issueDate: '2025-06-01',
    referencePeriod: null,
    subject: 'Allgemeine Geschäftsbedingungen',
    additionalInformation: [],
    objects: [],
    privateContext: false,
    ambiguous: false,
    events: [],
    abstractTerms: ['Allgemeine Geschäftsbedingungen'],
    concreteTerms: [],
    documentTypeSynonyms: [],
    suggestedGroups: ['P31'],
    suggestedPositions: [],
    groupRationale: '',
    secondaryInformation: [],
    dates: {
      explicitIssueDate: '2025-06-01',
      billingPeriod: null,
      contractStart: null,
      contractEnd: null,
      serviceDate: null,
      deadline: null,
      printDate: null,
      importDate: null,
      masterDataDate: null,
      birthDate: null,
      validThrough: null,
      deliveryDate: null,
      other: [],
    },
    jointContext: 'none',
    taxRelevant: null,
    actionRequired: null,
  };

  afterEach(() => vi.unstubAllGlobals());

  const stubModel = (facts: Record<string, unknown> = agbFacts): void => {
    let index = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(() => {
        index += 1;
        const content =
          index === 1
            ? JSON.stringify(facts)
            : JSON.stringify({ candidateId: 'c1', reason: 'Synthetisch' });
        return Promise.resolve(
          new Response(
            JSON.stringify({
              choices: [{ message: { content } }],
              usage: { prompt_tokens: 10, completion_tokens: 5 },
            }),
            { status: 200 },
          ),
        );
      }),
    );
  };

  const requestBody = (
    schema: Record<string, unknown>,
    content = agbOcr,
  ): Record<string, unknown> => ({
    model: 'aktenplan-classifier',
    stream: false,
    messages: [
      { role: 'system', content: 'Analysiere das Dokument.' },
      {
        role: 'user',
        content: `Today's date: 2026-12-18\n\nDocument content:\n"""\n${content}\n"""`,
      },
    ],
    response_format: {
      type: 'json_schema',
      json_schema: { name: 'document_analysis', strict: false, schema },
    },
  });

  interface ApplierDocument {
    title: string;
    correspondent: string | null;
    documentType: string | null;
    tags: string[];
    created: string;
    customFields: Array<{ field: string; value: string }>;
  }

  interface ApplierMetadata {
    readonly correspondents: Set<string>;
    readonly documentTypes: Set<string>;
    readonly tags: Set<string>;
    readonly customFields: Set<string>;
  }

  interface ApplierSuggestion {
    title?: string;
    correspondent?: string;
    tags?: string[];
    document_type?: string;
    document_date?: string;
    language?: string;
    custom_fields?: Array<{ field_name: string; value: string }>;
    events?: unknown[];
  }

  /**
   * Bildet das für Issue #31 relevante Verhalten von planAutomaticUpdate() aus
   * Paperless-AI v4.11.0 nach: Wahrheitswertige Prüfungen vor jedem Schreiben,
   * Erhalt bestehender Korrespondenten ohne Überschreiben sowie optionale
   * Metadatenanlage. Jede Anlage wird in `created` protokolliert.
   */
  function applyPaperlessAiSuggestion(
    document: ApplierDocument,
    metadata: ApplierMetadata,
    suggestion: ApplierSuggestion,
    created: string[],
  ): Record<string, unknown> {
    const patch: Record<string, unknown> = {};
    if (Array.isArray(suggestion.tags)) {
      let changed = false;
      for (const name of suggestion.tags) {
        if (!metadata.tags.has(name)) {
          metadata.tags.add(name);
          created.push(`tag:${name}`);
        }
        if (!document.tags.includes(name)) {
          document.tags.push(name);
          changed = true;
        }
      }
      if (changed) patch['tags'] = [...document.tags];
    }
    if (typeof suggestion.title === 'string' && suggestion.title) {
      const title =
        suggestion.title.length > 128
          ? `${suggestion.title.slice(0, 127).trimEnd()}…`
          : suggestion.title.trim();
      if (title !== document.title) {
        document.title = title;
        patch['title'] = title;
      }
    }
    if (
      typeof suggestion.document_date === 'string' &&
      suggestion.document_date &&
      suggestion.document_date !== document.created
    ) {
      if (suggestion.document_date <= '2026-12-19') {
        document.created = suggestion.document_date;
        patch['created'] = suggestion.document_date;
      }
    }
    if (typeof suggestion.document_type === 'string' && suggestion.document_type) {
      if (!metadata.documentTypes.has(suggestion.document_type)) {
        metadata.documentTypes.add(suggestion.document_type);
        created.push(`document_type:${suggestion.document_type}`);
      }
      if (suggestion.document_type !== document.documentType) {
        document.documentType = suggestion.document_type;
        patch['document_type'] = suggestion.document_type;
      }
    }
    // Entspricht `if (p.functions.correspondent && s.correspondent)` in v4.11.0:
    // "" und null überspringen den Zweig vollständig, löschen nichts und legen
    // keinen Korrespondenten an.
    if (typeof suggestion.correspondent === 'string' && suggestion.correspondent) {
      // overwriteCorrespondent ist standardmäßig aus: ein vorhandener
      // Korrespondent bleibt erhalten und wird nicht aufgelöst oder angelegt.
      if (!document.correspondent) {
        if (!metadata.correspondents.has(suggestion.correspondent)) {
          metadata.correspondents.add(suggestion.correspondent);
          created.push(`correspondent:${suggestion.correspondent}`);
        }
        document.correspondent = suggestion.correspondent;
        patch['correspondent'] = suggestion.correspondent;
      }
    }
    if (Array.isArray(suggestion.custom_fields)) {
      const merged = new Map(document.customFields.map((entry) => [entry.field, entry.value]));
      let changed = false;
      for (const item of suggestion.custom_fields) {
        if (!metadata.customFields.has(item.field_name)) {
          metadata.customFields.add(item.field_name);
          created.push(`custom_field:${item.field_name}`);
        }
        if (merged.get(item.field_name) !== item.value) {
          merged.set(item.field_name, item.value);
          changed = true;
        }
      }
      if (changed) {
        document.customFields = [...merged.entries()].map(([field, value]) => ({ field, value }));
        patch['custom_fields'] = document.customFields;
      }
    }
    return patch;
  }

  it('überträgt AGB ohne Aussteller, erhält den vorhandenen Korrespondenten und legt keine Metadaten an', async () => {
    stubModel();
    const app = Fastify({ logger: false });
    registerClassifierRoutes(app, config(), () => plan);
    const response = await app.inject({
      method: 'POST',
      url: '/v1/chat/completions',
      headers: { authorization: `Bearer ${token}` },
      payload: requestBody(paperlessAi411CorrespondentSchema),
    });
    expect(response.statusCode, response.body).toBe(200);
    const parsed = JSON.parse(response.body) as {
      choices: Array<{ message: { content: string } }>;
    };
    const output = JSON.parse(parsed.choices[0]?.message.content ?? '{}') as ApplierSuggestion;
    expect(output.correspondent).toBe('');
    expect(typeof output.title).toBe('string');
    const az = output.custom_fields?.find((entry) => entry.field_name === 'Aktenzeichen')?.value;
    expect(az).toBeTruthy();
    expect(output.title?.startsWith(`${az}_`) || output.title?.startsWith(`${az} `)).toBe(true);
    expect(output.language).toBe('de');

    const metadata: ApplierMetadata = {
      correspondents: new Set(['Vorhandene Stelle']),
      documentTypes: new Set(plan.snapshot.metadata.documentTypes.map((entry) => entry.name)),
      tags: new Set([
        ...plan.snapshot.metadata.tags.map((entry) => entry.name),
        ...plan.snapshot.metadata.aclAllowed,
        plan.snapshot.metadata.familyPersonTag,
      ]),
      customFields: new Set(['Aktenzeichen']),
    };
    const document: ApplierDocument = {
      title: 'Alter Titel',
      correspondent: 'Vorhandene Stelle',
      documentType: null,
      tags: [],
      created: '2025-01-01',
      customFields: [],
    };
    const created: string[] = [];
    const patch = applyPaperlessAiSuggestion(document, metadata, output, created);

    expect(created).toEqual([]);
    expect(patch).not.toHaveProperty('correspondent');
    expect(document.correspondent).toBe('Vorhandene Stelle');
    expect(document.title).toBe(output.title);
    expect(patch['title']).toBe(output.title);
    expect(document.customFields).toContainEqual({ field: 'Aktenzeichen', value: az });
    expect(JSON.stringify(document)).not.toContain('Beispielwerk');
    await app.close();
  });

  it('meldet ein tatsächlich inkompatibles Profil präzise und ohne vertrauliche Inhalte', async () => {
    const confidential = 'Vertraulicher AGB-Inhalt 4711';
    stubModel({ ...agbFacts, subject: confidential });
    const schema = {
      ...paperlessAi411CorrespondentSchema,
      properties: {
        ...paperlessAi411CorrespondentSchema.properties,
        correspondent: { type: 'string', enum: ['Vorhandene Stelle'] },
      },
    };
    const entries: Array<Record<string, unknown>> = [];
    const app = Fastify({
      logger: {
        level: 'info',
        stream: {
          write: (line: string) => {
            try {
              const parsed: unknown = JSON.parse(line);
              if (typeof parsed === 'object' && parsed !== null)
                entries.push(parsed as Record<string, unknown>);
            } catch {
              // Nicht-JSON-Zeilen werden nicht ausgewertet.
            }
          },
        },
      },
    });
    registerClassifierRoutes(app, config(), () => plan);
    const response = await app.inject({
      method: 'POST',
      url: '/v1/chat/completions',
      headers: { ...{ authorization: `Bearer ${token}` }, 'x-request-id': 'synthetic-issue31' },
      payload: requestBody(schema, `${agbOcr}\n${confidential}`),
    });
    expect(response.statusCode).toBe(422);
    const error = (
      JSON.parse(response.body) as {
        error: { code: string; type: string; param: string; reason: string; message: string };
      }
    ).error;
    expect(error.code).toBe('classification_profile_mismatch');
    expect(error.type).toBe('classification_error');
    expect(error.param).toBe('correspondent');
    expect(error.reason).toBe('empty_value_not_allowed');
    expect(error.message).toContain('correspondent');
    expect(error.message).toContain('Leerwert');
    for (const secret of [confidential, 'Vorhandene Stelle', 'Allgemeine Geschäftsbedingungen']) {
      expect(response.body).not.toContain(secret);
    }
    const serializedLogs = JSON.stringify(entries);
    expect(serializedLogs).toContain('synthetic-issue31');
    expect(serializedLogs).toContain('classification_profile_mismatch');
    expect(serializedLogs).toContain('empty_value_not_allowed');
    for (const secret of [confidential, 'Vorhandene Stelle', 'Allgemeine Geschäftsbedingungen'])
      expect(serializedLogs).not.toContain(secret);
    await app.close();
  });
});
