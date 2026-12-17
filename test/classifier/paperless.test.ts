import { describe, expect, it } from 'vitest';
import {
  buildPaperlessValue,
  hasClassificationProfile,
  readDocumentSchema,
} from '../../src/classifier/paperless.js';
import type { ClassificationResult } from '../../src/classifier/types.js';
import { paperlessAi411Schema } from '../fixtures/classifier/paperless-ai-v4.11-schema.js';

const schema = {
  type: 'object',
  additionalProperties: false,
  required: ['title', 'document_date', 'custom_fields'],
  properties: {
    title: { type: 'string' },
    document_date: { type: 'string' },
    correspondent: { type: 'string', enum: ['Beispielwerk', ''] },
    document_type: { type: 'string', enum: ['Gehaltsmitteilung', ''] },
    language: { type: 'string', enum: ['de', 'en'] },
    tags: { type: 'array', items: { type: 'string', enum: ['Freigegeben'] } },
    custom_fields: {
      type: 'array',
      items: {
        type: 'object',
        required: ['field_name', 'value'],
        properties: {
          field_name: { type: 'string', enum: ['Aktenzeichen', 'Weitere Angabe'] },
          value: { type: 'string' },
        },
      },
    },
    events: {
      type: 'array',
      items: {
        type: 'object',
        required: ['title', 'date', 'time', 'kind'],
        properties: {
          title: { type: 'string' },
          date: { type: 'string' },
          time: { type: 'string' },
          kind: { type: 'string', enum: ['Termin'] },
        },
      },
    },
  },
};

const result = {
  kind: 'classified',
  code: 'P64.4',
  title: 'P64.4_20260601 Muster, Erika Gehaltsmitteilung Juni 2026',
  documentDate: '2026-06-01',
  dateUncertain: false,
  dateReviewReason: null,
  correspondent: 'Beispielwerk',
  documentType: 'Gehaltsmitteilung',
  language: 'de',
  tags: [],
  customFields: [{ field_name: 'Aktenzeichen', value: 'P64.4' }],
  events: [],
  facts: {} as ClassificationResult extends { kind: 'classified'; facts: infer F } ? F : never,
  snapshotCommit: 'synthetic',
  candidates: [],
} satisfies ClassificationResult;

