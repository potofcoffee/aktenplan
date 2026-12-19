import type Database from 'better-sqlite3';
import type { PlanService } from '../data/index.js';
import type { PaperlessDocumentInput } from '../classifier/prompt.js';
import {
  createClassificationTrace,
  type ClassificationResult,
  type ClassificationTrace,
} from '../classifier/types.js';
import type {
  AutoArchiveConfig,
  AutoArchiveFehler,
  AutoArchiveJob,
  AclEntscheidung,
  DokumentPatch,
  PaperlessDokument,
  VerarbeitungsErgebnis,
} from './types.js';
import type { AutoKlassifikation, PolicyKontext } from './types.js';
import {
  abschlussBereit,
  classificationFromPaperless,
  classificationFromResult,
  decideAcl,
  mergeMetadata,
  wiederholung,
} from './policy.js';
import type { PaperlessClient } from './paperless-client.js';
import { codeFingerprint } from './reclassify.js';
import { addReview, finishJob, recordAudit, savePhase, scheduleRetry } from './store.js';

/** Klassifikationskern; wird zum Testen injiziert. */
export type ClassifyFn = (
  input: PaperlessDocumentInput,
  signal: AbortSignal,
  trace: ClassificationTrace,
) => Promise<ClassificationResult>;

export interface ProcessorDependencies {
  readonly database: Database.Database;
  readonly config: AutoArchiveConfig;
  readonly getPlan: () => PlanService | null;
  readonly client: PaperlessClient;
  readonly classify: ClassifyFn;
  readonly actor?: string;
  readonly now?: () => Date;
}

function permissionKey(user?: number, group?: number): string {
  return `u${user ?? ''}:g${group ?? ''}`;
}

/**
 * Führt neue Rechte mit bestehenden zusammen. Bei Reklassifizierung bleiben
 * fremde, legitime Rechte erhalten; sonst ersetzt die Zuordnung den Satz.
 */
function buildPermissions(
  document: PaperlessDokument,
  acl: AclEntscheidung,
): { readonly user?: number; readonly group?: number; readonly permission: number }[] {
  const result = new Map<
    string,
    { readonly user?: number; readonly group?: number; readonly permission: number }
  >();
  if (!acl.ersetzen) {
    for (const entry of document.permissions) {
      if (entry.user === null && entry.group === null) continue;
      if (entry.user === undefined && entry.group === undefined) continue;
      result.set(permissionKey(entry.user ?? undefined, entry.group ?? undefined), {
        ...(entry.user != null ? { user: entry.user } : {}),
        ...(entry.group != null ? { group: entry.group } : {}),
        permission: entry.permission,
      });
    }
  }
  for (const user of acl.users)
    result.set(permissionKey(user.userId), { user: user.userId, permission: user.permission });
  for (const group of [...acl.groups, ...acl.temporaer])
    result.set(permissionKey(undefined, group.groupId), {
      group: group.groupId,
      permission: group.permission,
    });
  return [...result.values()];
}

function fehlerAus(error: unknown): AutoArchiveFehler {
  const message = error instanceof Error ? error.message : '';
  if (/404/u.test(message)) return 'dokument_nicht_gefunden';
  if (/fetch failed|network|ECONN|ENOTFOUND|EAI_AGAIN/iu.test(message)) return 'netzwerk';
  if (/timeout|aborted|zeitüberschreitung/iu.test(message)) return 'zeitueberschreitung';
  if (/txt\/|text nicht verfügbar/iu.test(message)) return 'text_nicht_verfuegbar';
  return 'paperless_fehler';
}

function scheitern(
  dependencies: ProcessorDependencies,
  job: AutoArchiveJob,
  fehler: AutoArchiveFehler,
): VerarbeitungsErgebnis {
  const { database, config } = dependencies;
  const now = dependencies.now?.() ?? new Date();
  const versuch = wiederholung(fehler, job.attempts, job.maxAttempts, config.backoffSekunden);
  if (versuch.retry) {
    scheduleRetry(database, job.id, fehler, versuch.delayMs, now);
    recordAudit(database, {
      actor: dependencies.actor ?? 'system',
      documentId: job.documentId,
      aktion: 'fehler_wiederholt',
      detail: `${fehler}; nächster Versuch nach ${Math.round(versuch.delayMs / 1000)}s`,
    });
    return {
      jobId: job.id,
      status: 'fehlgeschlagen',
      code: null,
      grund: fehler,
      wiederholen: true,
    };
  }
  finishJob(database, job.id, 'pruefung', { fehler });
  addReview(database, job.documentId, job.id, fehler);
  recordAudit(database, {
    actor: dependencies.actor ?? 'system',
    documentId: job.documentId,
    aktion: 'dauerhafter_fehler',
    detail: fehler,
  });
  return { jobId: job.id, status: 'pruefung', code: null, grund: fehler, wiederholen: false };
}

