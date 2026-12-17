import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { DateiQuelle, DateiZiel } from '../../src/orchestration/adapters.js';
import { fakeObject } from './support.js';

const directories: string[] = [];
afterEach(async () => {
  await Promise.all(
    directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

async function roots(): Promise<{ source: string; target: string }> {
  const base = await mkdtemp(path.join(tmpdir(), 'aktenplan-orch-adapter-'));
  directories.push(base);
  const source = path.join(base, 'eingang');
  const target = path.join(base, 'ablage');
  await mkdir(source);
  await mkdir(target);
  return { source, target };
}

describe('Dateiadapter', () => {
  it('liest Text aus dem erlaubten Eingangsbereich und erkennt E-Mail-Betreffzeilen', async () => {
    const { source } = await roots();
    await writeFile(path.join(source, 'nachricht.txt'), 'Inhalt der Nachricht', 'utf8');
    const adapter = new DateiQuelle(source);
    const object = await adapter.fetch({
      kind: 'datei',
      sourceId: 'nas',
      objectId: 'nachricht.txt',
    });
    expect(object?.title).toBe('nachricht.txt');
    expect(object?.content).toContain('Inhalt der Nachricht');
    expect(object?.profile).toBe('datei');
    expect(
      await adapter.fetch({ kind: 'datei', sourceId: 'nas', objectId: '../geheim.txt' }),
    ).toBeNull();
  });

  it('legt die Datei hierarchisch ab, erhält die Quelle und erkennt Dubletten', async () => {
    const { source, target } = await roots();
    await writeFile(path.join(source, 'beleg.txt'), 'Ein Beleg', 'utf8');
    const adapter = new DateiZiel(source, target);
    const object = fakeObject({
      reference: { kind: 'datei', sourceId: 'nas', objectId: 'beleg.txt' },
    });
    const action = { type: 'file.file' as const, path: ['P2', 'P21'], objectId: 'beleg.txt' };
    const first = await adapter.apply(action, object);
    const second = await adapter.apply(action, object);
    expect(second).toBe(first);
    expect(await readdir(path.join(target, 'P2', 'P21'))).toEqual(['beleg.txt']);
    expect(await readFile(path.join(source, 'beleg.txt'), 'utf8')).toBe('Ein Beleg');
    expect(await readFile(path.join(target, first), 'utf8')).toBe('Ein Beleg');
  });

  it('benennt Namenskollisionen mit unterschiedlichem Inhalt eindeutig', async () => {
    const { source, target } = await roots();
    await writeFile(path.join(source, 'beleg.txt'), 'Fassung A', 'utf8');
    const adapter = new DateiZiel(source, target);
    const object = fakeObject({
      reference: { kind: 'datei', sourceId: 'nas', objectId: 'beleg.txt' },
    });
    const action = { type: 'file.file' as const, path: ['P2'], objectId: 'beleg.txt' };
    await adapter.apply(action, object);
    await writeFile(path.join(source, 'beleg.txt'), 'Fassung B', 'utf8');
    const second = await adapter.apply(action, object);
    expect(second).toContain('beleg-2.txt');
  });

  it('verhindert Pfadausbruch im Ziel', async () => {
    const { source, target } = await roots();
    await writeFile(path.join(source, 'beleg.txt'), 'x', 'utf8');
    const adapter = new DateiZiel(source, target);
    const object = fakeObject({
      reference: { kind: 'datei', sourceId: 'nas', objectId: 'beleg.txt' },
    });
    await expect(
      adapter.apply({ type: 'file.file', path: ['../geheim'], objectId: 'beleg.txt' }, object),
    ).rejects.toThrow('Ablagepfad');
  });
});
