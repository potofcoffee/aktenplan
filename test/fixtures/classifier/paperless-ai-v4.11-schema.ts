// Von buildJsonSchema() in Paperless-AI v4.11.0 erzeugte Struktur,
// wenn Titel, Dokumentdatum und das Textfeld Aktenzeichen aktiviert sind.
// custom_fields ist absichtlich nicht im root.required enthalten.
// Quelle: https://github.com/clusterzx/paperless-ai/blob/v4.11.0/src/server/processing/prompt.ts
export const paperlessAi411Schema = {
  type: 'object',
  properties: {
    title: {
      type: 'string',
      description: 'Short, meaningful document title in the document language',
    },
    document_date: {
      type: 'string',
      description: 'Date of the document as YYYY-MM-DD, empty if none',
    },
    language: { type: 'string', description: 'Language code of the document, e.g. "de" or "en"' },
    custom_fields: {
      type: 'array',
      description: 'Values for the custom fields; omit fields without information in the document',
      items: {
        type: 'object',
        properties: {
          field_name: { type: 'string', enum: ['Aktenzeichen'] },
          value: { type: 'string' },
        },
        required: ['field_name', 'value'],
        additionalProperties: false,
      },
    },
  },
  required: ['title', 'document_date', 'language'],
  additionalProperties: false,
} as const;
