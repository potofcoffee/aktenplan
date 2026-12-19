import { describe, expect, it } from 'vitest';
import {
  abschlussBereit,
  bestEffortCode,
  classificationFromPaperless,
  classificationFromResult,
  decideAcl,
  mergeMetadata,
  wiederholung,
} from '../../src/autoarchive/policy.js';
import type { PolicyKontext } from '../../src/autoarchive/types.js';
import {
  classifiedResult,
  fakeDocument,
  klassifikation,
  testConfig,
  testPlan,
  traceMitKandidaten,
} from './support.js';

function kontext(overrides: Partial<PolicyKontext> = {}): PolicyKontext {
  return {
    snapshot: testPlan().snapshot,
    config: testConfig(),
    zweck: 'eingang',
    trockenlauf: false,
    ...overrides,
  };
}

describe('Best-Effort-Klassifikation', () => {
  it('wählt nur vorhandene Aktenzeichen aus und bevorzugt bei Gleichstand die übergeordnete Position', () => {
    expect(bestEffortCode(traceMitKandidaten(), kontext())).toBe('P21');
  });

  it('verwirft erfundene Codes und liefert ohne belastbaren Kandidaten keinen Code', () => {
    const trace = {
      selection: { offered: [{ code: 'P999', evidence: 99, offered: true }] },
    } as unknown as Parameters<typeof bestEffortCode>[0];
    expect(bestEffortCode(trace, kontext())).toBeNull();
    expect(bestEffortCode(null, kontext())).toBeNull();
  });

  it('übernimmt eine gültige Klassifikation und akzeptiert ACL-Freigabe niemals', () => {
    const result = classifiedResult();
    const normal = classificationFromResult(result, null, kontext());
    expect(normal.code).toBe('P21.1');
    expect(normal.aclTag).toBe('ACL-Person-1');
    const manipuliert = classificationFromResult(
      classifiedResult({ aclTag: 'ACL-Freigabe', code: 'P999' }),
      null,
      kontext(),
    );
    expect(manipuliert.aclTag).toBe('ACL-Prüfen');
    expect(manipuliert.code).toBeNull();
    expect(manipuliert.fachlichUnsicher).toBe(true);
  });

  it('liest das Aktenzeichen aus Paperless-AI ohne Korrespondenten zu erfinden', () => {
    const document = fakeDocument({
      tags: ['Inbox', 'ACL-Person-1'],
      customFields: { Aktenzeichen: 'P21.1' },
    });
    const result = classificationFromPaperless(document, kontext());
    expect(result.code).toBe('P21.1');
    expect(result.aclTag).toBe('ACL-Person-1');
    expect(result.correspondent).toBeNull();
    const ungueltig = classificationFromPaperless(
      fakeDocument({ customFields: { Aktenzeichen: 'P999' } }),
      kontext(),
    );
    expect(ungueltig.code).toBeNull();
  });
});

describe('Metadatenvereinigung', () => {
  it('schreibt beim ersten Lauf nur gültige Werte und vergibt keine ACL-Freigabe', () => {
    const result = mergeMetadata(
      klassifikation({ tags: ['ACL-Person-1', 'ACL-Freigabe'] }),
      fakeDocument(),
      kontext(),
      [],
    );
    expect(result.title).toBe('Neuer Titel');
    expect(result.documentDate).toBe('2026-06-01');
    expect(result.customFields).toEqual({ Aktenzeichen: 'P21.1' });
    expect(result.tagsAdd).toContain('ACL-Person-1');
    expect(result.tagsAdd).not.toContain('ACL-Freigabe');
    expect(result.complete).toBe(true);
  });

  it('respektiert vorhandene Korrekturen bei Wiederholungen', () => {
    const document = fakeDocument({
      tags: ['Inbox', 'AI-Verarbeitet', 'ACL-Person-1'],
      customFields: { Aktenzeichen: 'P21.1' },
      title: 'Manuell korrigiert',
    });
    const result = mergeMetadata(klassifikation(), document, kontext(), ['ACL-Person-1']);
    expect(result.title).toBeUndefined();
    expect(result.documentDate).toBeUndefined();
    expect(result.customFields).toEqual({});
    expect(result.preserved).toContain('titel');
  });

  it('erfindet kein Datum und markiert unsichere Zuordnungen', () => {
    const result = mergeMetadata(
      klassifikation({ dateUncertain: true, documentDate: '', fachlichUnsicher: true }),
      fakeDocument({ documentDate: null, customFields: { Aktenzeichen: 'P21.1' }, title: 'Titel' }),
      kontext(),
      [],
    );
    expect(result.documentDate).toBeUndefined();
    expect(result.preserved).toContain('datum_leer');
    expect(result.tagsAdd).toContain('Zuordnung prüfen');
  });

  it('erhält bei unleserlichem OCR vorhandene manuelle Werte und kennzeichnet den Prüfbedarf', () => {
    const result = classifiedResult({
      title: 'P21 Unleserliches Dokument',
      documentDate: '',
      dateUncertain: true,
      tags: ['Zuordnung prüfen', 'ACL-Prüfen'],
      aclTag: 'ACL-Prüfen',
      fallback: {
        used: true,
        kind: 'unreadable',
        reason: 'ocr_unreadable',
        alternatives: [],
      },
      uncertain: true,
      warnings: ['OCR-Text unleserlich.'],
    });
    const classification = classificationFromResult(result, null, kontext());
    expect(classification.title).toBeNull();
    expect(classification.documentDate).toBeNull();
    expect(classification.fachlichUnsicher).toBe(true);
    expect(classification.preserveExisting).toBe(true);
    const patch = mergeMetadata(
      classification,
      fakeDocument({
        title: 'Manuell gepflegter Titel',
        documentDate: '2026-01-01',
        customFields: { Aktenzeichen: 'P21.1' },
        tags: ['Inbox'],
      }),
      kontext(),
      [],
    );
    expect(patch.title).toBeUndefined();
    expect(patch.documentDate).toBeUndefined();
    expect(patch.customFields).toEqual({});
    expect(patch.tagsAdd).toContain('Zuordnung prüfen');
    expect(patch.complete).toBe(true);
  });

  it('entfernt nur selbst vergebene kontrollierte Tags', () => {
    const document = fakeDocument({ tags: ['Inbox', 'ACL-Person-1', 'Manuell'] });
    const result = mergeMetadata(klassifikation({ tags: [] }), document, kontext(), [
      'ACL-Person-1',
      'Manuell',
    ]);
    expect(result.tagsRemove).toContain('ACL-Person-1');
    expect(result.tagsRemove).not.toContain('Manuell');
  });
});

