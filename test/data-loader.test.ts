import { mkdtemp, cp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { loadSnapshot } from '../src/data/loader.js';
import { PlanSearch } from '../src/data/search.js';

const fixture = path.resolve('test/fixtures/synthetic');
const scratch: string[] = [];
async function copyFixture(): Promise<string> {
  const target = await mkdtemp(path.join(tmpdir(), 'aktenplan-test-'));
  scratch.push(target);
  await cp(fixture, target, { recursive: true });
  return target;
}
afterEach(async () =>
  Promise.all(
    scratch.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  ),
);

describe('Datenvertrag', () => {
  it('bildet Untergruppen ausschließlich aus der Listenposition und lädt Präfixe dynamisch', async () => {
    const snapshot = await loadSnapshot(fixture, 'abc123');
    expect(snapshot.byCode.get('A11.1')?.title).toBe('Erste Untergruppe');
    expect(snapshot.byCode.get('A11.2')?.title).toBe('Zweite Untergruppe');
    expect(snapshot.byCode.has('B21')).toBe(true);
    expect(snapshot.byCode.has('A12.1')).toBe(false);
    expect(snapshot.byCode.get('A11.1-001')?.parentCode).toBe('A11.1');
    expect(snapshot.keywords.get('beispiel')).toEqual(['A11', 'A11.1']);
    expect(snapshot.keywordLabels.get('beispiel')).toBe('Beispiel');
  });

  it('ordnet Einzelakten bei überlappenden Präfixen dem tatsächlichen Elternknoten zu', async () => {
    const root = await copyFixture();
    await writeFile(
      path.join(root, 'aktenplaene/alpha1.yaml'),
      'version: "0.1"\nprefix: A1\ngroups:\n  A10:\n    title: Erweiterter Bereich\n    subjects:\n      A101: [Einzelaktenbereich]\n',
    );
    await writeFile(
      path.join(root, 'register/einzelakten.yaml'),
      'status: entwurf\nakten:\n  B21-001: Synthetischer Vorgang zwei\n  A101-001: Synthetische Einzelakte\n',
    );
    const snapshot = await loadSnapshot(root);
    expect(snapshot.byCode.get('A101-001')?.prefix).toBe('A1');
  });

  it('lehnt doppelte YAML-Schlüssel ab', async () => {
    const root = await copyFixture();
    await writeFile(
      path.join(root, 'aktenplaene/alpha.yaml'),
      'version: "0.1"\nprefix: A\nprefix: B\ngroups: {}\n',
    );
    await expect(loadSnapshot(root)).rejects.toThrow();
  });

  it('lehnt nicht auflösbare Stichwortziele ab', async () => {
    const root = await copyFixture();
    await writeFile(
      path.join(root, 'register/stichwoerter.yaml'),
      'version: "0.1"\nstichwoerter:\n  Verwaist: [Z99]\n',
    );
    await expect(loadSnapshot(root)).rejects.toThrow('Stichwortziel nicht vorhanden');
  });

  it('lädt optionale fachliche Hinweise an Gruppe, Sachgruppe, Untergruppe und Einzelakte', async () => {
    const root = await copyFixture();
    await writeFile(
      path.join(root, 'aktenplaene/alpha.yaml'),
      [
        'version: "0.1"',
        'prefix: A',
        'groups:',
        '  A1:',
        '    title: Beispielhauptgruppe',
        '    classification_hint: "Geltungsbereich der Hauptgruppe"',
        '    subjects:',
        '      A11:',
        '        - title: Erste Sachgruppe',
        '          classification_hint: "Abgrenzung zur zweiten Sachgruppe"',
        '        - Erste Untergruppe',
        '        - title: Zweite Untergruppe',
        '          classification_hint: "Nur bei konkretem Objekt"',
      ].join('\n'),
    );
    await writeFile(
      path.join(root, 'register/einzelakten.yaml'),
      [
        'status: entwurf',
        'akten:',
        '  A11.2-001:',
        '    title: Synthetische Einzelakte',
        '    classification_hint: "Konkreter Objektbezug erforderlich"',
        '  B21-001: Synthetischer Vorgang zwei',
      ].join('\n'),
    );
    const snapshot = await loadSnapshot(root);
    expect(snapshot.byCode.get('A1')?.classificationHint).toBe('Geltungsbereich der Hauptgruppe');
    expect(snapshot.byCode.get('A11')?.classificationHint).toBe(
      'Abgrenzung zur zweiten Sachgruppe',
    );
    expect(snapshot.byCode.get('A11.1')?.classificationHint).toBeNull();
    expect(snapshot.byCode.get('A11.2')?.classificationHint).toBe('Nur bei konkretem Objekt');
    expect(snapshot.byCode.get('A11.2-001')?.classificationHint).toBe(
      'Konkreter Objektbezug erforderlich',
    );
  });

  it('lehnt ungültige fachliche Hinweise ab und akzeptiert alte reine Titelstrings', async () => {
    const root = await copyFixture();
    await writeFile(
      path.join(root, 'aktenplaene/alpha.yaml'),
      [
        'version: "0.1"',
        'prefix: A',
        'groups:',
        '  A1:',
        '    title: Beispielhauptgruppe',
        '    subjects:',
        '      A11: [Erste Sachgruppe, Erste Untergruppe]',
      ].join('\n'),
    );
    expect((await loadSnapshot(root)).byCode.get('A11.1')?.classificationHint).toBeNull();
    await writeFile(
      path.join(root, 'aktenplaene/alpha.yaml'),
      [
        'version: "0.1"',
        'prefix: A',
        'groups:',
        '  A1:',
        '    title: Beispielhauptgruppe',
        '    classification_hint: ""',
        '    subjects:',
        '      A11: [Erste Sachgruppe]',
      ].join('\n'),
    );
    await expect(loadSnapshot(root)).rejects.toThrow();
  });

  it('lehnt unbekannte Metadaten-Schema-Versionen und doppelte kanonische Typen ab', async () => {
    const root = await copyFixture();
    await writeFile(
      path.join(root, 'metadaten/dokumenttypen.yaml'),
      [
        'schema_version: 2',
        'dokumenttypen:',
        '  - name: Schreiben',
        '    synonyme: []',
        'regeln:',
        '  neuanlage_durch_ki: false',
        '  unbekannt: Sonstiges',
        '  pruefung_bei_unsicherheit: true',
        '  hinweis: test',
      ].join('\n'),
    );
    await expect(loadSnapshot(root)).rejects.toThrow();
    await writeFile(
      path.join(root, 'metadaten/dokumenttypen.yaml'),
      [
        'schema_version: 1',
        'dokumenttypen:',
        '  - name: Schreiben',
        '    synonyme: []',
        '  - name: schreiben',
        '    synonyme: []',
        'regeln:',
        '  neuanlage_durch_ki: false',
        '  unbekannt: Sonstiges',
        '  pruefung_bei_unsicherheit: true',
        '  hinweis: test',
      ].join('\n'),
    );
    await expect(loadSnapshot(root)).rejects.toThrow('doppelter kanonischer Dokumenttyp');
  });

  it('kennzeichnet mehrdeutige Synonyme kontextabhängig statt sie zuzuordnen', async () => {
    const root = await copyFixture();
    await writeFile(
      path.join(root, 'metadaten/dokumenttypen.yaml'),
      [
        'schema_version: 1',
        'dokumenttypen:',
        '  - name: Vertrag',
        '    synonyme: [Mietvertrag]',
        '  - name: Schreiben',
        '    synonyme: [Mietvertrag]',
        'regeln:',
        '  neuanlage_durch_ki: false',
        '  unbekannt: Sonstiges',
        '  pruefung_bei_unsicherheit: true',
        '  hinweis: test',
      ].join('\n'),
    );
    const snapshot = await loadSnapshot(root);
    expect(snapshot.metadata.ambiguousSynonyms.get('mietvertrag')).toEqual([
      'Schreiben',
      'Vertrag',
    ]);
  });

  it('priorisiert ein vollständiges Aktenzeichen vor Texttreffern', async () => {
    const snapshot = await loadSnapshot(fixture);
    const [first] = new PlanSearch(snapshot).search('A11');
    expect(first?.node.code).toBe('A11');
  });
});

const validRules = [
  'schema_version: 1',
  'regeln:',
  '  - id: elkw-gehaltsabrechnung',
  '    dokumenttyp: Gehaltsabrechnung',
  '    aktenzeichen: P64.4',
  '    korrespondenten: [Evangelische Landeskirche in Württemberg]',
  '    bei_fehlendem_ausstellungsdatum: erster_tag_abrechnungsmonat',
].join('\n');

describe('Optionale Datumsregeln (Issue #20)', () => {
  it('lädt keine Sonderregeln, wenn die Datei fehlt', async () => {
    const snapshot = await loadSnapshot(fixture);
    expect(snapshot.metadata.dateRules).toEqual([]);
  });

  it('lädt eine gültige Regel typisiert und unveränderlich', async () => {
    const root = await copyFixture();
    await writeFile(path.join(root, 'metadaten/datumsregeln.yaml'), validRules);
    const snapshot = await loadSnapshot(root);
    expect(snapshot.metadata.dateRules).toHaveLength(1);
    expect(snapshot.metadata.dateRules[0]?.id).toBe('elkw-gehaltsabrechnung');
    expect(snapshot.metadata.dateRules[0]?.strategie).toBe('erster_tag_abrechnungsmonat');
    expect(Object.isFrozen(snapshot.metadata.dateRules[0])).toBe(true);
    expect(snapshot.sourceFiles.some((file) => file.path === 'metadaten/datumsregeln.yaml')).toBe(
      true,
    );
  });

  it('lehnt doppelte IDs, unbekannte Strategien und falsche Schema-Versionen ab', async () => {
    const root = await copyFixture();
    const file = path.join(root, 'metadaten/datumsregeln.yaml');
    const secondRule = validRules.split('\n').slice(2).join('\n');
    await writeFile(file, `${validRules}\n${secondRule}`);
    await expect(loadSnapshot(root)).rejects.toThrow('doppelte Regel-ID');
    await writeFile(file, validRules.replace('erster_tag_abrechnungsmonat', 'irgendwas'));
    await expect(loadSnapshot(root)).rejects.toThrow();
    await writeFile(file, validRules.replace('schema_version: 1', 'schema_version: 2'));
    await expect(loadSnapshot(root)).rejects.toThrow();
  });
});
