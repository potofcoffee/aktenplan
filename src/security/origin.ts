import { createHmac, timingSafeEqual } from 'node:crypto';

export interface OriginHeaders {
  readonly origin?: string | undefined;
  readonly referer?: string | undefined;
  readonly 'sec-fetch-site'?: string | undefined;
}

/** Normalisiert eine URL auf Scheme, Host und Port; ungültige Werte ergeben null. */
function normalizedOrigin(value: string): string | null {
  try {
    return new URL(value).origin;
  } catch {
    return null;
  }
}

/**
 * Prüft die Herkunft über Scheme, Host und Port. APP_URL darf dabei einen
 * abschließenden Schrägstrich, einen Pfad oder einen Default-Port enthalten;
 * der Browser-Origin enthält ausschließlich Scheme, Host und Port.
 * Browserformular-POSTs ohne Origin benötigen einen gleichursprünglichen Referer.
 */
export function isSameOrigin(headers: OriginHeaders, expectedOrigin: string): boolean {
  const expected = normalizedOrigin(expectedOrigin);
  if (expected === null) return false;
  if (headers.origin !== undefined) return normalizedOrigin(headers.origin) === expected;
  if (headers.referer === undefined) return headers['sec-fetch-site'] === 'same-origin';
  return normalizedOrigin(headers.referer) === expected;
}

export function createInteractionCsrfToken(uid: string, userId: string, secret: string): string {
  return createHmac('sha256', secret).update(`${uid}:${userId}`).digest('base64url');
}

export function verifyInteractionCsrfToken(
  token: string,
  uid: string,
  userId: string,
  secret: string,
): boolean {
  const actual = Buffer.from(token);
  const expected = Buffer.from(createInteractionCsrfToken(uid, userId, secret));
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}
