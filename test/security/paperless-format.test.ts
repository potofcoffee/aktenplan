import { describe, expect, it } from 'vitest';
import { loadSnapshot } from '../../src/data/loader.js';
import { buildPaperlessFormat } from '../../src/security/paperless-format.js';

const snapshotPromise = loadSnapshot('test/fixtures/synthetic', 'synthetic-commit');

describe('Paperless-Dateinamenvorlage', () => {
  it('exportiert jeden Knoten mit expliziter Elternhierarchie und stabiler Prüfsumme', async () => {
    const snapshot = await snapshotPromise;
    const result = buildPaperlessFormat(snapshot);
    expect(result.entryCount).toBe(snapshot.nodes.length);
    expect(result.etag).toBe(buildPaperlessFormat(snapshot).etag);
    const mapText = result.body.slice('{% set aktenplan = '.length, result.body.indexOf(' %}'));
    const mapping = JSON.parse(mapText) as Record<string, string>;
    expect(Object.keys(mapping)).toHaveLength(snapshot.nodes.length);
    expect(mapping['G41.1']).toBe('G4 Ämter und Öl/G41 Versorgung und Energie/G41.1 Strom');
    expect(mapping['G41.1-002']).toBe(mapping['G41.1'] + '/G41.1-002 Stromzähler zwei');
    expect(result.body).toContain('_Unbekanntes-Aktenzeichen');
    expect(result.body).toContain('_Ohne-Aktenzeichen');
    expect(result.body).toContain('{{ created_year }}{{ created_month }}{{ created_day }}');
    expect(result.body).toContain('[{{ doc_pk }}]');
    expect(result.body.trimEnd().split('\n')).toHaveLength(1);
  });

  it('lehnt fehlende Eltern und Zyklen ab', async () => {
    const snapshot = await snapshotPromise;
    const node = snapshot.byCode.get('G41.1')!;
    for (const parentCode of ['G99', node.code]) {
      const byCode = new Map(snapshot.byCode);
      byCode.set(node.code, { ...node, parentCode });
      expect(() => buildPaperlessFormat({ ...snapshot, byCode })).toThrow();
    }
  });

  it('bereinigt Trennzeichen in Bezeichnungen ohne neue Hierarchieebenen', async () => {
    const snapshot = await snapshotPromise;
    const node = snapshot.byCode.get('G41.1')!;
    const byCode = new Map(snapshot.byCode);
    byCode.set(node.code, { ...node, title: 'Strom / Gas: Test' });
    const result = buildPaperlessFormat({ ...snapshot, byCode });
    expect(result.body).toContain('/G41.1 Strom - Gas- Test');
    expect(result.body).not.toContain('/G41.1 Strom / Gas');
  });
});