describe('ACL-Entscheidung', () => {
  it('gibt nur bei eindeutig belegter Person und verifizierten Metadaten frei', () => {
    const decision = decideAcl(klassifikation(), fakeDocument(), kontext(), true, false);
    expect(decision.entscheidung).toBe('freigabe');
    expect(decision.owner).toBe(7);
    expect(decision.users).toEqual([{ userId: 7, permission: 1 }]);
    expect(decision.reason).toBe('eindeutig_belegt');
  });

  it('bleibt ohne Zuordnung, bei Unsicherheit und vor Readback restriktiv', () => {
    expect(decideAcl(klassifikation(), fakeDocument(), kontext(), false, false).entscheidung).toBe(
      'ausstehend',
    );
    expect(
      decideAcl(
        klassifikation({ personConfident: false, aclTag: 'ACL-Prüfen' }),
        fakeDocument(),
        kontext(),
        true,
        false,
      ).entscheidung,
    ).toBe('pruefung');
    const ohneZuordnung = kontext({ config: testConfig({ aclZuordnung: {} }) });
    expect(
      decideAcl(klassifikation(), fakeDocument(), ohneZuordnung, true, false).entscheidung,
    ).toBe('pruefung');
  });

  it('erlaubt keine Freigabe allein aus dem Paperless-AI-Modellvorschlag', () => {
    const decision = decideAcl(
      klassifikation({ quelle: 'paperless-ai' }),
      fakeDocument(),
      kontext(),
      true,
      false,
    );
    expect(decision.entscheidung).toBe('pruefung');
    expect(decision.users).toEqual([]);
  });

  it('verändert bei Reklassifizierung keine fremden Eigentumsrechte', () => {
    const decision = decideAcl(
      klassifikation(),
      fakeDocument({ owner: 42 }),
      kontext({ zweck: 'reklassifizierung' }),
      true,
      false,
    );
    expect(decision.entscheidung).toBe('pruefung');
    expect(decision.reason).toBe('bestehender_eigentuemer');
  });

  it('gewährt temporären AI-Test-Zugriff nur mit Konfiguration', () => {
    const decision = decideAcl(klassifikation(), fakeDocument(), kontext(), true, true);
    expect(decision.temporaer).toEqual([{ groupId: 99, permission: 1 }]);
    const ohne = decideAcl(
      klassifikation(),
      fakeDocument(),
      kontext({ config: testConfig({ testGruppe: 0 }) }),
      true,
      true,
    );
    expect(ohne.temporaer).toEqual([]);
  });
});

describe('Abschluss und Wiederholung', () => {
  const acl = decideAcl(klassifikation(), fakeDocument(), kontext(), true, false);

  it('verhindert vorzeitigen Abschluss', () => {
    expect(
      abschlussBereit({
        metadataComplete: true,
        readbackOk: true,
        acl,
        fehler: null,
        trockenlauf: false,
      }),
    ).toBe(true);
    expect(
      abschlussBereit({
        metadataComplete: true,
        readbackOk: false,
        acl,
        fehler: null,
        trockenlauf: false,
      }),
    ).toBe(false);
    expect(
      abschlussBereit({
        metadataComplete: true,
        readbackOk: true,
        acl,
        fehler: null,
        trockenlauf: true,
      }),
    ).toBe(false);
  });

  it('grenzt Wiederholungen mit Backoff und kennzeichnet dauerhafte Fehler', () => {
    const retry = wiederholung('netzwerk', 1, 3, 60);
    expect(retry.retry).toBe(true);
    expect(retry.delayMs).toBe(60_000);
    const letzter = wiederholung('netzwerk', 3, 3, 60);
    expect(letzter.retry).toBe(false);
    expect(letzter.dauerhaft).toBe(true);
    expect(wiederholung('unleserlich', 1, 3, 60).retry).toBe(false);
    expect(wiederholung('zeitueberschreitung', 2, 3, 60).delayMs).toBe(120_000);
  });
});
