// Von buildJsonSchema() in Paperless-AI v4.11.0 erzeugte Struktur, wenn
// Titel, Korrespondent, Tags, Dokumenttyp, Dokumentdatum, Sprache, das
// Textfeld Aktenzeichen und Termine aktiviert sind. Die Korrespondenten sind
// nicht eingeschränkt und bleiben ein offenes Vokabular: Das Schema fordert
// eine Zeichenkette als Pflichtfeld, ohne Enum und ohne Leerwertbeschränkung.
// Der Applier (planAutomaticUpdate) wendet `s.correspondent` nur bei einem
// nicht-leeren, wahrheitswertigen Wert an; "" und null sind dort Nichtänderung.
// Quelle: https://github.com/clusterzx/paperless-ai/blob/v4.11.0/src/server/processing/prompt.ts
// und .../src/server/processing/applier.ts
export const paperlessAi411CorrespondentSchema = {
  type: 'object',
  properties: {
    title: {
      type: 'string',
      description: 'Short, meaningful document title in the document language',
    },
    correspondent: {
      type: 'string',
      description: 'Sender/institution in the shortest form, empty if unknown',
    },
    tags: {
      type: 'array',
      items: { type: 'string' },
      description: 'Thematic tags',
    },
    document_type: {
      type: 'string',
      description: 'Type of the document, e.g. Invoice, Contract, Letter',
    },
    document_date: {
      type: 'string',
      description: 'Date of the document as YYYY-MM-DD, empty if none',
    },
    language: {
      type: 'string',
      description: 'Language code of the document, e.g. "de" or "en"',
    },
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
    events: {
      type: 'array',
      description: 'Dates the recipient has to act on or attend; empty list if there are none',
      items: {
        type: 'object',
        properties: {
          title: { type: 'string', description: 'What happens, short and specific' },
          date: { type: 'string', description: 'YYYY-MM-DD' },
          time: { type: 'string', description: 'HH:MM, empty for a whole day' },
          kind: { type: 'string', enum: ['appointment', 'due', 'deadline', 'expiry', 'other'] },
        },
        required: ['title', 'date', 'time', 'kind'],
        additionalProperties: false,
      },
    },
  },
  required: [
    'title',
    'correspondent',
    'tags',
    'document_type',
    'document_date',
    'language',
    'events',
  ],
  additionalProperties: false,
} as const;