async function markiereReviewTag(
  dependencies: ProcessorDependencies,
  documentId: number,
  tags: readonly string[],
): Promise<void> {
  if (dependencies.config.trockenlauf || tags.length === 0) return;
  try {
    for (const tag of tags) await dependencies.client.ensureTag(tag);
    await dependencies.client.applyPatch(documentId, { tagsAdd: tags });
  } catch {
    // Der Review-Eintrag in der Datenbank bleibt maßgeblich.
  }
}

/**
 * Ein Auftrag läuft in Phasen; jede Phase ist für sich idempotent. Vor dem
 * Abschluss werden Metadaten und Rechte per Readback verifiziert.
 */
export async function processJob(
  job: AutoArchiveJob,
  dependencies: ProcessorDependencies,
): Promise<VerarbeitungsErgebnis> {
  const { database, config, client } = dependencies;
  const plan = dependencies.getPlan();
  if (!plan) return scheitern(dependencies, job, 'klassifikation_technisch');
  const kontext: PolicyKontext = {
    snapshot: plan.snapshot,
    config,
    zweck: job.zweck,
    trockenlauf: job.dryRun,
  };

  try {
    savePhase(database, job.id, { phase: 'dokument_lesen' });
    const document = await client.getDocument(job.documentId);
    savePhase(database, job.id, { phase: 'dokument_gelesen' });

    // Bereits abgeschlossene Dokumente werden ohne erneute KI-Anfrage erkannt.
    if (job.zweck === 'eingang' && document.tagNames.includes(config.successTag)) {
      finishJob(database, job.id, 'abgeschlossen', { code: job.code });
      recordAudit(database, {
        actor: dependencies.actor ?? 'system',
        documentId: job.documentId,
        aktion: 'bereits_verarbeitet',
        detail: 'Erfolgsmarker vorhanden',
      });
      return {
        jobId: job.id,
        status: 'abgeschlossen',
        code: job.code,
        grund: null,
        wiederholen: false,
      };
    }

    let klassifikation: AutoKlassifikation;
    let promptTokens = 0;
    let completionTokens = 0;
    if (config.selbstKlassifizieren) {
      const text = await client.documentText(job.documentId);
      if (!text.trim()) {
        return scheitern(dependencies, job, 'unleserlich');
      }
      const today = (dependencies.now?.() ?? new Date()).toISOString().slice(0, 10);
      const input: PaperlessDocumentInput = {
        today,
        fileName: document.originalFileName ?? '',
        content: text,
        paperlessInstructions: '',
      };
      const trace = createClassificationTrace(input, 'aktenplan-classifier', plan.snapshot.commit);
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(new Error('timeout')), 60_000);
      let result: ClassificationResult;
      try {
        result = await dependencies.classify(input, controller.signal, trace);
      } finally {
        clearTimeout(timeout);
      }
      for (const call of trace.modelCalls) {
        promptTokens += call.promptTokens;
        completionTokens += call.completionTokens;
      }
      if (result.kind === 'technical_error') {
        savePhase(database, job.id, { phase: 'klassifikation', promptTokens, completionTokens });
        return scheitern(dependencies, job, 'klassifikation_technisch');
      }
      if (result.kind === 'review' && result.reasonCode === 'ocr_unreadable') {
        savePhase(database, job.id, { phase: 'klassifikation', promptTokens, completionTokens });
        return scheitern(dependencies, job, 'unleserlich');
      }
      klassifikation = classificationFromResult(result, trace, kontext);
    } else {
      const codeFeld = document.customFields[config.aktenzeichenFeld];
      if (!document.title.trim() || typeof codeFeld !== 'string' || !codeFeld.trim()) {
        // Die eingebaute Paperless-AI-Verarbeitung hat noch nicht geschrieben.
        return scheitern(dependencies, job, 'paperless_ai_ausstehend');
      }
      klassifikation = classificationFromPaperless(document, kontext);
    }

    savePhase(database, job.id, {
      phase: 'klassifiziert',
      status: 'klassifiziert',
      code: klassifikation.code,
      codeHash: klassifikation.code ? codeFingerprint(klassifikation.code, plan.snapshot) : null,
      snapshotCommit: klassifikation.snapshotCommit || plan.snapshot.commit,
      promptTokens,
      completionTokens,
    });

    const metadata = mergeMetadata(klassifikation, document, kontext, job.ownedTags);
    const patch: DokumentPatch = {
      ...(metadata.title !== undefined ? { title: metadata.title } : {}),
      ...(metadata.documentDate !== undefined ? { documentDate: metadata.documentDate } : {}),
      tagsAdd: metadata.tagsAdd,
      tagsRemove: metadata.tagsRemove,
      customFields: metadata.customFields,
    };
    if (!job.dryRun) await client.applyPatch(job.documentId, patch);
    savePhase(database, job.id, { phase: 'metadaten', status: 'metadaten' });

    let readbackOk = true;
    if (!job.dryRun) {
      const readback = await client.readback(job.documentId, {
        ...(metadata.title !== undefined ? { title: metadata.title } : {}),
        ...(metadata.documentDate !== undefined ? { documentDate: metadata.documentDate } : {}),
        tagsAdd: metadata.tagsAdd,
        tagsRemove: metadata.tagsRemove,
        customFields: metadata.customFields,
      });
      readbackOk = readback.ok;
      if (!readbackOk) {
        savePhase(database, job.id, { phase: 'metadaten', readbackOk: false });
        return scheitern(dependencies, job, 'metadaten_teilfehler');
      }
    }

    const acl = decideAcl(
      klassifikation,
      document,
      kontext,
      job.dryRun ? false : readbackOk,
      job.zweck === 'test',
    );
    const permissions = buildPermissions(document, acl);
    if (!job.dryRun && acl.entscheidung !== 'ausstehend') {
      if (
        acl.entscheidung === 'freigabe' ||
        acl.addTags.length ||
        acl.removeTags.length ||
        acl.temporaer.length
      ) {
        for (const tag of acl.addTags) await client.ensureTag(tag);
        await client.applyPatch(job.documentId, {
          ...(acl.owner !== undefined && acl.entscheidung === 'freigabe'
            ? { owner: acl.owner }
            : {}),
          ...(acl.entscheidung === 'freigabe' || acl.temporaer.length ? { permissions } : {}),
          tagsAdd: acl.addTags,
          tagsRemove: acl.removeTags,
        });
        const aclReadback = await client.readback(job.documentId, {
          ...(acl.entscheidung === 'freigabe' && acl.owner !== undefined
            ? { owner: acl.owner }
            : {}),
          ...(acl.entscheidung === 'freigabe' ? { permissions } : {}),
          tagsAdd: acl.addTags,
          tagsRemove: acl.removeTags,
        });
        if (!aclReadback.ok) return scheitern(dependencies, job, 'readback_fehlgeschlagen');
      }
    }
    savePhase(database, job.id, {
      phase: 'acl',
      status: 'acl',
      aclTag: klassifikation.aclTag,
      aclDecision: acl.entscheidung,
      readbackOk,
      ownedTags: [...new Set([...job.ownedTags, ...metadata.tagsAdd, ...acl.addTags])],
    });

    const bereit = abschlussBereit({
      metadataComplete: metadata.complete,
      readbackOk,
      acl,
      fehler: klassifikation.code === null ? 'fachlich_unsicher' : null,
      trockenlauf: job.dryRun,
    });
    if (!bereit) {
      if (job.dryRun) {
        finishJob(database, job.id, 'abgeschlossen', { code: klassifikation.code });
        recordAudit(database, {
          actor: dependencies.actor ?? 'system',
          documentId: job.documentId,
          aktion: 'trockenlauf',
          detail: klassifikation.code ? 'AZ belegt' : 'kein belastbares AZ',
        });
        return {
          jobId: job.id,
          status: 'abgeschlossen',
          code: klassifikation.code,
          grund: null,
          wiederholen: false,
        };
      }
      return scheitern(
        dependencies,
        job,
        klassifikation.code === null ? 'fachlich_unsicher' : 'readback_fehlgeschlagen',
      );
    }

    // Temporärer AI-Test-Zugriff wird vor dem Erfolgsmarker zuverlässig entzogen.
    if ((job.tempAccess || acl.temporaer.length > 0) && config.testGruppe > 0) {
      await client.applyPatch(job.documentId, {
        permissions: permissions.filter(
          (entry) => entry.group === undefined || entry.group !== config.testGruppe,
        ),
      });
      const entzogen = await client.getDocument(job.documentId);
      if (entzogen.permissions.some((entry) => entry.group === config.testGruppe))
        return scheitern(dependencies, job, 'readback_fehlgeschlagen');
    }
    await client.ensureTag(config.successTag);
    await client.applyPatch(job.documentId, {
      tagsAdd: [config.successTag],
      tagsRemove: [config.triggerTag],
    });
    const abschluss = await client.readback(job.documentId, {
      tagsAdd: [config.successTag],
      tagsRemove: [config.triggerTag],
    });
    if (!abschluss.ok) return scheitern(dependencies, job, 'readback_fehlgeschlagen');

    finishJob(database, job.id, 'abgeschlossen', { code: klassifikation.code });
    if (klassifikation.fachlichUnsicher) {
      addReview(database, job.documentId, job.id, 'fachlich_unsicher');
      await markiereReviewTag(dependencies, job.documentId, [config.reviewTag]);
    }
    recordAudit(database, {
      actor: dependencies.actor ?? 'system',
      documentId: job.documentId,
      aktion: 'abgeschlossen',
      detail: `${klassifikation.code ?? 'kein AZ'}; ACL ${acl.entscheidung}`,
    });
    return {
      jobId: job.id,
      status: 'abgeschlossen',
      code: klassifikation.code,
      grund: null,
      wiederholen: false,
    };
  } catch (error) {
    return scheitern(dependencies, job, fehlerAus(error));
  }
}
