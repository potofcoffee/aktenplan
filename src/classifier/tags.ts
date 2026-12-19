import type { PlanSnapshot } from '../data/types.js';
import { allowedOutputTags, aclTagFor, type DocumentTypeResolution } from './metadata.js';
import type { IdentityResolution } from './persons.js';
import type { RefundEvidence } from './refunds.js';
import type { DocumentFacts } from './types.js';

export interface TagProposal {
  readonly tags: readonly string[];
  readonly personTags: readonly string[];
  readonly aclTag: string;
  readonly aclRule: string;
  readonly warnings: readonly string[];
  readonly reviewRequired: boolean;
}

const dienstlich = 'dienstlich';
const dienstlichPruefen = 'Dienstlich – prüfen';
const steuerrelevant = 'steuerrelevant';
const handlungsbedarf = 'Handlungsbedarf';
const frist = 'Frist';
const zuordnungPruefen = 'Zuordnung prüfen';

/**
 * Leitet ausschließlich erlaubte Tags deterministisch aus validierten Fakten ab.
 * ACL-Freigabe, System- und manuelle Tags werden niemals vergeben.
 */
export function deriveTags(
  facts: DocumentFacts,
  typeResolution: DocumentTypeResolution,
  identities: IdentityResolution,
  today: string,
  snapshot: PlanSnapshot,
  additionalAllowedTags: readonly string[] = [],
  suspiciousFirm = false,
  dateUncertain = false,
  refund?: RefundEvidence | null,
  fallbackUncertain = false,
): TagProposal {
  const warnings: string[] = [];
  const proposed = new Set<string>();
  let reviewRequired = false;
  if (
    typeResolution.unknown ||
    typeResolution.ambiguous ||
    (typeResolution.canonical === snapshot.metadata.fallbackType && !typeResolution.matchedSynonym)
  ) {
    reviewRequired = true;
    warnings.push('Dokumenttyp unsicher; kanonischer Auffangtyp und fachliche Prüfung.');
  }
  if (identities.ambiguous) {
    reviewRequired = true;
    warnings.push('Personenzuordnung widersprüchlich oder unbekannt.');
  }
  if (suspiciousFirm) {
    reviewRequired = true;
    warnings.push('Korrespondent enthält einen Platzhalter; Zuordnung prüfen.');
  }
  if (dateUncertain) {
    reviewRequired = true;
    warnings.push('Dokumentdatum nicht gesichert; fachliche Prüfung erforderlich.');
  }
  if (fallbackUncertain) {
    reviewRequired = true;
    warnings.push('Fachlicher Rückfall oder unsichere Auswahl; Zuordnung prüfen.');
  }

  const contextText = [
    facts.mainConcern,
    facts.documentType,
    ...(facts.documentTypeSynonyms ?? []),
    ...(facts.secondaryInformation ?? []),
    ...(facts.additionalInformation ?? []),
  ].join(' ');
  // Ein privater Gehaltsnachweis bleibt privat, solange kein dienstlicher
  // Anlass belegt ist. „Arbeitgeber“ beschreibt nur die Zahlungsstelle.
  const privatePayroll =
    /gehaltsabrechnung|gehaltsmitteilung|lohnabrechnung|entgeltabrechnung|besoldungsmitteilung|lohnsteuerbescheinigung/iu.test(
      `${facts.documentType} ${facts.mainConcern} ${(facts.documentTypeSynonyms ?? []).join(' ')}`,
    );
  // Ein kirchlicher Buchungsbeleg führt bei kombinierten Unterlagen; Bon,
  // Zahlungsweg oder Erstattungsempfänger sind schwache Nebeninformationen.
  const leadingOfficial =
    /buchungsbeleg|buchung|kirchlich|amtlich|dienstreise|dienstauftrag|dienstlich|beruflich veranlasst|verwaltung|reisekosten/iu.test(
      `${facts.mainConcern} ${facts.documentType}`,
    );
  const explicitOfficial =
    /buchungsbeleg|kirchlich|amtlich|dienstreise|dienstauftrag|verwaltung|reisekosten/iu.test(
      contextText,
    );
  // Eine belegte private Erstattung bleibt privat, auch wenn das Formular aus
  // einer kirchlichen Stelle stammt; der Bon allein begründet keinen Berufszweck.
  const privateRefund = refund?.detected === true;
  // Historische berufliche/ehrenamtliche Unterlagen (Gottesdienst, Predigt,
  // Ökumene, Gemeindeleitung, Gremien, Veranstaltungen, Vereins-/Verbandsarbeit)
  // sind Archivgut und keine heutigen dienstlichen Vorgänge.
  const historicalContext =
    /gottesdienst|predigt|theolog|ökumen|oekumen|gemeindeleitung|gemeindebrief|gremienprotokoll|ehrenamt|vereinsarbeit|verbandsarbeit|kinder-?\s*und\s*jugendarbeit|jugendarbeit|schutzkonzept|kirchenchor|kirchengemeinde|synode|konvent|pressearbeit/iu.test(
      contextText,
    );
  if (historicalContext)
    warnings.push(
      'Historischer beruflicher oder ehrenamtlicher Kontext; kein aktueller dienstlicher Vorgang.',
    );
  if (
    !historicalContext &&
    !privateRefund &&
    (facts.privateContext === false || (privatePayroll && leadingOfficial))
  ) {
    proposed.add(dienstlich);
  } else if (!historicalContext && !privateRefund && explicitOfficial && !privatePayroll) {
    proposed.add(dienstlichPruefen);
    warnings.push('Beruflicher Bezug bei privater Archivierung; Zuordnung prüfen.');
  }
  if (facts.taxRelevant === true) proposed.add(steuerrelevant);
  const deadline = facts.dates?.deadline;
  if (deadline && today && deadline >= today) proposed.add(frist);
  const settled = /erledigt|abgeschlossen|bezahlt|erledigt am/iu.test(
    [
      facts.mainConcern,
      ...(facts.additionalInformation ?? []),
      ...(facts.secondaryInformation ?? []),
    ].join(' '),
  );
  if (facts.actionRequired === true && !settled) proposed.add(handlungsbedarf);
  if (facts.actionRequired === true && settled)
    warnings.push('Erledigungsstatus unklar; kein Handlungsbedarf vergeben.');

  for (const tag of identities.tags) proposed.add(tag);

  let aclTag: string;
  let aclRule: string;
  if (facts.jointContext === 'family' && identities.family && !identities.ambiguous) {
    aclTag = 'ACL-Familie';
    aclRule = snapshot.metadata.aclRules['familie'] ?? 'Ausdrücklich gemeinsames Familiendokument.';
  } else if (
    facts.jointContext === 'couple' &&
    identities.identities.length === 2 &&
    !identities.ambiguous
  ) {
    aclTag = 'ACL-Ehepaar';
    aclRule = snapshot.metadata.aclRules['ehepaar'] ?? 'Ausdrücklich gemeinsames Ehepaardokument.';
  } else if (identities.identities.length === 1 && !identities.ambiguous) {
    aclTag = aclTagFor(identities.identities[0]!, snapshot);
    aclRule = snapshot.metadata.aclRules['einzelperson'] ?? 'Eindeutig betroffene Person.';
  } else {
    aclTag = 'ACL-Prüfen';
    aclRule =
      snapshot.metadata.aclRules[identities.ambiguous ? 'unsicherheit' : 'sonstige_kombination'] ??
      'Zuordnung prüfen.';
  }
  if (!snapshot.metadata.aclAllowed.includes(aclTag)) {
    aclTag = 'ACL-Prüfen';
    aclRule = snapshot.metadata.aclRules['unsicherheit'] ?? 'Zuordnung prüfen.';
  }
  proposed.add(aclTag);

  if (reviewRequired) proposed.add(zuordnungPruefen);

  const allowed = new Set([...allowedOutputTags(snapshot), ...additionalAllowedTags]);
  const forbidden = new Set([
    snapshot.metadata.aclFreigabeTag,
    ...snapshot.metadata.manualOrSystemTags,
  ]);
  const tags = [...proposed].filter((tag) => allowed.has(tag) && !forbidden.has(tag));

  return {
    tags,
    personTags: [...identities.tags],
    aclTag,
    aclRule,
    warnings,
    reviewRequired,
  };
}
