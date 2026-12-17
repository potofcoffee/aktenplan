import type Database from 'better-sqlite3';
import { cancelJob, createJob, getJob, pauseJob, resumeJob } from './store.js';
import {
  FILING_STRATEGIES,
  INFORMATION_PROFILES,
  JOB_PURPOSES,
  type FilingStrategy,
  type InformationProfile,
  type JobPurpose,
} from './types.js';

export interface WriteJobInput {
  readonly quellart: 'paperless' | 'gmail' | 'imap' | 'datei' | 'manuell';
  readonly quellkennung: string;
  readonly objektkennung: string;
  readonly profil: InformationProfile;
  readonly zweck: JobPurpose;
  readonly strategie: FilingStrategy;
  readonly trockenlauf?: boolean | undefined;
  readonly freigabe?: boolean | undefined;
}

/**
 * Schreibende Auftragswerkzeuge. Sie sind nur mit dem Scope `aktenplan.verwalten`
 * und einer ausdrücklichen Freigabe erreichbar; die Identität stammt aus dem Token.
 */
// eslint-disable-next-line @typescript-eslint/explicit-function-return-type
export function createOrchestrationWriteTools(database: Database.Database, userId: string) {
  const isAdmin = (): boolean => {
    const row = database
      .prepare('SELECT is_admin FROM users WHERE id=? AND revoked_at IS NULL')
      .get(userId) as { is_admin: number } | undefined;
    return row?.is_admin === 1;
  };
  return Object.freeze({
    auftrag_anlegen(input: WriteJobInput) {
      if (
        !FILING_STRATEGIES.includes(input.strategie) ||
        !INFORMATION_PROFILES.includes(input.profil) ||
        !JOB_PURPOSES.includes(input.zweck)
      )
        return { fehler: 'Ungültige Auftragsangaben.' };
      const wantsApproval = input.freigabe === true;
      if (wantsApproval && !isAdmin())
        return { fehler: 'Nur Administratoren dürfen Änderungen an Zielsystemen freigeben.' };
      try {
        const result = createJob(database, {
          reference: {
            kind: input.quellart,
            sourceId: input.quellkennung,
            objectId: input.objektkennung,
          },
          purpose: input.zweck,
          profile: input.profil,
          strategy: input.strategie,
          dryRun: input.trockenlauf !== false,
          approvedBy: wantsApproval ? userId : null,
          requestedBy: userId,
          snapshotCommit: null,
        });
        return {
          id: result.id,
          bereitsVorhanden: !result.created,
          trockenlauf: input.trockenlauf !== false,
        };
      } catch {
        return { fehler: 'Der Auftrag konnte nicht angelegt werden.' };
      }
    },

    auftrag_pausieren(id: string) {
      return {
        geaendert: pauseJob(database, id, userId),
        status: getJob(database, id)?.status ?? null,
      };
    },

    auftrag_fortsetzen(id: string) {
      return {
        geaendert: resumeJob(database, id, userId),
        status: getJob(database, id)?.status ?? null,
      };
    },

    auftrag_abbrechen(id: string) {
      return {
        geaendert: cancelJob(database, id, userId),
        status: getJob(database, id)?.status ?? null,
      };
    },
  });
}
