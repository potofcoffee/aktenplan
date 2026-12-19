import type Database from 'better-sqlite3';
import type { PlanService } from '../data/index.js';
import type { PlanSnapshot } from '../data/types.js';
import type { AutoArchiveConfig } from './types.js';
import { createJob, getJobForDocument, listJobs, listStaleJobs, recordAudit } from './store.js';

/** Fachlich relevante Teile einer Position, ohne OCR-Inhalte oder Namen. */
export function codeFingerprint(code: string, snapshot: PlanSnapshot): string | null {
  const node = snapshot.byCode.get(code);
  if (!node) return null;
  return JSON.stringify({
    code: node.code,
    title: node.title,
    kind: node.kind,
    parent: node.parentCode,
    keywords: [...node.keywords].sort(),
    hint: node.classificationHint,
  });
}

export interface ReclassifyErgebnis {
  readonly geprueft: number;
  readonly vorgemerkt: number;
}

/**
 * Identifiziert gezielt Dokumente, deren fachlich relevante Position sich im
 * aktiven Snapshot geändert hat. Das gesamte Archiv wird nicht neu verarbeitet.
 */
export function enqueueReclassifications(
  database: Database.Database,
  config: AutoArchiveConfig,
  getPlan: () => PlanService | null,
): ReclassifyErgebnis {
  const plan = getPlan();
  if (!plan) return { geprueft: 0, vorgemerkt: 0 };
  const kandidaten = listStaleJobs(database, plan.snapshot.commit, config.batchGroesse * 4);
  let vorgemerkt = 0;
  for (const job of kandidaten) {
    if (!job.code) continue;
    const fingerabdruck = codeFingerprint(job.code, plan.snapshot);
    if (fingerabdruck !== null && fingerabdruck === job.codeHash) continue;
    const vorhanden = getJobForDocument(database, job.documentId, 'reklassifizierung');
    if (
      vorhanden &&
      !['abgeschlossen', 'fehlgeschlagen', 'pruefung', 'abgebrochen'].includes(vorhanden.status)
    )
      continue;
    createJob(
      database,
      {
        documentId: job.documentId,
        zweck: 'reklassifizierung',
        dryRun: config.trockenlauf,
        snapshotCommit: plan.snapshot.commit,
      },
      config.maxVersuche,
    );
    recordAudit(database, {
      actor: 'system',
      documentId: job.documentId,
      aktion: 'reklassifizierung_vorgemerkt',
      detail: `${job.code}; Snapshot ${plan.snapshot.commit.slice(0, 12)}`,
    });
    vorgemerkt += 1;
    if (vorgemerkt >= config.batchGroesse) break;
  }
  return { geprueft: kandidaten.length, vorgemerkt };
}

/**
 * Stellt nach ausdrücklicher Betreiberfreigabe ausschließlich dauerhaft
 * fehlgeschlagene Eingangsaufträge (Prüfstatus) gezielt erneut bereit.
 * Erfolgreich abgeschlossene Dokumente werden nicht pauschal erneut verarbeitet.
 */
export function enqueueFailedReclassifications(
  database: Database.Database,
  config: AutoArchiveConfig,
  getPlan: () => PlanService | null,
): ReclassifyErgebnis {
  const plan = getPlan();
  if (!plan) return { geprueft: 0, vorgemerkt: 0 };
  const kandidaten = listJobs(database, Math.max(config.batchGroesse * 4, 10), 'pruefung').filter(
    (job) => job.zweck === 'eingang',
  );
  let vorgemerkt = 0;
  for (const job of kandidaten) {
    const vorhanden = getJobForDocument(database, job.documentId, 'reklassifizierung');
    if (
      vorhanden &&
      !['abgeschlossen', 'fehlgeschlagen', 'pruefung', 'abgebrochen'].includes(vorhanden.status)
    )
      continue;
    createJob(
      database,
      {
        documentId: job.documentId,
        zweck: 'reklassifizierung',
        dryRun: config.trockenlauf,
        snapshotCommit: plan.snapshot.commit,
      },
      config.maxVersuche,
    );
    recordAudit(database, {
      actor: 'system',
      documentId: job.documentId,
      aktion: 'fehlgeschlagene_reklassifizierung_vorgemerkt',
      detail: `${job.lastError ?? job.reviewReason ?? 'pruefung'}; Snapshot ${plan.snapshot.commit.slice(0, 12)}`,
    });
    vorgemerkt += 1;
    if (vorgemerkt >= config.batchGroesse) break;
  }
  return { geprueft: kandidaten.length, vorgemerkt };
}
