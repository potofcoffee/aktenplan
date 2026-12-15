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

  it('priorisiert ein vollständiges Aktenzeichen vor Texttreffern', async () => {
    const snapshot = await loadSnapshot(fixture);
    const [first] = new PlanSearch(snapshot).search('A11');
    expect(first?.node.code).toBe('A11');
  });
});
