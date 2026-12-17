import { describe, expect, it } from 'vitest';
import { createPlanService } from '../../src/data/index.js';
import { loadSnapshot } from '../../src/data/loader.js';
import {
  requiresManualReview,
  safeSegment,
  validateAktenzeichen,
} from '../../src/orchestration/aktenzeichen.js';

const plan = createPlanService(await loadSnapshot('test/fixtures/classifier-v3', 'f'.repeat(40)));
const fileCode = plan.snapshot.nodes.find((node) => node.kind === 'file')?.code ?? '';
const groupCode = plan.snapshot.nodes.find((node) => node.kind === 'group')?.code ?? '';

describe('Aktenzeichenprüfung', () => {
  it('akzeptiert ausschließlichCodes des aktiven Snapshots', () => {
    expect(validateAktenzeichen(fileCode, plan).ok).toBe(true);
    expect(validateAktenzeichen('P99.99-999', plan).ok).toBe(false);
    expect(validateAktenzeichen(null, plan).ok).toBe(false);
    expect(validateAktenzeichen('  ', plan).ok).toBe(false);
    expect(validateAktenzeichen(`${fileCode}\nP2`, plan).ok).toBe(false);
  });

  it('leitet einen vollständigen Pfad aus der Hierarchie ab', () => {
    const result = validateAktenzeichen(fileCode, plan);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.path.at(0)?.code).toBeTruthy();
    expect(result.value.path.at(-1)?.code).toBe(fileCode);
    expect(result.value.folderPath).toContain(fileCode);
    expect(result.value.folderPath).not.toContain('/../');
  });

  it('verlangt für Gruppen eine manuelle Prüfung', () => {
    const result = validateAktenzeichen(groupCode, plan);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(requiresManualReview(result.value)).toBe(true);
    const file = validateAktenzeichen(fileCode, plan);
    expect(file.ok && requiresManualReview(file.value)).toBe(false);
  });

  it('bereinigt Pfadsegmente gegen Sonderzeichen', () => {
    expect(safeSegment('A/B\\C: D')).toBe('A B C D');
    expect(safeSegment('../..')).toBe('');
    expect(safeSegment('x'.repeat(200)).length).toBe(100);
  });
});
