import { describe, expect, it } from 'vitest';
import { createClassificationTrace } from '../../src/classifier/types.js';
import { diagnosticMarkdown, sanitizeDiagnosticTrace } from '../../src/classifier/diagnostics.js';

describe('redigierte Diagnoseexporte', () => {
  it('exportiert standardmäßig weder OCR, Prompts noch Fakten oder Personenangaben', () => {
    const trace = createClassificationTrace(
      {
        today: '2026-12-16',
        fileName: 'privat.txt',
        content: 'Geheime Personendaten',
        paperlessInstructions: 'Interne Hinweise',
      },
      'synthetic-model',
      'synthetic-commit',
    );
    trace.facts = {
      mainConcern: 'Geheime Personendaten',
      searchTerms: [],
      documentType: 'Beleg',
      language: 'de',
      direction: 'unknown',
      counterparty: null,
      subjects: ['Geheime Person'],
      issueDate: null,
      referencePeriod: null,
      subject: 'Privater Betreff',
      additionalInformation: [],
      objects: [],
      privateContext: true,
      ambiguous: false,
      events: [],
    };
    trace.selection = {
      offered: [],
      candidateId: null,
      code: null,
      reason: 'Geheime Person',
      alternativeId: null,
      ambiguous: false,
      accepted: false,
      acceptedCode: null,
      rejectionReasons: [],
      validation: null,
    };
    trace.search.queries.push('Geheimer Suchbegriff');
    trace.search.candidates.push({
      id: 'c1',
      code: 'P1.1-001',
      label: 'Geheime Person',
      path: ['P1 Familie', 'P1.1-001 Geheime Person'],
      keywords: ['Geheime Person'],
      evidence: 2,
      kind: 'file',
      searchScore: 4,
      specificityBonus: 3,
      rank: 27,
      matchedKeywords: ['Geheime Person'],
      matchedAncestorTerms: ['Geheime Person'],
      triggeredBy: ['Geheimer Suchbegriff'],
      offered: true,
      excludedReason: null,
    });
    const json = JSON.stringify(sanitizeDiagnosticTrace(trace));
    expect(json).not.toContain('Geheime');
    expect(json).not.toContain('Interne Hinweise');
    expect(json).not.toContain('privat.txt');
    expect(json).not.toContain('Geheimer Suchbegriff');
    expect(json).not.toContain('Geheime Person');
    expect(json).toContain('P1.1-001');
  });

  it('redigiert Freitexte, Suchbegriffe, Begründungen und Prüfdetails im Standardexport', () => {
    const trace = createClassificationTrace(
      { today: '2026-12-16', fileName: null, content: 'OCR', paperlessInstructions: '' },
      'synthetic-model',
      'synthetic-commit',
    );
    trace.suggestedGroups = {
      proposed: ['P1.1'],
      valid: ['P1.1'],
      invalid: [],
      rationale: 'Vertrauliche Begründung',
    };
    trace.selection = {
      offered: [],
      candidateId: 'c1',
      code: 'P1.1',
      reason: 'Vertrauliche KI-Begründung',
      alternativeId: null,
      ambiguous: false,
      accepted: true,
      acceptedCode: 'P1.1',
      rejectionReasons: [],
      validation: null,
    };
    trace.validation.push({
      id: 'plausibility',
      label: 'Fachliche Plausibilität',
      passed: true,
      detail: 'Vertrauliches Detail',
    });
    trace.search.queries.push('Vertraulicher Suchbegriff');
    const standard = JSON.stringify(sanitizeDiagnosticTrace(trace));
    expect(standard).not.toContain('Vertrauliche Begründung');
    expect(standard).not.toContain('Vertrauliche KI-Begründung');
    expect(standard).not.toContain('Vertrauliches Detail');
    expect(standard).not.toContain('Vertraulicher Suchbegriff');
    expect(standard).toContain('P1.1');
    const extended = JSON.stringify(sanitizeDiagnosticTrace(trace, { includeFacts: true }));
    expect(extended).toContain('Vertrauliche KI-Begründung');
    expect(extended).toContain('Vertrauliches Detail');
  });

  it('exportiert auch angebotene Kandidaten ohne Diagnosefelder in beiden Modi', () => {
    const trace = createClassificationTrace(
      { today: '2026-12-16', fileName: null, content: 'OCR', paperlessInstructions: '' },
      'synthetic-model',
      'synthetic-commit',
    );
    trace.selection = {
      offered: [
        {
          id: 'c1',
          code: 'P1.1',
          label: 'Synthetische Position',
          path: ['P1 Hauptgruppe', 'P1.1 Synthetische Position'],
          keywords: ['Begriff'],
          evidence: 4,
          origins: ['lexikalisch'],
        },
      ],
      candidateId: 'c1',
      code: 'P1.1',
      reason: 'Synthetische Begründung',
      alternativeId: null,
      ambiguous: false,
      accepted: true,
      acceptedCode: 'P1.1',
      rejectionReasons: [],
      validation: null,
      conflict: null,
      deviationJustification: null,
    };
    for (const includeFacts of [false, true]) {
      const data = sanitizeDiagnosticTrace(trace, { includeFacts });
      expect(data['selection']).toMatchObject({ code: 'P1.1', acceptedCode: 'P1.1' });
      expect(diagnosticMarkdown(data)).toContain('P1.1');
    }
  });

  it('nimmt Fakten nur im ausdrücklich erweiterten Export auf und rendert Markdown', () => {
    const trace = createClassificationTrace(
      { today: '2026-12-16', fileName: null, content: 'OCR', paperlessInstructions: '' },
      'synthetic-model',
      'synthetic-commit',
    );
    trace.facts = {
      mainConcern: 'Testfakt',
      searchTerms: [],
      documentType: 'Brief',
      language: 'de',
      direction: 'unknown',
      counterparty: null,
      subjects: [],
      issueDate: null,
      referencePeriod: null,
      subject: 'Betreff',
      additionalInformation: [],
      objects: [],
      privateContext: false,
      ambiguous: false,
      events: [],
    };
    const data = sanitizeDiagnosticTrace(trace, { includeFacts: true });
    expect(JSON.stringify(data)).toContain('Testfakt');
    expect(diagnosticMarkdown(data)).toContain('# Klassifikationsdiagnose');
  });
});
