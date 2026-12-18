import { afterEach, describe, expect, it, vi } from 'vitest';
import { LearningService, LearningFehler } from '../src/learning/service.js';
import type { AuditEntry } from '../src/learning/types.js';
import {
  beobachte,
  benutzer,
  lernUmgebung,
  vorschlag,
  type TestUmgebung,
} from './learning-support.js';

const publishMock = vi.hoisted(() => vi.fn());
vi.mock('../src/learning/publisher.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/learning/publisher.js')>();
  return { ...actual, publishLearningChange: publishMock };
});

const umgebungen: TestUmgebung[] = [];
async function umgebung(): Promise<{
  env: TestUmgebung;
  service: LearningService;
}> {
  const env = await lernUmgebung();
  umgebungen.push(env);
  benutzer(env.database);
  return { env, service: new LearningService(env.database, env.config, () => env.plan) };
}
afterEach(async () => {
  await Promise.all(umgebungen.splice(0).map((umgebung) => umgebung.aufraeumen()));
  publishMock.mockReset();
});

function konflikt(env: TestUmgebung): { a: string; b: string } {
  const a = vorschlag(env.store, 'Stromtarif', 'A11');
  const b = vorschlag(env.store, 'Stromtarif', 'A11.1');
  beobachte(env.store, 'Stromtarif', 'A11', 3);
  beobachte(env.store, 'Stromtarif', 'A11.1', 3);
  return { a, b };
}

