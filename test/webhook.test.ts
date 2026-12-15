import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { validatePushPayload, verifyGithubSignature } from '../src/security/webhook.js';

const secret = 'synthetisches-webhook-geheimnis';
const body = Buffer.from('{"zen":"synthetisch"}');
const signature = `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`;

describe('GitHub-Webhook', () => {
  it('akzeptiert eine gültige HMAC-Signatur über unveränderte Bytes', () => {
    expect(verifyGithubSignature(body, signature, secret)).toBe(true);
  });

  it('weist fehlende, manipulierte und falsch formatierte Signaturen ab', () => {
    expect(verifyGithubSignature(body, undefined, secret)).toBe(false);
    expect(verifyGithubSignature(Buffer.from(`${body.toString()} `), signature, secret)).toBe(
      false,
    );
    expect(verifyGithubSignature(body, 'sha1=deadbeef', secret)).toBe(false);
  });

  it('akzeptiert ausschließlich die konfigurierte Repository-Identität und den Zielbranch', () => {
    const push = {
      repository: { full_name: 'potofcoffee/synthetic-data' },
      ref: 'refs/heads/main',
    };
    expect(validatePushPayload(push, 'potofcoffee/synthetic-data', 'main')).toBe(true);
    expect(validatePushPayload(push, 'attacker/synthetic-data', 'main')).toBe(false);
    expect(
      validatePushPayload(
        { ...push, ref: 'refs/heads/other' },
        'potofcoffee/synthetic-data',
        'main',
      ),
    ).toBe(false);
    expect(
      validatePushPayload({ ...push, deleted: true }, 'potofcoffee/synthetic-data', 'main'),
    ).toBe(false);
  });
});
