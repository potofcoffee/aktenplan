import type Database from 'better-sqlite3';
import { getJob, listActions, listAudit, listJobs } from './store.js';

/**
 * Lesende Auftragswerkzeuge für autorisierte MCP-Clients. Änderungen erfolgen
 * ausschließlich über die passkey-geschützte Oberfläche mit CSRF-Prüfung.
 */
// Die konkrete Rückgabe wird aus den einzelnen Werkzeugfunktionen abgeleitet.
// eslint-disable-next-line @typescript-eslint/explicit-function-return-type
export function createOrchestrationTools(database: Database.Database) {
  return Object.freeze({
    liste_auftraege(limit = 20) {
      const max = Math.min(50, Math.max(1, Math.trunc(limit)));
      return {
        auftraege: listJobs(database, max).map((job) => ({
          id: job.id,
          quelle: job.reference,
          zweck: job.purpose,
          profil: job.profile,
          status: job.status,
          prioritaet: job.priority,
          trockenlauf: job.dryRun,
          versuche: job.attempts,
          fortschritt: job.progress,
          kostenSchaetzungEuro: job.costEuro,
          promptTokens: job.promptTokens,
          completionTokens: job.completionTokens,
          aktenzeichen: job.classificationCode,
          hinweis: job.reviewReason ?? job.lastError,
          erstelltAm: job.createdAt,
        })),
      };
    },

    auftrag_details(id: string) {
      const job = getJob(database, id);
      if (!job) return null;
      return {
        id: job.id,
        quelle: job.reference,
        zweck: job.purpose,
        strategie: job.strategy,
        status: job.status,
        prioritaet: job.priority,
        trockenlauf: job.dryRun,
        freigabeErteilt: job.approvedBy !== null,
        versuche: job.attempts,
        maximalVersuche: job.maxAttempts,
        aktenzeichen: job.classificationCode,
        hinweis: job.reviewReason ?? job.lastError,
        checkpoint: job.checkpoint,
        erstelltAm: job.createdAt,
        abgeschlossenAm: job.finishedAt,
        aktionen: listActions(database, job.id).map(({ seq, type, target, status }) => ({
          nr: seq,
          typ: type,
          ziel: target,
          status,
        })),
      };
    },

    auftrag_protokoll(id: string, limit = 50) {
      const max = Math.min(100, Math.max(1, Math.trunc(limit)));
      return {
        id,
        eintraege: listAudit(database, id, max).map(({ at, actor, event, detail }) => ({
          zeit: at,
          akteur: actor,
          ereignis: event,
          detail,
        })),
      };
    },
  });
}
