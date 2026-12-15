import { createHmac, timingSafeEqual } from 'node:crypto';

export interface OriginHeaders {
  readonly origin?: string | undefined;
  readonly referer?: string | undefined;
  readonly 'sec-fetch-site'?: string | undefined;
}

/** Prüft Origin direkt; Browserformular-POSTs ohne Origin benötigen einen gleichursprünglichen Referer. */
export function isSameOrigin(headers: OriginHeaders, expectedOrigin: string): boolean {
  if (headers.origin !== undefined) return headers.origin === expectedOrigin;
  if (headers.referer === undefined) return headers['sec-fetch-site'] === 'same-origin';
  try {
    return new URL(headers.referer).origin === new URL(expectedOrigin).origin;
  } catch {
    return false;
  }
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