describe('Vertrag für Paperless-AI', () => {
  it('gibt nur erlaubte, aus dem Klassifikator stammende Tags an Paperless zurück', () => {
    const tagSchema = {
      ...schema,
      properties: {
        ...schema.properties,
        tags: {
          type: 'array',
          minItems: 1,
          items: { type: 'string', enum: ['Person-Emma', 'ACL-Emma', 'ACL-Freigabe'] },
        },
      },
    };
    const parsed = readDocumentSchema(tagSchema);
    expect(parsed).not.toBeNull();
    const value = buildPaperlessValue(
      { ...result, tags: ['Person-Emma', 'ACL-Emma', 'ACL-Freigabe'] },
      parsed!,
    );
    expect(value?.['tags']).toEqual(['Person-Emma', 'ACL-Emma']);
  });

  it('akzeptiert und serialisiert das Profil aus Paperless-AI 4.11.0 mit optionalem custom_fields', () => {
    const parsed = readDocumentSchema(paperlessAi411Schema);
    expect(parsed).not.toBeNull();
    expect(parsed?.required).toEqual(['title', 'document_date', 'language']);
    expect(hasClassificationProfile(parsed!)).toBe(true);

    const value = buildPaperlessValue(result, parsed!);
    expect(value).toEqual({
      title: 'P64.4_20260601 Muster, Erika Gehaltsmitteilung Juni 2026',
      document_date: '2026-06-01',
      language: 'de',
      custom_fields: [{ field_name: 'Aktenzeichen', value: 'P64.4' }],
    });
    expect(
      hasClassificationProfile({
        ...parsed!,
        properties: {
          ...parsed!.properties,
          custom_fields: {
            ...paperlessAi411Schema.properties.custom_fields,
            items: {
              ...paperlessAi411Schema.properties.custom_fields.items,
              properties: {
                ...paperlessAi411Schema.properties.custom_fields.items.properties,
                field_name: { type: 'string', enum: ['Andere Angabe'] },
              },
            },
          },
        },
      }),
    ).toBe(false);
  });

  it('akzeptiert ein begrenztes internes Schema und verlangt das Klassifikationsprofil', () => {
    const parsed = readDocumentSchema(schema);
    expect(parsed).not.toBeNull();
    expect(hasClassificationProfile(parsed!)).toBe(true);
    expect(hasClassificationProfile({ ...parsed!, required: ['title', 'document_date'] })).toBe(
      true,
    );
    expect(hasClassificationProfile({ ...parsed!, required: ['title'] })).toBe(false);
  });

  it('lehnt externe Referenzen und komplexe Schemaoperatoren ab', () => {
    expect(readDocumentSchema({ ...schema, $ref: 'https://example.invalid/schema' })).toBeNull();
    expect(
      readDocumentSchema({
        ...schema,
        properties: { ...schema.properties, title: { anyOf: [{ type: 'string' }] } },
      }),
    ).toBeNull();
  });

  it('liefert nur konfigurierte Felder, erlaubte Enum-Werte und das Textfeld Aktenzeichen', () => {
    const parsed = readDocumentSchema(schema)!;
    const value = buildPaperlessValue(result, parsed);
    expect(value).toEqual({
      title: result.title,
      document_date: '2026-06-01',
      correspondent: 'Beispielwerk',
      document_type: 'Gehaltsmitteilung',
      language: 'de',
      tags: [],
      custom_fields: [{ field_name: 'Aktenzeichen', value: 'P64.4' }],
      events: [],
    });
    expect(
      buildPaperlessValue(
        result,
        readDocumentSchema({
          ...schema,
          properties: { ...schema.properties, custom_fields: { type: 'array' } },
        })!,
      ),
    ).toBeNull();
  });

  it('gibt erkannte Termine nur gemäß aktiviertem Ereignisschema aus', () => {
    const parsed = readDocumentSchema(schema)!;
    const withEvent = {
      ...result,
      events: [{ title: 'Besprechung', date: '2026-08-03', time: '10:30', kind: 'Termin' }],
    };
    const value = buildPaperlessValue(withEvent, parsed);
    expect(value?.['events']).toEqual([
      { title: 'Besprechung', date: '2026-08-03', time: '10:30', kind: 'Termin' },
    ]);
    const wrongKind = buildPaperlessValue(
      { ...withEvent, events: [{ ...withEvent.events[0]!, kind: 'Unbekannt' }] },
      parsed,
    );
    expect(wrongKind).toBeNull();
  });
});

