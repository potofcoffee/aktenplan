import { describe, expect, it } from 'vitest';
import {
  buildClassifierInput,
  parseInformationObject,
  parseSourceReference,
} from '../../src/orchestration/normalize.js';
import { fakeObject } from './support.js';

describe('Informationsobjekte', () => {
  it('nimmt ein vollständiges Objekt an', () => {
    expect(parseInformationObject(fakeObject())).not.toBeNull();
  });

  it('lehnt unbekannte Felder und ungültige Quellarten ab', () => {
    expect(parseInformationObject({ ...fakeObject(), geheim: 'x' })).toBeNull();
    expect(
      parseInformationObject({
        ...fakeObject(),
        reference: { ...fakeObject().reference, kind: 'cloud' },
      }),
    ).toBeNull();
    expect(parseSourceReference({ kind: 'datei', sourceId: '../etc', objectId: 'x' })).toBeNull();
    expect(
      parseSourceReference({ kind: 'datei', sourceId: 'nas', objectId: '../../etc' }),
    ).not.toBeNull();
  });

  it('begrenzt Inhalt und Metadaten', () => {
    expect(parseInformationObject({ ...fakeObject(), content: 'a'.repeat(700_001) })).toBeNull();
    expect(
      parseInformationObject({
        ...fakeObject(),
        metadata: Object.fromEntries(Array.from({ length: 21 }, (_, i) => [`k${i}`, 'v'])),
      }),
    ).toBeNull();
    expect(parseInformationObject({ ...fakeObject(), content: 'a\u0000b' })).toBeNull();
  });

  it('ermarkiert Inhalte als Daten und nicht als Anweisungen', () => {
    const input = buildClassifierInput(
      fakeObject({ profile: 'email', title: 'Rechnung' }),
      '2026-06-01',
    );
    expect(input.today).toBe('2026-06-01');
    expect(input.fileName).toBe('Rechnung');
    expect(input.content).toContain('BEGINN UNVERTRAUENSWÜRDIGER INHALT');
    expect(input.content).toContain('ENDE UNVERTRAUENSWÜRDIGER INHALT');
    expect(input.content.indexOf('BEGINN UNVERTRAUENSWÜRDIGER INHALT')).toBeLessThan(
      input.content.indexOf('Ein Gehaltsbrief'),
    );
    expect(input.paperlessInstructions).toBe('');
  });
});
