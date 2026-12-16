import { describe, expect, it } from 'vitest';
import { loadSnapshot } from '../../src/data/loader.js';
import {
  buildPromptExport,
  createPromptExportSignature,
  createSignedPromptExportUrl,
  verifyPromptExportSignature,
} from '../../src/security/prompt-export.js';

const snapshotPromise = loadSnapshot('test/fixtures/synthetic', 'synthetic-commit');
const secret = 'synthetischer-geheimschluessel-fuer-prompt-tests';

describe('tokenoptimierter Klartextexport', () => {
  it('gibt alle Snapshot-Knoten eindeutig und natürlich sortiert mit normalisierten Titeln aus', async () => {
    const snapshot = await snapshotPromise;
    const result = buildPromptExport(snapshot, false);
    const lines = result.body.trimEnd().split('\n');

    expect(lines[0]).toBe('A1 Beispielhauptgruppe');
    expect(lines).toContain('A11.1-001 Synthetischer Vorgang eins');
    expect(lines).toContain('A11.1-002 Müller Straße');
    expect(lines).toContain('G4 Ämter und Öl');
    expect(lines).toContain('G41 Versorgung und Energie');
    expect(lines).toContain('G41.1 Strom');
    expect(lines).toContain('G41.2 Wasser und Abwasser');
    expect(lines).toContain('G41.3 Entsorgung');
    expect(lines).toContain('G41.1-002 Stromzähler zwei');
    expect(lines.indexOf('G41.1')).toBeLessThan(lines.indexOf('G41.1-002 Stromzähler zwei'));
    expect(lines.indexOf('G41.1-002 Stromzähler zwei')).toBeLessThan(
      lines.indexOf('G41.1-010 Stromzähler zehn'),
    );
    expect(lines).toContain('B21-001 Synthetischer Vorgang zwei');
    expect(new Set(lines.map((line) => line.split(' ', 1)[0])).size).toBe(lines.length);
    expect(result.entryCount).toBe(lines.length);
    expect(result.byteLength).toBe(Buffer.byteLength(result.body, 'utf8'));
    expect(result.body.startsWith('\uFEFF')).toBe(false);
    expect(result.body.includes('\r')).toBe(false);
    expect(result.body.endsWith('\n')).toBe(true);
    expect(result.body).not.toContain('synthetic-commit');
    expect(result.body).not.toContain('status:');
  });

  it('fügt nur zugeordnete, eindeutige und relevante Stichwörter an', async () => {
    const result = buildPromptExport(await snapshotPromise, true);
    const lines = result.body.trimEnd().split('\n');

    expect(lines).toContain('G41.1 Strom | Ölrechnung; Stromrechnung');
    expect(lines).toContain('G41.2 Wasser und Abwasser | Stromrechnung');
    expect(lines).not.toContain('G41.1 Strom | Ölrechnung; Strom; Stromrechnung; stromrechnung');
    expect(lines).not.toContain('G41.3 Entsorgung | Entsorgung');
  });

  it('signiert Endpunkt und Stichwortvariante und erzeugt zwei unterscheidbare URLs', () => {
    const plain = createPromptExportSignature(secret, false);
    const withKeywords = createPromptExportSignature(secret, true);
    const plainUrl = new URL(
      createSignedPromptExportUrl('https://aktenplan.example.org', secret, false),
    );
    const keywordUrl = new URL(
      createSignedPromptExportUrl('https://aktenplan.example.org', secret, true),
    );

    expect(plain).not.toBe(withKeywords);
    expect(verifyPromptExportSignature(plain, secret, false)).toBe(true);
    expect(verifyPromptExportSignature(plain, secret, true)).toBe(false);
    expect(verifyPromptExportSignature(withKeywords, secret, true)).toBe(true);
    expect(verifyPromptExportSignature(plain, 'anderes-geheimnis', false)).toBe(false);
    expect(plainUrl.pathname).toBe('/aktenplan.prompt.txt');
    expect(plainUrl.searchParams.has('keywords')).toBe(false);
    expect(plainUrl.searchParams.get('signature')).toBe(plain);
    expect(keywordUrl.searchParams.get('keywords')).toBe('1');
    expect(keywordUrl.searchParams.get('signature')).toBe(withKeywords);
  });
});