describe('Tag-Adapter V3.1.1 (Issue #7)', () => {
  const fachlich = 'dienstlich';
  const person = 'Person-Emma';
  const acl = 'ACL-Emma';
  const proposed = [fachlich, person, acl];

  function tagsOf(rule: Record<string, unknown>, suggestions: readonly string[]): string[] | null {
    const parsed = readDocumentSchema({
      ...schema,
      properties: { ...schema.properties, tags: rule },
    });
    expect(parsed).not.toBeNull();
    const value = buildPaperlessValue({ ...result, tags: suggestions }, parsed!);
    return value === null ? null : (value['tags'] as string[]);
  }

  function withEnum(extra: Record<string, unknown> = {}): Record<string, unknown> {
    return {
      type: 'array',
      items: { type: 'string', enum: [fachlich, person, acl, 'ACL-Freigabe'] },
      ...extra,
    };
  }

  it('übernimmt Vorschläge bei minItems 0 und ohne minItems unverändert', () => {
    expect(tagsOf(withEnum({ minItems: 0 }), proposed)).toEqual(proposed);
    expect(tagsOf(withEnum(), proposed)).toEqual(proposed);
    expect(tagsOf({ type: 'array', items: { type: 'string' } }, proposed)).toEqual(proposed);
  });

  it('unterstützt das echte 4.11.0-String-Array ohne Enum', () => {
    const rule = { type: 'array', description: 'Thematic tags', items: { type: 'string' } };
    expect(
      readDocumentSchema({ ...schema, properties: { ...schema.properties, tags: rule } }),
    ).not.toBeNull();
    expect(tagsOf(rule, proposed)).toEqual(proposed);
    expect(tagsOf(rule, [])).toEqual([]);
  });

  it('gleicht Groß-/Kleinschreibung ab und behält die Schreibweise des Schemas', () => {
    const rule = {
      type: 'array',
      items: { type: 'string', enum: ['DIENSTLICH', 'person-emma', 'Acl-Emma'] },
    };
    expect(tagsOf(rule, proposed)).toEqual(['DIENSTLICH', 'person-emma', 'Acl-Emma']);
  });

  it('erfindet bei leeren Vorschlägen keine Tags für eine Mindestzahl', () => {
    expect(tagsOf(withEnum({ minItems: 0 }), [])).toEqual([]);
    expect(tagsOf(withEnum(), [])).toEqual([]);
    expect(tagsOf(withEnum({ minItems: 1 }), [])).toBeNull();
    expect(tagsOf({ type: 'array', minItems: 2, items: { type: 'string' } }, [])).toBeNull();
  });

  it('prüft maxItems, ohne Personen- oder ACL-Vorschläge stillschweigend zu kürzen', () => {
    expect(tagsOf(withEnum({ maxItems: 3 }), proposed)).toEqual(proposed);
    expect(tagsOf(withEnum({ maxItems: 2 }), proposed)).toBeNull();
    expect(tagsOf(withEnum({ maxItems: 2 }), proposed.slice(0, 2))).toEqual(proposed.slice(0, 2));
    expect(tagsOf({ type: 'array', maxItems: 1, items: { type: 'string' } }, proposed)).toBeNull();
    expect(tagsOf(withEnum({ minItems: 2, maxItems: 1 }), proposed)).toBeNull();
  });

  it('behandelt fehlende erlaubte Personen- oder ACL-Werte als inkompatibles Schema', () => {
    expect(
      tagsOf({ type: 'array', items: { type: 'string', enum: [fachlich] } }, proposed),
    ).toBeNull();
    expect(
      tagsOf({ type: 'array', items: { type: 'string', enum: [fachlich, person] } }, proposed),
    ).toBeNull();
    expect(
      tagsOf({ type: 'array', items: { type: 'string', enum: [fachlich, acl] } }, proposed),
    ).toBeNull();
  });

  it('schließt ACL-Freigabe in allen Schreibvarianten aus', () => {
    for (const variant of [
      'ACL-Freigabe',
      'acl-freigabe',
      'ACL FREIGABE',
      'Acl_Freigabe',
      'ÁCL-Frëigabe',
    ]) {
      expect(tagsOf(withEnum(), [fachlich, variant])).toEqual([fachlich]);
      expect(
        tagsOf({ type: 'array', items: { type: 'string', enum: [fachlich, variant] } }, [
          fachlich,
          variant,
        ]),
      ).toEqual([fachlich]);
      expect(tagsOf({ type: 'array', items: { type: 'string' } }, [variant])).toEqual([]);
    }
  });

  it('lehnt nicht textliche oder ungültige Tag-Schemas weiterhin ab', () => {
    expect(tagsOf({ type: 'array', items: { type: 'number' } }, proposed)).toBeNull();
    expect(tagsOf({ type: 'string', items: { type: 'string' } }, proposed)).toBeNull();
    expect(tagsOf({ type: 'array', minItems: -1, items: { type: 'string' } }, proposed)).toBeNull();
    expect(
      tagsOf({ type: 'array', minItems: 1.5, items: { type: 'string' } }, proposed),
    ).toBeNull();
  });
});
