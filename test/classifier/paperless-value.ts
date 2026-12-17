import { buildPaperlessValue, type PaperlessSchema } from '../../src/classifier/paperless.js';
import type { ClassificationResult } from '../../src/classifier/types.js';

/** Kompatibilitätshilfe für ältere Vertragstests: nur der Wert ohne Fehlerdetails. */
export function paperlessValue(
  result: ClassificationResult,
  schema: PaperlessSchema,
): Record<string, unknown> | null {
  const outcome = buildPaperlessValue(result, schema);
  return outcome.ok ? outcome.value : null;
}
