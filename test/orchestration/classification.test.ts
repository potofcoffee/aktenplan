import { beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  ClassificationResult,
  ClassifierOptions,
  ModelClient,
} from '../../src/classifier/types.js';
import {
  classifyInformationObject,
  type ClassificationServiceOptions,
} from '../../src/orchestration/classification.js';
import { fakeObject, fakePlan } from './support.js';

const classifyMock = vi.hoisted(() => vi.fn());
vi.mock('../../src/classifier/pipeline.js', () => ({ classifyDocument: classifyMock }));

const options: ClassificationServiceOptions = {
  getPlan: () => fakePlan(),
  model: { usage: () => ({ promptTokens: 10, completionTokens: 5 }) } as ModelClient,
  classifierOptions: { maxCandidates: 12 } as ClassifierOptions,
};

const result: ClassificationResult = {
  kind: 'classified',
  code: 'P21.1',
  title: 'Gehaltsmitteilung',
  documentDate: '2026-06-01',
  dateUncertain: false,
  dateReviewReason: null,
  correspondent: null,
  documentType: 'Gehaltsmitteilung',
  language: 'de',
  tags: [],
  customFields: [],
  events: [],
  facts: {} as never,
  snapshotCommit: 'a'.repeat(40),
  candidates: [],
};

beforeEach(() => {
  classifyMock.mockReset();
  classifyMock.mockResolvedValue(result);
});

describe('Quellenunabhängige Klassifikation', () => {
  it('überspringt bereits klassifizierte Objekte ohne KI-Aufruf', async () => {
    const proposal = await classifyInformationObject(
      fakeObject({ alreadyClassified: true }),
      options,
      '2026-06-01',
      new AbortController().signal,
    );
    expect(proposal.status).toBe('skip');
    expect(classifyMock).not.toHaveBeenCalled();
  });

  it('übernimmt nur geprüfte Aktenzeichen aus dem Snapshot', async () => {
    const proposal = await classifyInformationObject(
      fakeObject(),
      options,
      '2026-06-01',
      new AbortController().signal,
    );
    expect(proposal.status).toBe('classified');
    expect(proposal.code).toBe('P21.1');
    expect(proposal.aktenzeichen?.folderPath).toContain('P21.1');
  });

  it('gibt erfundene Codes und unklare Fälle zur Prüfung zurück', async () => {
    classifyMock.mockResolvedValueOnce({ ...result, code: 'FANTASIE.99' });
    const invented = await classifyInformationObject(
      fakeObject(),
      options,
      '2026-06-01',
      new AbortController().signal,
    );
    expect(invented.status).toBe('review');
    expect(invented.code).toBeNull();
    classifyMock.mockResolvedValueOnce({
      kind: 'review',
      code: 'classification_review_required',
      message: 'Mehrdeutig',
    });
    expect(
      (
        await classifyInformationObject(
          fakeObject(),
          options,
          '2026-06-01',
          new AbortController().signal,
        )
      ).status,
    ).toBe('review');
  });

  it('meldet technische Fehler ohne interne Details', async () => {
    classifyMock.mockRejectedValueOnce(new Error('vertraulicher API-Schlüssel'));
    const proposal = await classifyInformationObject(
      fakeObject(),
      options,
      '2026-06-01',
      new AbortController().signal,
    );
    expect(proposal.status).toBe('error');
    expect(proposal.errorCode).toBe('classification_failed');
    expect(proposal.reason).not.toContain('vertraulich');
  });

  it('meldet einen fehlenden Datenstand', async () => {
    const proposal = await classifyInformationObject(
      fakeObject(),
      { ...options, getPlan: () => null },
      '2026-06-01',
      new AbortController().signal,
    );
    expect(proposal.status).toBe('error');
    expect(proposal.errorCode).toBe('plan_unavailable');
  });
});
