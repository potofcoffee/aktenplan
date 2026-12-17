import { describe, expect, it } from 'vitest';
import {
  createInteractionCsrfToken,
  isSameOrigin,
  verifyInteractionCsrfToken,
} from '../../src/security/origin.js';

describe('Same-Origin-Schutz', () => {
  const expectedOrigin = 'https://aktenplan.test:8443';

  it('akzeptiert eine passende Origin', () => {
    expect(isSameOrigin({ origin: expectedOrigin }, expectedOrigin)).toBe(true);
  });

  it('prüft bei Browserformularen ohne Origin den Referer', () => {
    expect(
      isSameOrigin({ referer: `${expectedOrigin}/passkey-interaction/abc` }, expectedOrigin),
    ).toBe(true);
  });

  it('akzeptiert Fetch-Metadaten für gleichursprüngliche Browserformulare ohne Referer', () => {
    expect(isSameOrigin({ 'sec-fetch-site': 'same-origin' }, expectedOrigin)).toBe(true);
  });

  it('lehnt fremde Origins und Referer ab', () => {
    expect(isSameOrigin({ origin: 'https://fremd.example' }, expectedOrigin)).toBe(false);
    expect(isSameOrigin({ referer: 'https://fremd.example/form' }, expectedOrigin)).toBe(false);
  });

  it('lehnt fehlende oder ungültige Herkunftsheader ab', () => {
    expect(isSameOrigin({}, expectedOrigin)).toBe(false);
    expect(isSameOrigin({ 'sec-fetch-site': 'cross-site' }, expectedOrigin)).toBe(false);
    expect(isSameOrigin({ referer: 'ungültig' }, expectedOrigin)).toBe(false);
  });

  it('normalisiert APP_URL mit Schrägstrich, Pfad oder Default-Port', () => {
    expect(isSameOrigin({ origin: expectedOrigin }, `${expectedOrigin}/`)).toBe(true);
    expect(isSameOrigin({ origin: expectedOrigin }, `${expectedOrigin}/app`)).toBe(true);
    expect(isSameOrigin({ origin: 'https://aktenplan.test' }, 'https://aktenplan.test:443')).toBe(
      true,
    );
    expect(isSameOrigin({ origin: expectedOrigin }, 'https://AKTENPLAN.TEST:8443')).toBe(true);
  });

  it('normalisiert den Origin-Header und lehnt mehrere oder null-Origins ab', () => {
    expect(isSameOrigin({ origin: 'https://AKTENPLAN.TEST:8443' }, expectedOrigin)).toBe(true);
    expect(isSameOrigin({ origin: 'null' }, expectedOrigin)).toBe(false);
    expect(
      isSameOrigin({ origin: `${expectedOrigin}, https://fremd.example` }, expectedOrigin),
    ).toBe(false);
  });

  it('lehnt eine ungültig konfigurierte erwartete Origin ab', () => {
    expect(isSameOrigin({ origin: expectedOrigin }, 'ungültig')).toBe(false);
    expect(isSameOrigin({ 'sec-fetch-site': 'same-origin' }, 'ungültig')).toBe(false);
  });
});

describe('OAuth-Interaktionsschutz', () => {
  it('bindet das Formular-Token an Interaktion und angemeldetes Konto', () => {
    const token = createInteractionCsrfToken('uid-1', 'user-1', 'synthetisches-geheimnis');
    expect(verifyInteractionCsrfToken(token, 'uid-1', 'user-1', 'synthetisches-geheimnis')).toBe(
      true,
    );
    expect(verifyInteractionCsrfToken(token, 'uid-2', 'user-1', 'synthetisches-geheimnis')).toBe(
      false,
    );
    expect(verifyInteractionCsrfToken(token, 'uid-1', 'user-2', 'synthetisches-geheimnis')).toBe(
      false,
    );
  });
});
