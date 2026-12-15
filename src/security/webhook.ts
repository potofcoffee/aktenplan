import { createHmac, timingSafeEqual } from 'node:crypto';

export interface GithubPushPayload {
  readonly repository?: { readonly full_name?: string };
  readonly ref?: string;
  readonly deleted?: boolean;
}

export function verifyGithubSignature(
  rawBody: Buffer,
  signature: string | undefined,
  secret: string,
): boolean {
  if (!signature || !/^sha256=[a-f0-9]{64}$/i.test(signature) || !secret) return false;
  const expected = `sha256=${createHmac('sha256', secret).update(rawBody).digest('hex')}`;
  const actualBytes = Buffer.from(signature);
  const expectedBytes = Buffer.from(expected);
  return actualBytes.length === expectedBytes.length && timingSafeEqual(actualBytes, expectedBytes);
}

export function validatePushPayload(payload: unknown, repository: string, branch: string): boolean {
  if (typeof payload !== 'object' || payload === null) return false;
  const push = payload as GithubPushPayload;
  return (
    push.repository?.full_name?.toLowerCase() === repository.toLowerCase() &&
    push.ref === `refs/heads/${branch}` &&
    push.deleted !== true
  );
}
