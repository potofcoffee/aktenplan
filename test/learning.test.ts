import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  documentFingerprints,
  documentHmac,
  isLikelyPersonalName,
  isSpecificTerm,
  normalizeTerm,
} from '../src/learning/normalize.js';
import { LearningStore } from '../src/learning/store.js';
import type { LearningProposal, Observation } from '../src/learning/types.js';
import { automaticKeywordChanges } from '../src/learning/publisher.js';
import { buildLearningProposals } from '../src/learning/proposals.js';
import type { PlanSnapshot } from '../src/data/types.js';
import type { DocumentFacts } from '../src/classifier/types.js';
import { openDatabase } from '../src/security/database.js';
import {
  applyKeywordAdditions,
  applyKeywordRemovals,
  applyNewPosition,
  parseEditable,
  readKeywordRegister,
} from '../src/learning/yaml.js';

const directories: string[] = [];
afterEach(async () => {
  await Promise.all(
    directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

describe('Lernzentrum: Datenschutz und Normalisierung', () => {
  it('normalisiert deutsche Begriffe und verwirft Kennungen sowie allgemeine Wörter', () => {
    expect(normalizeTerm('  Straße  ')).toBe('strasse');
    expect(isSpecificTerm('stromvertrag')).toBe(true);
    expect(isSpecificTerm('rechnung')).toBe(false);
    expect(isSpecificTerm('parkinson')).toBe(false);
    expect(isSpecificTerm('hauptstrasse 12')).toBe(false);
    expect(isSpecificTerm('max mustermann')).toBe(true); // caller-supplied names are excluded separately
    expect(isLikelyPersonalName('Max Mustermann')).toBe(true);
    expect(isSpecificTerm('DE89370400440532013000')).toBe(false);
    expect(isSpecificTerm('https://example.org')).toBe(false);
  });

  it('bildet einen stabilen HMAC ohne den Text zurückzugeben', () => {
    expect(documentHmac('Text  mit   Abstand', 'synthetic-key')).toBe(
      documentHmac('text mit abstand', 'synthetic-key'),
    );
    expect(documentHmac('vertraulich', 'schluessel-a')).not.toBe(
      documentHmac('vertraulich', 'schluessel-b'),
    );
  });

  it('dedupliziert mit stabiler Quell-ID und berechnet zusätzlich den Inhalts-HMAC', () => {
    const first = documentFingerprints('OCR-Stand eins', 'paperless:42', 'synthetic-key');
    const retry = documentFingerprints('OCR-Stand zwei', 'paperless:42', 'synthetic-key');
    expect(first.documentKey).toBe(retry.documentKey);
    expect(first.contentHmac).not.toBe(retry.contentHmac);
    expect(documentFingerprints('OCR-Stand eins', null, 'synthetic-key').documentKey).toBe(
      first.contentHmac,
    );
  });
});

describe('Lernzentrum: YAML-Änderungen', () => {
  const source = `version: '0.1'\nstichwoerter:\n  Software: [I41]\n  Konto: [P31]\n`;

  it('liest bestehende Skalar-Schlüssel, sortiert Ergänzungen und erhält Mehrfachverweise', () => {
    expect([...readKeywordRegister(source)]).toEqual([
      ['Software', ['I41']],
      ['Konto', ['P31']],
    ]);
    const updated = applyKeywordAdditions(source, [
      { term: 'Konto', codes: ['P31.1', 'P31'] },
      { term: 'Änderung', codes: ['P31'] },
      { term: 'Apfel', codes: ['P31'] },
    ]);
    const entries = [...readKeywordRegister(updated)];
    expect(entries.map(([term]) => term)).toEqual(['Änderung', 'Apfel', 'Konto', 'Software']);
    expect(entries.find(([term]) => term === 'Konto')?.[1]).toEqual(['P31', 'P31.1']);
    const commented = applyKeywordAdditions(
      `version: '0.1'\nstichwoerter:\n  # Fachlich geprüfter Begriff\n  Konto: [P31] # bestehende Zuordnung\n`,
      [{ term: 'Konto', codes: ['P32'] }],
    );
    expect(commented).toContain('Fachlich geprüfter Begriff');
    expect(commented).toContain('bestehende Zuordnung');
  });

  it('entfernt nur einen Zielverweis und lehnt Aliase, Tags und ungültige YAML ab', () => {
    const updated = applyKeywordRemovals(`version: '0.1'\nstichwoerter:\n  Konto: [P31, P32]\n`, [
      { term: 'Konto', code: 'P31' },
    ]);
    expect(readKeywordRegister(updated).get('Konto')).toEqual(['P32']);
    expect(() => parseEditable('x: &x [P31]\ny: *x', 'register/stichwoerter.yaml')).toThrow(
      /Aliase und Tags/,
    );
    expect(() => parseEditable('x: !evil P31', 'register/stichwoerter.yaml')).toThrow();
    expect(() => parseEditable('x: [', 'register/stichwoerter.yaml')).toThrow();
  });

  it('fügt Sach- und Untergruppen nur mit gültigem Elternbereich und ohne Umnummerierung hinzu', () => {
    const source = `version: '0.1'\nprefix: P\ngroups:\n  P3:\n    title: Finanzen\n    subjects:\n      P31: [Bankwesen, Girokonten]\n`;
    const newSubject = applyNewPosition(
      source,
      'P3',
      'P32',
      'Zahlungsdienste',
      'aktenplaene/finanzen.yaml',
    );
    expect(newSubject).toContain('P32:');
    const newSubgroup = applyNewPosition(
      source,
      'P31',
      'P31.2',
      'Geschäftskonto',
      'aktenplaene/finanzen.yaml',
    );
    expect(newSubgroup).toContain('Girokonten');
    expect(newSubgroup).toContain('Geschäftskonto');
    expect(() =>
      applyNewPosition(source, 'P31', 'P31.4', 'Lücke', 'aktenplaene/finanzen.yaml'),
    ).toThrow(/nächste freie Untergruppe unter P31 ist P31\.2/u);
    expect(() =>
      applyNewPosition(source, 'P3', 'P42', 'Falscher Bereich', 'aktenplaene/finanzen.yaml'),
    ).toThrow(/Hauptgruppenbereich/u);
  });
});

describe('Lernzentrum: Belege', () => {
  it('zählt Wiederholungen eines Dokuments einmal und erkennt gegensätzliche AZ', async () => {
    const directory = await mkdtemp(path.join(tmpdir(), 'aktenplan-learning-'));
    directories.push(directory);
    const database = await openDatabase(directory);
    try {
      const store = new LearningStore(database, 'synthetic/repository');
      const proposal = {
        kind: 'stichwort' as const,
        term: 'stromtarif',
        normalized: 'stromtarif',
        targetCode: 'P31',
        parentCode: null,
        sources: ['fakten:abstrakt'],
        rationale: 'Im Dokument belegt.',
        byModel: true,
        inDocument: true,
        independent: true,
      };
      const [id] = store.recordProposals([proposal]);
      expect(id).toBeTruthy();
      const observation = (docKey: string, targetCode = 'P31'): Observation => ({
        repoId: 'synthetic/repository',
        term: 'stromtarif',
        termLabel: 'Stromtarif',
        targetCode,
        docKey,
        contentHmac: docKey,
        sourceId: null,
        origin: 'produktiv' as const,
        snapshotCommit: 'a'.repeat(40),
        rationale: 'Im Dokument belegt.',
        proposedByModel: true,
        documentConfirmed: true,
        independentEvidence: true,
      });
      expect(store.recordObservation(observation('document-one'))).toBe(true);
      expect(store.recordObservation(observation('document-one'))).toBe(false);
      expect(store.recordObservation(observation('document-two'))).toBe(true);
      expect(store.recordObservation(observation('document-three'))).toBe(true);
      expect(store.get(id!)?.qualifiedObservations).toBe(3);

      const other = { ...proposal, targetCode: 'P32' };
      store.recordProposals([other]);
      store.recordObservation(observation('document-four', 'P32'));
      expect(store.get(id!)?.status).toBe('konflikt');
      const competingId = store.suggestionId('stichwort', 'stromtarif', 'P32');
      expect(store.get(competingId)?.status).toBe('konflikt');
      expect(store.get(competingId)?.conflictingCodes).toContain('P31');
      store.resolveConflict(id!, 'P31', 'user-1');
      expect(store.get(id!)?.status).toBe('offen');
      expect(store.get(competingId)?.status).toBe('abgelehnt');
    } finally {
      database.close();
    }
  });

  it('wertet einen später eindeutig produktiv authentifizierten Beleg nicht als Testlauf', async () => {
    const directory = await mkdtemp(path.join(tmpdir(), 'aktenplan-learning-origin-'));
    directories.push(directory);
    const database = await openDatabase(directory);
    try {
      const store = new LearningStore(database, 'synthetic/repository');
      const proposal = {
        kind: 'stichwort' as const,
        term: 'stromtarif',
        normalized: 'stromtarif',
        targetCode: 'P31',
        parentCode: null,
        sources: ['synthetic'],
        rationale: 'Im Dokument belegt.',
        byModel: true,
        inDocument: true,
        independent: true,
      };
      const [id] = store.recordProposals([proposal]);
      const observation = {
        repoId: 'synthetic/repository',
        term: 'stromtarif',
        termLabel: 'Stromtarif',
        targetCode: 'P31',
        docKey: 'stable-source-hmac',
        contentHmac: 'content-hmac-one',
        sourceId: 'paperless:42',
        snapshotCommit: 'a'.repeat(40),
        rationale: 'Im Dokument belegt.',
        proposedByModel: true,
        documentConfirmed: true,
        independentEvidence: true,
      };
      expect(store.recordObservation({ ...observation, origin: 'unbekannt' })).toBe(true);
      expect(
        store.recordObservation({
          ...observation,
          contentHmac: 'content-hmac-two',
          origin: 'produktiv',
        }),
      ).toBe(false);
      expect(store.get(id!)?.observations).toBe(1);
      expect(store.get(id!)?.qualifiedObservations).toBe(1);
    } finally {
      database.close();
    }
  });
});

describe('Lernzentrum: Listenreihenfolge', () => {
  it('zeigt offene Vorschläge vor entschiedenen und innerhalb der Gruppen die neuesten zuerst', async () => {
    const directory = await mkdtemp(path.join(tmpdir(), 'aktenplan-learning-order-'));
    directories.push(directory);
    const database = await openDatabase(directory);
    try {
      const store = new LearningStore(database, 'synthetic/repository');
      const make = (term: string): LearningProposal => ({
        kind: 'stichwort',
        term,
        normalized: term,
        targetCode: 'P31',
        parentCode: null,
        sources: ['synthetic'],
        rationale: 'Im Dokument belegt.',
        byModel: false,
        inDocument: true,
        independent: true,
      });
      const [oldOpen] = store.recordProposals([make('alter-offener')]);
      const [decided] = store.recordProposals([make('entschieden')]);
      store.recordProposals([make('neuer-offener')]);
      const [conflict] = store.recordProposals([make('konflikt')]);
      database
        .prepare('UPDATE learning_suggestions SET created_at=? WHERE id=?')
        .run('2020-01-01T00:00:00.000Z', oldOpen!);
      database
        .prepare('UPDATE learning_suggestions SET status=?, created_at=? WHERE id=?')
        .run('angenommen', '2030-01-01T00:00:00.000Z', decided!);
      database
        .prepare('UPDATE learning_suggestions SET status=?, created_at=? WHERE id=?')
        .run('konflikt', '2021-01-01T00:00:00.000Z', conflict!);
      const terms = store.list().map((row) => row.termLabel);
      expect(terms).toEqual(['neuer-offener', 'konflikt', 'alter-offener', 'entschieden']);
    } finally {
      database.close();
    }
  });
});

describe('Lernzentrum: automatische Freigabe', () => {
  it('lässt nur konfliktfreie, spezifische und dreifach bestätigte neue Stichwörter zu', () => {
    const snapshot = {
      byCode: new Map([['P31', {}]]),
      keywords: new Map([['Konto', ['P31']]]),
    } as unknown as PlanSnapshot;
    const proposal = {
      kind: 'stichwort',
      term: 'stromtarif',
      termLabel: 'Stromtarif',
      targetCode: 'P31',
      qualifiedObservations: 3,
      conflictingCodes: [],
      blocked: false,
      status: 'offen',
    };
    expect(automaticKeywordChanges(snapshot, [proposal], 3)).toEqual([
      { kind: 'stichwort', term: 'Stromtarif', targetCode: 'P31' },
    ]);
    expect(
      automaticKeywordChanges(
        snapshot,
        [
          proposal,
          { ...proposal, term: 'rechnung', termLabel: 'Rechnung' },
          { ...proposal, term: 'software', termLabel: 'Software' },
          { ...proposal, term: 'stromvertrag', qualifiedObservations: 2 },
          { ...proposal, term: 'stromkonflikt', conflictingCodes: ['P32'] },
          { ...proposal, term: 'max mustermann', termLabel: 'Max Mustermann' },
          { ...proposal, term: 'stromtarif', status: 'konflikt' },
        ],
        3,
      ),
    ).toEqual([{ kind: 'stichwort', term: 'Stromtarif', targetCode: 'P31' }]);
  });
});

describe('Lernzentrum: unsichere Klassifikationen', () => {
  it('zeigt belegte Begriffe aus einer Review-Antwort nur als manuell zu prüfende Vorschläge', () => {
    const snapshot = {
      nodes: [],
      keywords: new Map(),
      metadata: { documentTypes: [] },
    } as unknown as PlanSnapshot;
    const facts = {
      mainConcern: '',
      searchTerms: ['Wärmepumpen-Reparatur'],
      documentType: 'Korrespondenz',
      language: 'de',
      direction: 'unknown',
      counterparty: null,
      subjects: [],
      issueDate: null,
      referencePeriod: null,
      subject: '',
      additionalInformation: [],
      objects: ['Wärmepumpen-Reparatur'],
      privateContext: false,
      ambiguous: true,
      events: [],
    } as DocumentFacts;
    const trace = {
      facts,
      selection: { offered: [{ code: 'P31' }] },
      suggestedPositions: null,
    } as unknown as Parameters<typeof buildLearningProposals>[0]['trace'];
    const proposals = buildLearningProposals({
      input: {
        today: '2026-01-01',
        fileName: null,
        content: 'Wärmepumpen-Reparatur angefragt.',
        paperlessInstructions: '',
      },
      result: { kind: 'review', code: 'classification_review_required', message: 'Unsicher.' },
      trace,
      snapshot,
      origin: 'produktiv',
      sourceId: null,
      docKey: 'synthetic-hmac',
      personNames: [],
    });
    expect(
      proposals.some(
        (proposal) =>
          proposal.kind === 'stichwort' &&
          proposal.targetCode === 'P31' &&
          proposal.inDocument &&
          !proposal.independent &&
          proposal.rationale.includes('Klassifikation unsicher'),
      ),
    ).toBe(true);
    expect(
      proposals.some(
        (proposal) =>
          proposal.kind === 'neue_position' &&
          proposal.parentCode === 'P31' &&
          proposal.targetCode === '' &&
          proposal.inDocument &&
          !proposal.independent,
      ),
    ).toBe(true);
  });
});
