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
