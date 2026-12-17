import type Database from 'better-sqlite3';
import type { AppConfig } from '../config/env.js';
import type { PlanService } from '../data/index.js';
import type { PaperlessDocumentInput } from '../classifier/prompt.js';
import { parsePersonIdentities } from '../classifier/persons.js';
import { documentFingerprints, learningSecret } from './normalize.js';
import { buildLearningProposals } from './proposals.js';
import { LearningStore } from './store.js';
import type { LearningOrigin } from './types.js';

function repositoryId(config: AppConfig): string {
  return (config.AKTENPLAN_REPOSITORY_ID || config.AKTENPLAN_REPOSITORY).toLocaleLowerCase('en');
}

/**
 * Persistiert nur abgeleitete, geprüfte Vorschläge und HMAC-Belegschlüssel.
 * Jede Speicherstörung bleibt außerhalb des Paperless-Klassifikationsergebnisses.
 */
export function collectLearning(
  database: Database.Database,
  config: AppConfig,
  plan: PlanService,
  input: PaperlessDocumentInput,
  result: Parameters<typeof buildLearningProposals>[0]['result'],
  trace: Parameters<typeof buildLearningProposals>[0]['trace'],
  metadata: { readonly documentId?: string | undefined },
): void {
  if (!config.CLASSIFIER_LEARNING_ENABLED) return;
  const repoId = repositoryId(config);
  if (!repoId) return;
  try {
    const origin: LearningOrigin = 'produktiv';
    const secret = learningSecret(config.CLASSIFIER_LEARNING_HMAC_SECRET);
    const sourceId =
      metadata.documentId && /^[A-Za-z0-9._:-]{1,120}$/u.test(metadata.documentId)
        ? metadata.documentId
        : null;
    const fingerprints = documentFingerprints(input.content, sourceId, secret);
    const store = new LearningStore(database, repoId);
    const proposals = buildLearningProposals({
      input,
      result,
      trace,
      snapshot: plan.snapshot,
      origin,
      sourceId,
      docKey: fingerprints.documentKey,
      personNames: parsePersonIdentities(config.CLASSIFIER_PERSONS).flatMap((person) => [
        person.display,
        ...person.names,
      ]),
    });
    store.recordProposals(proposals);
    for (const proposal of proposals) {
      if (proposal.kind !== 'stichwort') continue;
      store.recordObservation({
        repoId,
        term: proposal.normalized,
        termLabel: proposal.term,
        targetCode: proposal.targetCode,
        docKey: fingerprints.documentKey,
        contentHmac: fingerprints.contentHmac,
        sourceId,
        origin,
        snapshotCommit: plan.snapshot.commit,
        rationale: proposal.rationale,
        proposedByModel: proposal.byModel,
        documentConfirmed: proposal.inDocument,
        independentEvidence: proposal.independent,
      });
    }
  } catch {
    // Lernen darf niemals die Antwort des Paperless-kompatiblen Endpunkts verhindern.
  }
}
