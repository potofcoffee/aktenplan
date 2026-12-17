import type { PlanService } from '../../src/data/index.js';
import type { PlanNode } from '../../src/data/types.js';
import type { ClassificationProposal, InformationObject } from '../../src/orchestration/types.js';

function node(code: string, kind: PlanNode['kind'], parentCode: string | null): PlanNode {
  return {
    code,
    title: `Bezeichnung ${code}`,
    kind,
    prefix: 'P',
    parentCode,
    keywords: [],
    classificationHint: null,
  };
}

/** Minimaler Plan mit einer Gruppe, einer Sachgruppe und einer konkreten Einzelakte. */
export function fakePlan(): PlanService {
  const nodes: PlanNode[] = [
    node('P2', 'group', null),
    node('P21', 'subject', 'P2'),
    node('P21.1', 'file', 'P21'),
  ];
  return {
    snapshot: {
      commit: 'a'.repeat(40),
      nodes,
      byCode: new Map(nodes.map((entry) => [entry.code, entry])),
    },
  } as unknown as PlanService;
}

export function fakeObject(overrides: Partial<InformationObject> = {}): InformationObject {
  return {
    reference: { kind: 'manuell', sourceId: 'test', objectId: 'objekt-1' },
    profile: 'dokument',
    title: 'Beispiel.pdf',
    content: 'Ein Gehaltsbrief mit Belegen.',
    metadata: {},
    receivedAt: '2026-06-01T10:00:00.000Z',
    alreadyClassified: false,
    restricted: false,
    ...overrides,
  };
}

export function classifiedProposal(code = 'P21.1'): ClassificationProposal {
  return {
    status: 'classified',
    code,
    title: 'Gehaltsmitteilung',
    documentDate: '2026-06-01',
    tags: ['Gehaltsmitteilung'],
    customFields: [],
    documentType: 'Gehaltsmitteilung',
    language: 'de',
    correspondent: 'Beispielwerk',
    aktenzeichen: null,
    snapshotCommit: 'a'.repeat(40),
    reason: null,
    errorCode: null,
    promptTokens: 100,
    completionTokens: 50,
  };
}
