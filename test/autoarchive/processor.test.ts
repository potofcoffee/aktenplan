import { describe, expect, it, vi } from 'vitest';
import { createAutoArchivierung } from '../../src/autoarchive/index.js';
import { processJob } from '../../src/autoarchive/processor.js';
import {
  enqueueFailedReclassifications,
  enqueueReclassifications,
} from '../../src/autoarchive/reclassify.js';
import {
  claimNext,
  createJob,
  finishJob,
  getJob,
  getJobForDocument,
  listAudit,
  listReview,
  recoverAutoArchive,
  savePhase,
} from '../../src/autoarchive/store.js';
import {
  classifyFehler,
  classifyFertig,
  classifiedResult,
  fakeDocument,
  FakePaperless,
  testConfig,
  testData,
  testPlan,
  type FakeDoc,
} from './support.js';
import type { AppConfig } from '../../src/config/env.js';
import type { ProcessorDependencies } from '../../src/autoarchive/processor.js';

interface Setup {
  readonly database: ReturnType<typeof testData>;
  readonly fake: FakePaperless;
  readonly job: NonNullable<ReturnType<typeof claimNext>>;
  readonly dependencies: ProcessorDependencies;
}

function setup(
  options: {
    readonly document?: Partial<FakeDoc>;
    readonly zweck?: 'eingang' | 'test' | 'reklassifizierung';
    readonly trockenlauf?: boolean;
    readonly selbstKlassifizieren?: boolean;
    readonly config?: ReturnType<typeof testConfig>;
    readonly classify?: ProcessorDependencies['classify'];
  } = {},
): Setup {
  const database = testData();
  const fake = new FakePaperless([fakeDocument(options.document)]);
  const job = createJob(
    database,
    {
      documentId: 1,
      zweck: options.zweck ?? 'eingang',
      dryRun: options.trockenlauf ?? false,
    },
    3,
  );
  const claimed = claimNext(database, new Date('2026-12-18T12:00:00Z')) ?? job;
  const config =
    options.config ??
    testConfig({
      selbstKlassifizieren: options.selbstKlassifizieren ?? true,
      trockenlauf: options.trockenlauf ?? false,
    });
  const dependencies: ProcessorDependencies = {
    database,
    config,
    getPlan: () => testPlan(),
    client: fake.client(),
    classify: options.classify ?? classifyFertig(),
  };
  return { database, fake, job: claimed, dependencies };
}

describe('Vollautomatischer Abschluss', () => {
  it('führt neue Dokumente bis zum gesicherten Erfolgsmarker', async () => {
    const { database, fake, job, dependencies } = setup();
    const result = await processJob(job, dependencies);
    expect(result.status).toBe('abgeschlossen');
    expect(result.code).toBe('P21.1');
    const document = fake.docs.get(1)!;
    expect(document.tags).toContain('AI-Verarbeitet');
    expect(document.tags).not.toContain('Inbox');
    expect(document.customFields['Aktenzeichen']).toBe('P21.1');
    expect(document.title).toBe('P21.1_20260601 Mustermann, Hans Befund');
    expect(document.owner).toBe(7);
    expect(document.permissions).toEqual([{ user: 7, permission: 1 }]);
    expect(getJob(database, job.id)?.status).toBe('abgeschlossen');
    expect(listAudit(database, 1).some((entry) => entry.aktion === 'abgeschlossen')).toBe(true);
    const metadataPatch = fake.patches.find((patch) => {
      const value: unknown = patch.patch;
      return typeof value === 'object' && value !== null && 'customFields' in value;
    });
    expect(metadataPatch).toBeDefined();
  });

  it('verhindert einen Erfolgsmarker bei fehlgeschlagenem Readback', async () => {
    const { fake, job, dependencies } = setup();
    vi.spyOn(fake, 'readback').mockResolvedValue({ ok: false, fehler: ['aktenzeichen'] });
    const result = await processJob(job, dependencies);
    expect(result.status).toBe('fehlgeschlagen');
    expect(result.wiederholen).toBe(true);
    expect(fake.docs.get(1)!.tags).not.toContain('AI-Verarbeitet');
    expect(fake.docs.get(1)!.tags).toContain('Inbox');
  });

  it('behält bei ACL-Unsicherheit den restriktiven Auffangpfad', async () => {
    const { fake, job, dependencies } = setup({
      classify: classifyFertig(
        classifiedResult({ aclTag: 'ACL-Prüfen', tags: ['ACL-Prüfen'], warnings: ['unsicher'] }),
      ),
    });
    const result = await processJob(job, dependencies);
    expect(result.status).toBe('abgeschlossen');
    const document = fake.docs.get(1)!;
    expect(document.owner).toBeNull();
    expect(document.tags).toContain('ACL-Prüfen');
    expect(document.tags).toContain('Zuordnung prüfen');
    expect(document.tags).toContain('AI-Verarbeitet');
    expect(document.tags).not.toContain('ACL-Freigabe');
  });

  it('verändert bei Reklassifizierung keine fremden Eigentumsrechte', async () => {
    const { fake, job, dependencies } = setup({
      document: { owner: 42, tags: ['Inbox', 'AI-Verarbeitet'] },
      zweck: 'reklassifizierung',
    });
    await processJob(job, dependencies);
    expect(fake.docs.get(1)!.owner).toBe(42);
    expect(fake.docs.get(1)!.permissions).toEqual([]);
  });

  it('zieht temporären AI-Test-Zugriff nach Abschluss zuverlässig ein', async () => {
    const { fake, job, dependencies } = setup({ zweck: 'test' });
    const result = await processJob(job, dependencies);
    expect(result.status).toBe('abgeschlossen');
    expect(
      fake.patches.some((patch) =>
        (patch.patch as { permissions?: readonly { group?: number }[] }).permissions?.some(
          (entry) => entry.group === 99,
        ),
      ),
    ).toBe(true);
    expect(fake.docs.get(1)!.permissions.some((entry) => entry.group === 99)).toBe(false);
  });

  it('führt technische Fehler begrenzt wiederholbar fort', async () => {
    const { database, job, dependencies } = setup({ classify: classifyFehler('fetch failed') });
    const result = await processJob(job, dependencies);
    expect(result.status).toBe('fehlgeschlagen');
    expect(result.grund).toBe('netzwerk');
    expect(getJob(database, job.id)?.nextAttemptAt).not.toBeNull();
  });

  it('markiert unleserliche Dokumente dauerhaft und ohne Endlosschleife', async () => {
    const { database, fake, job, dependencies } = setup({ document: { content: '  ' } });
    const result = await processJob(job, dependencies);
    expect(result.status).toBe('pruefung');
    expect(result.grund).toBe('unleserlich');
    expect(fake.docs.get(1)!.tags).toContain('Inbox');
    expect(listReview(database).some((entry) => entry.grund === 'unleserlich')).toBe(true);
  });

  it('verändert im Trockenlauf keine Zielsysteme', async () => {
    const { fake, job, dependencies } = setup({ trockenlauf: true });
    const result = await processJob(job, dependencies);
    expect(result.status).toBe('abgeschlossen');
    expect(fake.patches).toHaveLength(0);
    expect(fake.docs.get(1)!.tags).toContain('Inbox');
    expect(fake.docs.get(1)!.tags).not.toContain('AI-Verarbeitet');
  });

  it(' wartet in der Paperless-AI-Betriebsart auf die eingebaute Verarbeitung', async () => {
    const { job, dependencies } = setup({
      document: { customFields: {}, title: '' },
      selbstKlassifizieren: false,
    });
    const result = await processJob(job, dependencies);
    expect(result.grund).toBe('paperless_ai_ausstehend');
    expect(result.wiederholen).toBe(true);
  });

  it('gibt in der Paperless-AI-Betriebsart keine Rechte allein auf den Modellvorschlag frei', async () => {
    const { fake, job, dependencies } = setup({
      document: {
        tags: ['Inbox', 'ACL-Person-1'],
        customFields: { Aktenzeichen: 'P21.1' },
        title: 'Von Paperless-AI geschrieben',
      },
      selbstKlassifizieren: false,
    });
    await processJob(job, dependencies);
    expect(fake.docs.get(1)!.owner).toBeNull();
    expect(fake.docs.get(1)!.permissions).toEqual([]);
  });
});

