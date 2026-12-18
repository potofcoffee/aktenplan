import { z } from 'zod';
import { LearningFehler, type LearningActor, type LearningService } from '../learning/service.js';

const id = z.string().regex(/^[a-f0-9]{32}$/u);
const ids = z.array(id).min(1).max(50);
const begruendung = z.string().max(2000).default('');
const erwarteteVersion = z.string().min(8).max(64).optional();
const erwarteteVersionen = z.record(z.string(), z.string()).optional();

/** Eingabeschemas der Lernzentrum-Werkzeuge; zugleich Grundlage der MCP-Deklaration. */
export const lernSchemas = {
  lernvorschlaege_auflisten: z.object({
    status: z
      .enum([
        'alle',
        'offen',
        'konflikt',
        'automatisch',
        'angenommen',
        'abgelehnt',
        'ignoriert',
        'zurueckgenommen',
      ])
      .optional(),
    art: z.enum(['alle', 'stichwort', 'hinweis', 'neue_position']).optional(),
    ziel: z.string().max(40).optional(),
    konflikt: z.boolean().optional(),
    offset: z.number().int().min(0).max(100_000).optional(),
    limit: z.number().int().min(1).max(50).optional(),
  }),
  lernvorschlag_details: z.object({ id }),
  lernvorschlag_bearbeiten: z.object({
    id,
    begriff: z.string().min(1).max(80).optional(),
    ziel: z.string().min(1).max(40).optional(),
    begruendung,
    erwarteteVersion,
  }),
  lernvorschlaege_entscheiden: z.object({
    ids,
    aktion: z.enum(['ablehnen', 'ignorieren', 'wiedereroeffnen']),
    begruendung,
    erwarteteVersionen,
  }),
  lernkonflikt_aufloesen: z.object({
    id,
    ziel: z.string().min(1).max(40),
    begruendung,
    erwarteteVersion: z.string().min(8).max(64),
  }),
  lernvorschlaege_vorschau: z.object({ ids }),
  lernvorschlaege_uebernehmen: z.object({ ids, erwarteteVersionen, begruendung }),
} as const;

type Antwort = { content: Array<{ type: 'text'; text: string }> };

function textAntwort(ergebnis: unknown): Antwort {
  return { content: [{ type: 'text', text: JSON.stringify(ergebnis) }] };
}

function fehlerAntwort(fehler: unknown): Antwort {
  if (fehler instanceof LearningFehler)
    return textAntwort({
      ok: false,
      fehler: {
        ...fehler.details,
        code: fehler.code,
        nachricht: fehler.message,
      },
    });
  // Keine Stacktraces, Belegtexte oder Geheimnisse an den Client ausgeben.
  return textAntwort({
    ok: false,
    fehler: { code: 'INTERNER_FEHLER', nachricht: 'Die Anfrage konnte nicht verarbeitet werden.' },
  });
}

function sicher<T>(ausfuehren: () => T | Promise<T>): Promise<Antwort> {
  return Promise.resolve()
    .then(ausfuehren)
    .then((wert) => textAntwort(wert))
    .catch((fehler: unknown) => fehlerAntwort(fehler));
}

/**
 * Fachwerkzeuge des Lernzentrums. Die Identität stammt aus dem OAuth-Token,
 * niemals aus Werkzeugparametern.
 */
// eslint-disable-next-line @typescript-eslint/explicit-function-return-type
export function createLearningTools(service: LearningService, actor: LearningActor) {
  return Object.freeze({
    lernvorschlaege_auflisten(input: z.infer<(typeof lernSchemas)['lernvorschlaege_auflisten']>) {
      return sicher(() => service.auflisten(input));
    },
    lernvorschlag_details(input: z.infer<(typeof lernSchemas)['lernvorschlag_details']>) {
      return sicher(() => service.details(input.id));
    },
    lernvorschlag_bearbeiten(input: z.infer<(typeof lernSchemas)['lernvorschlag_bearbeiten']>) {
      return sicher(() => service.bearbeiten(input, actor));
    },
    lernvorschlaege_entscheiden(
      input: z.infer<(typeof lernSchemas)['lernvorschlaege_entscheiden']>,
    ) {
      return sicher(() => service.entscheiden(input, actor));
    },
    lernkonflikt_aufloesen(input: z.infer<(typeof lernSchemas)['lernkonflikt_aufloesen']>) {
      return sicher(() => service.konfliktAufloesen(input, actor));
    },
    lernvorschlaege_vorschau(input: z.infer<(typeof lernSchemas)['lernvorschlaege_vorschau']>) {
      return sicher(() => service.vorschau(input.ids, actor));
    },
    lernvorschlaege_uebernehmen(
      input: z.infer<(typeof lernSchemas)['lernvorschlaege_uebernehmen']>,
    ) {
      return sicher(() => service.uebernehmen(input, actor));
    },
  });
}
