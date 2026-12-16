import { describe, expect, it } from 'vitest';
import { createPlanService } from '../../src/data/index.js';
import { loadSnapshot } from '../../src/data/loader.js';
import { createAktenplanTools } from '../../src/mcp/tools.js';

const fixture = 'test/fixtures/synthetic';

describe('MCP-Fachwerkzeuge', () => {
  it('sucht Aktenzeichen und liefert nur vorhandene Datensätze', async () => {
    const plan = createPlanService(await loadSnapshot(fixture, 'abc123'));
    const result = createAktenplanTools(plan).search_aktenplan('A11');

    expect(result.treffer[0]?.aktenzeichen).toBe('A11');
    expect(result.treffer.every((hit) => plan.snapshot.byCode.has(hit.aktenzeichen))).toBe(true);
  });

  it('liefert Details und Vorfahren einer bestehenden Einzelakte', async () => {
    const plan = createPlanService(await loadSnapshot(fixture, 'abc123'));
    const tools = createAktenplanTools(plan);

    expect(tools.get_aktenzeichen('A11.1-001')).toMatchObject({
      aktenzeichen: 'A11.1-001',
      uebergeordnete: ['A1', 'A11', 'A11.1'],
    });
    expect(tools.get_aktenzeichen('Z99')).toBeNull();
  });

  it('listet Kinder und Vorfahren getrennt und stabil', async () => {
    const plan = createPlanService(await loadSnapshot(fixture, 'abc123'));
    const tools = createAktenplanTools(plan);

    expect(tools.list_children('A11').kinder.map((node) => node.aktenzeichen)).toContain('A11.1');
    expect(
      tools.get_ancestors('A11.1-001').uebergeordnete.map(({ aktenzeichen }) => aktenzeichen),
    ).toEqual(['A1', 'A11', 'A11.1']);
  });

  it('sucht Stichwörter und gibt nur ihre gültigen Ziele zurück', async () => {
    const plan = createPlanService(await loadSnapshot(fixture, 'abc123'));
    const result = createAktenplanTools(plan).search_stichwortverzeichnis('beispiel');

    expect(result.treffer[0]).toMatchObject({
      stichwort: 'Beispiel',
      aktenzeichen: ['A11', 'A11.1'],
    });
  });

  it('kennzeichnet mehrdeutige Vorschläge und erfindet keine Aktenzeichen', async () => {
    const plan = createPlanService(await loadSnapshot(fixture, 'abc123'));
    const result = createAktenplanTools(plan).suggest_aktenzeichen('A11');

    expect(result.mehrdeutig).toBe(true);
    expect(result.vorschlaege.length).toBeGreaterThan(1);
    expect(
      result.vorschlaege.every(({ aktenzeichen }) => plan.snapshot.byCode.has(aktenzeichen)),
    ).toBe(true);
  });

  it('meldet den tatsächlich geladenen Datenstand und dynamische Präfixe', async () => {
    const plan = createPlanService(await loadSnapshot(fixture, 'abc123'));
    const info = createAktenplanTools(plan).get_aktenplan_info();

    expect(info).toMatchObject({ commit: 'abc123', praefixe: ['A', 'B', 'G'] });
    expect(info.anzahlAktenzeichen).toBe(plan.snapshot.nodes.length);
  });
});
