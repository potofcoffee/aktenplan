import { describe, expect, it } from 'vitest';
import { decryptSecret, encryptSecret, safeEqual } from '../../src/orchestration/crypto.js';

const secret = 's'.repeat(48);

describe('Verschlüsselte Zugangsdaten', () => {
  it('verschlüsselt und entschlüsselt mit AES-256-GCM', () => {
    const encrypted = encryptSecret(secret, 'refresh-token-geheim');
    expect(encrypted).not.toContain('refresh-token');
    expect(decryptSecret(secret, encrypted)).toBe('refresh-token-geheim');
  });

  it('erkennt Manipulation und falsche Geheimnisse', () => {
    const encrypted = encryptSecret(secret, 'geheim');
    expect(decryptSecret('a'.repeat(48), encrypted)).toBeNull();
    const parts = encrypted.split('.');
    parts[3] = `${parts[3]}AA`;
    expect(decryptSecret(secret, parts.join('.'))).toBeNull();
    expect(decryptSecret(secret, 'v2.abc.def.ghi')).toBeNull();
  });

  it('vergleicht Werte in konstanter Zeit', () => {
    expect(safeEqual('abc', 'abc')).toBe(true);
    expect(safeEqual('abc', 'abd')).toBe(false);
    expect(safeEqual('abc', 'abcd')).toBe(false);
  });
});