describe('Neustart und Reklassifizierung', () => {
  it('nimmt unterbrochene Aufträge wieder auf', () => {
    const database = testData();
    const job = createJob(database, { documentId: 3, zweck: 'eingang', dryRun: false }, 3);
    claimNext(database, new Date());
    expect(getJob(database, job.id)?.status).toBe('in_arbeit');
    expect(recoverAutoArchive(database)).toBe(1);
    expect(getJob(database, job.id)?.status).toBe('offen');
  });

  it('erkennt gezielt nur vom Aktenplanwechsel betroffene Dokumente', () => {
    const database = testData();
    const job = createJob(database, { documentId: 3, zweck: 'eingang', dryRun: false }, 3);
    finishJob(database, job.id, 'abgeschlossen', { code: 'P21.1' });
    savePhase(database, job.id, {
      phase: 'abgeschlossen',
      snapshotCommit: 'alt',
      codeHash: 'veraltet',
    });
    const config = testConfig();
    const ergebnis = enqueueReclassifications(database, config, () => testPlan('neu'));
    expect(ergebnis.vorgemerkt).toBe(1);
    expect(getJob(database, job.id)?.zweck).toBe('eingang');
    const wiederholt = enqueueReclassifications(database, config, () => testPlan('neu'));
    expect(wiederholt.vorgemerkt).toBe(0);
  });

  it('merkt nach Freigabe nur fehlgeschlagene Dokumente erneut zur Reklassifizierung vor', () => {
    const database = testData();
    const fehlgeschlagen = createJob(
      database,
      { documentId: 1, zweck: 'eingang', dryRun: false },
      3,
    );
    finishJob(database, fehlgeschlagen.id, 'pruefung', { fehler: 'unleserlich' });
    const erfolgreich = createJob(database, { documentId: 2, zweck: 'eingang', dryRun: false }, 3);
    finishJob(database, erfolgreich.id, 'abgeschlossen', { code: 'P21.1' });
    const ergebnis = enqueueFailedReclassifications(database, testConfig(), () => testPlan());
    expect(ergebnis.vorgemerkt).toBe(1);
    expect(getJobForDocument(database, 1, 'reklassifizierung')?.status).toBe('offen');
    expect(getJobForDocument(database, 2, 'reklassifizierung')).toBeNull();
  });

  it('erzeugt die Autoarchivierung nur bei ausdrücklicher Aktivierung', () => {
    const database = testData();
    const basis = {
      AUTOARCHIVE_ENABLED: false,
      AUTOARCHIVE_PAPERLESS_URL: 'https://paperless.example.test',
      AUTOARCHIVE_PAPERLESS_TOKEN: 'token',
    } as unknown as AppConfig;
    expect(createAutoArchivierung(basis, database, () => testPlan())).toBeNull();
  });
});
