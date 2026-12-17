import { describe, expect, it } from 'vitest';
import { planActions } from '../../src/orchestration/planning.js';
import type { PlanningContext } from '../../src/orchestration/planning.js';
import { classifiedProposal, fakeObject, fakePlan } from './support.js';

const base = (overrides: Partial<PlanningContext> = {}): PlanningContext => ({
  proposal: classifiedProposal(),
  object: fakeObject(),
  strategy: 'nur-klassifizieren',
  dryRun: true,
  approvedBy: null,
  plan: fakePlan(),
  targets: { paperless: false, datei: false, gmail: false, imap: false },
  ...overrides,
});

describe('Aktionsplanung', () => {
  it('klassifiziert ohne Zielsystemänderung', () => {
    const result = planActions(base());
    expect(result.actions).toEqual([]);
    expect(result.reviewRequired).toBe(false);
    expect(result.code).toBe('P21.1');
  });

  it('verhindert Dateiablage ohne konfiguriertes Ziel', () => {
    const result = planActions(base({ strategy: 'nur-dateiablage' }));
    expect(result.reviewRequired).toBe(true);
    expect(result.actions).toEqual([]);
  });

  it('plant eine Dateiablage nur mit Freigabe', () => {
    const result = planActions(
      base({
        strategy: 'nur-dateiablage',
        dryRun: false,
        targets: { paperless: false, datei: true, gmail: false, imap: false },
      }),
    );
    expect(result.actions).toEqual([
      { type: 'file.file', path: ['P2', 'P21', 'P21.1'], objectId: 'objekt-1' },
    ]);
    expect(result.executionBlocked).toContain('Freigabe');
    expect(
      planActions({
        ...base(),
        strategy: 'nur-dateiablage',
        dryRun: false,
        targets: { paperless: false, datei: true, gmail: false, imap: false },
        approvedBy: 'user-1',
      }).executionBlocked,
    ).toBeNull();
  });

  it('plant bei beides genau eine Aktion je Ziel', () => {
    const result = planActions(
      base({
        strategy: 'beides',
        approvedBy: 'user-1',
        targets: { paperless: true, datei: true, gmail: false, imap: false },
      }),
    );
    expect(result.actions.map((action) => action.type)).toEqual(['paperless.assign', 'file.file']);
  });

  it('überlässt unklare und erfundene Zuordnungen der manuellen Prüfung', () => {
    const review = planActions(
      base({ proposal: { ...classifiedProposal(), status: 'review', reason: 'Mehrdeutig' } }),
    );
    expect(review.reviewRequired).toBe(true);
    expect(review.actions).toEqual([]);
    const invented = planActions(base({ proposal: classifiedProposal('P99.99') }));
    expect(invented.reviewRequired).toBe(true);
    expect(invented.code).toBeNull();
  });

  it('verlangt bei Ablagestrategien eine konkrete Einzelakte', () => {
    const result = planActions(
      base({
        proposal: classifiedProposal('P2'),
        strategy: 'nur-dateiablage',
        targets: { paperless: false, datei: true, gmail: false, imap: false },
      }),
    );
    expect(result.reviewRequired).toBe(true);
  });
});