describe('Lernzentrum: gemeinsame Fachlogik', () => {
  it('listet offene Konflikte mit Gesamtzahl, stabiler Reihenfolge und Version', async () => {
    const { env, service } = await umgebung();
    konflikt(env);
    const erste = service.auflisten({ konflikt: true, limit: 1, offset: 0 }) as {
      gesamt: number;
      eintraege: Array<{ id: string; version: string; ziel: { code: string } }>;
    };
    const zweite = service.auflisten({ konflikt: true, limit: 1, offset: 1 }) as {
      eintraege: Array<{ id: string }>;
    };
    expect(erste.gesamt).toBe(2);
    expect(erste.eintraege).toHaveLength(1);
    expect(zweite.eintraege[0]?.id).not.toBe(erste.eintraege[0]?.id);
    expect(erste.eintraege[0]?.version).toMatch(/^[a-f0-9]{16}$/u);
    expect(['A11', 'A11.1']).toContain(erste.eintraege[0]?.ziel.code);
  });

  it('liefert Details mit Alternativen, Belegen und Hindernissen ohne Belegtexte', async () => {
    const { env, service } = await umgebung();
    const { b } = konflikt(env);
    env.database
      .prepare(
        `INSERT INTO learning_observations
         (id, repo_id, term, term_label, target_code, doc_key, content_hmac, source_id, origin, snapshot_commit, rationale, proposed_by_model, document_confirmed, independent_evidence, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 1, 1, ?)`,
      )
      .run(
        'geheimnis-beleg',
        env.store.repoId,
        'stromtarif',
        'Stromtarif',
        'A11.1',
        'geheimnis-doc',
        'geheimnis-hmac',
        'vertraulich-123',
        'produktiv',
        'snapshot-c1',
        'Personalisierter OCR-Volltext mit IBAN und Passwort',
        new Date().toISOString(),
      );
    const details = service.details(b) as {
      alternativeZiele: Array<{ code: string; belege: { qualifizierteBelege: number } }>;
      dokumentreferenzen?: unknown;
      belege: Array<{ dokumentreferenzen: string[] }>;
      konfliktgrund: string;
      freigabefaehig: boolean;
      freigabehindernisse: string[];
    };
    const text = JSON.stringify(details);
    expect(details.alternativeZiele.some((ziel) => ziel.code === 'A11')).toBe(true);
    expect(details.alternativeZiele[0]?.belege.qualifizierteBelege).toBe(3);
    expect(details.konfliktgrund).toContain('A11');
    expect(details.freigabefaehig).toBe(false);
    expect(details.freigabehindernisse.join(' ')).toContain('Zielkonflikt');
    expect(text).not.toContain('IBAN');
    expect(text).not.toContain('Passwort');
    expect(text).not.toContain('geheimnis-hmac');
    expect(
      details.belege.every((beleg) =>
        beleg.dokumentreferenzen.every((r) => /^[A-Za-z0-9._:-]+$/u.test(r)),
      ),
    ).toBe(true);
  });

  it('löst einen Konflikt mit dem alternativen Ziel auf und lässt anschließend einzeln veröffentlichen', async () => {
    const { env, service } = await umgebung();
    const { a, b } = konflikt(env);
    const version = (service.details(b) as { version: string }).version;
    const aufloesung = service.konfliktAufloesen(
      {
        id: b,
        ziel: 'A11.1',
        begruendung: 'Zwei unabhängige Belege stützen die Untergruppe.',
        erwarteteVersion: version,
      },
      { id: 'editor', art: 'oauth' },
    ) as {
      ok: boolean;
      betroffeneIds: string[];
      neuerStatus: string;
      freigabefaehig: boolean;
      naechsterSchritt: string;
      hinweis: string;
    };
    expect(aufloesung.ok).toBe(true);
    expect(aufloesung.betroffeneIds).toContain(a);
    expect(aufloesung.neuerStatus).toBe('offen');
    expect(aufloesung.freigabefaehig).toBe(true);
    expect(aufloesung.naechsterSchritt).toBe('lernvorschlaege_vorschau');
    expect(aufloesung.hinweis).toContain('keinen Commit');
    expect(publishMock).not.toHaveBeenCalled();
    expect(env.store.get(b)?.status).toBe('offen');
    expect(env.store.get(a)?.status).toBe('abgelehnt');
    const audits = env.database.prepare('SELECT COUNT(*) AS n FROM learning_audit').get() as {
      n: number;
    };
    expect(audits.n).toBe(2);
  });

  it('bestätigt das ursprüngliche Ziel und behält bereits veröffentlichte Zuordnungen', async () => {
    const { env, service } = await umgebung();
    const { a, b } = konflikt(env);
    const veroeffentlicht = vorschlag(env.store, 'Stromtarif', 'A12');
    env.store.setStatus(veroeffentlicht, 'angenommen', 'editor', 'a'.repeat(40));
    const version = (service.details(a) as { version: string }).version;
    const ergebnis = service.konfliktAufloesen(
      { id: a, ziel: 'A11', begruendung: 'Hauptgruppe bestätigt.', erwarteteVersion: version },
      { id: 'editor', art: 'oauth' },
    ) as { bereitsVeroeffentlichteZuordnungen: Array<{ code: string; commitSha: string }> };
    expect(env.store.get(a)?.status).toBe('offen');
    expect(env.store.get(b)?.status).toBe('abgelehnt');
    expect(env.store.get(veroeffentlicht)?.status).toBe('angenommen');
    expect(ergebnis.bereitsVeroeffentlichteZuordnungen.map((ziel) => ziel.code)).toContain('A12');
  });

  it('lehnt fremde und unbekannte Ziele ab', async () => {
    const { env, service } = await umgebung();
    const { b } = konflikt(env);
    const version = (service.details(b) as { version: string }).version;
    expect(
      fangeCode(() =>
        service.konfliktAufloesen(
          { id: b, ziel: 'G41.1', begruendung: 'Fremd', erwarteteVersion: version },
          { id: 'editor', art: 'oauth' },
        ),
      ),
    ).toBe('ZIEL_GEHOERT_NICHT_ZUM_KONFLIKT');
    expect(
      fangeCode(() =>
        service.konfliktAufloesen(
          { id: b, ziel: 'Z99', begruendung: 'Unbekannt', erwarteteVersion: version },
          { id: 'editor', art: 'oauth' },
        ),
      ),
    ).toBe('ZIEL_UNBEKANNT');
    expect(env.store.get(b)?.status).toBe('konflikt');
  });

  it('weist veraltete Entscheidungen nach paralleler UI-Änderung strukturiert zurück', async () => {
    const { env, service } = await umgebung();
    const { b } = konflikt(env);
    const version = (service.details(b) as { version: string }).version;
    env.store.decide(b, 'ablehnen', 'ui-editor');
    const fehler = fange(() =>
      service.konfliktAufloesen(
        { id: b, ziel: 'A11.1', begruendung: 'zu spät', erwarteteVersion: version },
        { id: 'editor', art: 'oauth' },
      ),
    ) as LearningFehler;
    expect(fehler.code).toBe('VERALTET');
    expect(fehler.details['aktuelleVersion']).not.toBe(version);
    expect(env.store.get(b)?.status).toBe('abgelehnt');
  });

  it('lässt den Konflikt bei unzureichender Beleglage offen und fragt konkret nach', async () => {
    const { env, service } = await umgebung();
    const { b } = konflikt(env);
    const ohneBelege = vorschlag(env.store, 'Stromtarif', 'A12');
    const version = (service.details(ohneBelege) as { version: string }).version;
    const fehler = fange(() =>
      service.konfliktAufloesen(
        {
          id: ohneBelege,
          ziel: 'A12',
          begruendung: 'nur drei Belege für die andere Seite',
          erwarteteVersion: version,
        },
        { id: 'editor', art: 'oauth' },
      ),
    ) as LearningFehler;
    expect(fehler.code).toBe('UNZUREICHENDE_BELEGE');
    expect(String(fehler.details['rueckfrage'])).toContain('Stromtarif');
    expect(env.store.get(b)?.status).toBe('konflikt');
  });

  it('korrigiert Begriff und Ziel nur innerhalb der Prüfregeln', async () => {
    const { env, service } = await umgebung();
    const id = vorschlag(env.store, 'Stromtarif', 'A11');
    const version = (service.details(id) as { version: string }).version;
    const ergebnis = service.bearbeiten(
      {
        id,
        begriff: 'Solaranlage',
        ziel: 'A11.1',
        begruendung: 'Fachliche Präzisierung.',
        erwarteteVersion: version,
      },
      { id: 'editor', art: 'oauth' },
    ) as { begriff: string; ziel: { code: string } };
    expect(ergebnis.begriff).toBe('Solaranlage');
    expect(ergebnis.ziel.code).toBe('A11.1');
    const aktuelleVersion = (service.details(id) as { version: string }).version;
    expect(
      fangeCode(() =>
        service.bearbeiten(
          {
            id,
            begriff: 'Max Mustermann',
            begruendung: 'Person',
            erwarteteVersion: aktuelleVersion,
          },
          { id: 'editor', art: 'oauth' },
        ),
      ),
    ).toBe('UNZULAESSIGER_BEGRIFF');
  });

  it('zeigt in der Vorschau konkrete Änderungen und Blocker', async () => {
    const { env, service } = await umgebung();
    const konfliktId = konflikt(env).b;
    const offen = vorschlag(env.store, 'Wärmepumpe', 'A11');
    const vorschau = service.vorschau([konfliktId, offen], { id: 'editor', art: 'oauth' }) as {
      freigabefaehig: boolean;
      aenderungen: Array<{ id: string; term: string }>;
      blocker: Array<{ id: string; code: string }>;
    };
    expect(vorschau.freigabefaehig).toBe(false);
    expect(vorschau.blocker.map((eintrag) => eintrag.id)).toContain(konfliktId);
    expect(vorschau.aenderungen.map((eintrag) => eintrag.term)).toContain('Wärmepumpe');
    expect(publishMock).not.toHaveBeenCalled();
  });

  it('veröffentlicht eine explizite Auswahl in genau einem Commit und bleibt bei Wiederholung idempotent', async () => {
    const { env, service } = await umgebung();
    const { b } = konflikt(env);
    service.konfliktAufloesen(
      {
        id: b,
        ziel: 'A11.1',
        begruendung: 'Belege geprüft',
        erwarteteVersion: (service.details(b) as { version: string }).version,
      },
      { id: 'editor', art: 'oauth' },
    );
    const zweiter = vorschlag(env.store, 'Wärmepumpe', 'A11.1');
    beobachte(env.store, 'Wärmepumpe', 'A11.1', 3);
    publishMock.mockResolvedValue('b'.repeat(40));
    const erfolg = (await service.uebernehmen(
      { ids: [b, zweiter], begruendung: 'Sammelübernahme' },
      { id: 'editor', art: 'oauth' },
    )) as { commitSha: string; statusProId: Array<{ id: string; status: string }> };
    expect(erfolg.commitSha).toBe('b'.repeat(40));
    expect(erfolg.statusProId).toHaveLength(2);
    expect(publishMock).toHaveBeenCalledTimes(1);
    expect(publishMock.mock.calls[0]?.[1]).toEqual([
      { kind: 'stichwort', term: 'Stromtarif', targetCode: 'A11.1' },
      { kind: 'stichwort', term: 'Wärmepumpe', targetCode: 'A11.1' },
    ]);
    const wiederholung = (await service.uebernehmen(
      { ids: [b, zweiter], begruendung: 'Wiederholung' },
      { id: 'editor', art: 'oauth' },
    )) as { wiederholung: boolean; commitSha: string };
    expect(wiederholung).toMatchObject({ wiederholung: true, commitSha: 'b'.repeat(40) });
    expect(publishMock).toHaveBeenCalledTimes(1);
  });

  it('meldet Git-Fehler ohne Datenverlust und ohne vorzeitige Erfolgsmeldung', async () => {
    const { env, service } = await umgebung();
    const id = vorschlag(env.store, 'Stromtarif', 'A11');
    publishMock.mockRejectedValue(new Error('non-fast-forward: concurrent push'));
    const fehler = await fangeAsync(() =>
      service.uebernehmen({ ids: [id], begruendung: 'Test' }, { id: 'editor', art: 'oauth' }),
    );
    expect(fehler).toBeInstanceOf(LearningFehler);
    expect((fehler as LearningFehler).code).toBe('GIT_FEHLER');
    expect(env.store.get(id)?.status).toBe('offen');
    expect(env.store.get(id)?.commitSha).toBeNull();
    expect(env.store.state().lastError).toContain('non-fast-forward');
  });

  it('lehnt nicht freigabefähige Auswahl ohne Commit ab', async () => {
    const { env, service } = await umgebung();
    const { b } = konflikt(env);
    const fehler = await fangeAsync(() =>
      service.uebernehmen({ ids: [b], begruendung: 'zu früh' }, { id: 'editor', art: 'oauth' }),
    );
    expect((fehler as LearningFehler).code).toBe('NICHT_FREIGABEFAEHIG');
    expect(publishMock).not.toHaveBeenCalled();
  });

  it('setzt Prüfentscheidungen atomar und revisionssicher um', async () => {
    const { env, service } = await umgebung();
    const a = vorschlag(env.store, 'Stromtarif', 'A11');
    const b = vorschlag(env.store, 'Wärmepumpe', 'A11.1');
    const ergebnis = service.entscheiden(
      { ids: [a, b], aktion: 'ignorieren', begruendung: 'Kein fachlicher Bedarf.' },
      { id: 'editor', art: 'oauth' },
    ) as { anzahl: number };
    expect(ergebnis.anzahl).toBe(2);
    expect([env.store.get(a)?.status, env.store.get(b)?.status]).toEqual([
      'ignoriert',
      'ignoriert',
    ]);
    const eintraege = env.database.prepare('SELECT * FROM learning_audit').all() as Array<
      AuditEntry & Record<string, unknown>
    >;
    expect(eintraege).toHaveLength(2);
    expect(
      eintraege.every((eintrag) => eintrag.actor === 'editor' && eintrag['actor_type'] === 'oauth'),
    ).toBe(true);
    expect(eintraege.every((eintrag) => eintrag.begruendung === 'Kein fachlicher Bedarf.')).toBe(
      true,
    );
    expect(statusAusJson(eintraege[0]?.vorher)).toBe('offen');
  });

  it('verweigert Bearbeitung ohne Admin- oder Bearbeiterrolle', async () => {
    const { env, service } = await umgebung();
    benutzer(env.database, 'leser', 0);
    const id = vorschlag(env.store, 'Stromtarif', 'A11');
    expect(
      fangeCode(() =>
        service.entscheiden(
          { ids: [id], aktion: 'ablehnen', begruendung: '' },
          { id: 'leser', art: 'oauth' },
        ),
      ),
    ).toBe('KEINE_BERECHTIGUNG');
  });

  it('scheitert sicher, wenn das Lernzentrum deaktiviert ist', async () => {
    const env = await lernUmgebung({ CLASSIFIER_LEARNING_ENABLED: false });
    umgebungen.push(env);
    const service = new LearningService(env.database, env.config, () => env.plan);
    expect(fangeCode(() => service.auflisten({}))).toBe('LERNEN_DEAKTIVIERT');
  });
});

function fange(ausfuehren: () => unknown): unknown {
  try {
    ausfuehren();
  } catch (fehler) {
    return fehler;
  }
  return null;
}
async function fangeAsync(ausfuehren: () => Promise<unknown>): Promise<unknown> {
  try {
    return await ausfuehren();
  } catch (fehler) {
    return fehler;
  }
}
function fangeCode(ausfuehren: () => unknown): string | null {
  const fehler = fange(ausfuehren);
  return fehler instanceof LearningFehler ? fehler.code : null;
}
function statusAusJson(value: unknown): unknown {
  const parsed = JSON.parse(String(value)) as Record<string, unknown>;
  return parsed['status'];
}
