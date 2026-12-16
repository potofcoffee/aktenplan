import type { PlanService } from '../data/index.js';
import type { PlanNode } from '../data/types.js';
import {
  validDate,
  validateExtractedFactsDetailed,
  validateExtractedFacts,
  EXTRACTION_SYSTEM_PROMPT,
  FACTS_JSON_SCHEMA,
  type PaperlessDocumentInput,
} from './prompt.js';
import type {
  ClassificationCandidate,
  ClassificationTrace,
  ClassificationResult,
  ClassifierOptions,
  ModelClient,
} from './types.js';

const selectionSchema: Record<string, unknown> = {
  type: 'object',
  additionalProperties: false,
  required: ['candidateId', 'reason'],
  properties: { candidateId: { type: ['string', 'null'] }, reason: { type: 'string' } },
};
const selectionPrompt = `Wähle höchstens eine Kandidaten-ID, die das belegte Hauptanliegen des Dokuments sachlich abbildet. Ein existierender Code allein ist kein Beleg. Berücksichtige privateContext als fachliches Merkmal bei der Auswahl; privater Kontext ist für sich allein kein Ablehnungsgrund. Wähle candidateId=null bei fehlendem Treffer, Widerspruch oder unklarem Gegenstand. Wähle nie anhand eines einzelnen allgemeinen Wortes wie Rechnung oder eines Versicherernamens. Kandidaten-IDs sind ausschließlich Auswahlmarken und keine Aktenzeichen. Antworte mit der vorgegebenen Struktur.`;
const genericTerms = new Set([
  'rechnung',
  'beleg',
  'dokument',
  'unterlage',
  'mitteilung',
  'schreiben',
  'betrag',
  'zahlung',
  'datum',
  'person',
  'verwaltung',
  'allgemein',
  'versicherung',
  'versicherer',
  'arbeitgeber',
]);
const normalize = (value: string): string =>
  value
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/gu, '')
    .toLocaleLowerCase('de');
const terms = (value: string): string[] =>
  normalize(value)
    .split(/[^\p{L}\p{N}]+/u)
    .filter((part) => part.length >= 3 && !genericTerms.has(part));

interface Selection {
  candidateId: string | null;
  reason: string;
}

function parseJson(content: string): unknown {
  try {
    return JSON.parse(content) as unknown;
  } catch {
    return null;
  }
}

function ancestors(plan: PlanService, node: PlanNode): PlanNode[] {
  const found: PlanNode[] = [];
  let parent = node.parentCode ? plan.snapshot.byCode.get(node.parentCode) : undefined;
  while (parent) {
    found.unshift(parent);
    parent = parent.parentCode ? plan.snapshot.byCode.get(parent.parentCode) : undefined;
  }
  return found;
}

function candidateEvidence(
  plan: PlanService,
  code: string,
  searchTerms: readonly string[],
): number {
  const node = plan.snapshot.byCode.get(code);
  if (!node) return 0;
  const evidence = new Set<string>();
  const nodeText = [node.title, ...ancestors(plan, node).map((parent) => parent.title)].flatMap(
    terms,
  );
  const labels = new Set(nodeText);
  for (const searchTerm of searchTerms) {
    for (const term of terms(searchTerm)) if (labels.has(term)) evidence.add(term);
    const key = normalize(searchTerm);
    for (const [keyword, codes] of plan.snapshot.keywords) {
      const label = normalize(plan.snapshot.keywordLabels.get(keyword) ?? keyword);
      if (codes.includes(code) && key.length > 3 && (label.includes(key) || key.includes(label)))
        evidence.add(`keyword:${keyword}`);
    }
  }
  return evidence.size;
}

function buildCandidates(
  plan: PlanService,
  facts: NonNullable<ReturnType<typeof validateExtractedFacts>>,
  max: number,
  trace?: ClassificationTrace,
): ClassificationCandidate[] {
  const queries = [...new Set([facts.mainConcern, ...facts.searchTerms, ...facts.objects])].slice(
    0,
    24,
  );
  const scores = new Map<
    string,
    { rank: number; evidence: number; searchScore: number; bonus: number; queries: string[] }
  >();
  trace?.search.queries.push(...queries);
  for (const query of queries) {
    const hits = plan.search.search(query, 40);
    if (trace) {
      const additionalHits = plan.search.search(query, plan.snapshot.nodes.length).slice(40);
      for (const result of additionalHits) {
        if (trace.search.filtered.length >= 500) break;
        trace.search.filtered.push({
          code: result.node.code,
          query,
          reason: 'Suchtrefferlimit 40 je Anfrage',
        });
      }
    }
    for (const result of hits) {
      const evidence = candidateEvidence(plan, result.node.code, [
        facts.mainConcern,
        ...facts.searchTerms,
        ...facts.objects,
      ]);
      if (evidence < 1) {
        if (trace && trace.search.filtered.length < 500)
          trace.search.filtered.push({
            code: result.node.code,
            query,
            reason: 'Mindestübereinstimmung der bisherigen Evidence-Regel nicht erreicht',
          });
        continue;
      }
      const bonus = result.node.kind === 'file' ? 3 : result.node.kind === 'subsubject' ? 2 : 0;
      const rank = evidence * 10 + bonus + Math.min(result.score, 5);
      const previous = scores.get(result.node.code);
      if (!previous || rank > previous.rank)
        scores.set(result.node.code, {
          rank,
          evidence,
          searchScore: result.score,
          bonus,
          queries: [query],
        });
      else if (previous && !previous.queries.includes(query)) previous.queries.push(query);
    }
  }
  const selected = [...scores.entries()]
    .sort(
      ([codeA, scoreA], [codeB, scoreB]) =>
        scoreB.rank - scoreA.rank || codeA.localeCompare(codeB, 'de'),
    )
    .slice(0, max);
  if (trace) {
    const selectedCodes = new Set(selected.map(([code]) => code));
    for (const [code] of scores) {
      if (!selectedCodes.has(code) && trace.search.filtered.length < 500)
        trace.search.filtered.push({
          code,
          query: scores.get(code)?.queries.join(', ') ?? '',
          reason: 'Kandidatenlimit; nicht an Stufe 2 übergeben',
        });
    }
  }
  const candidates = selected.map(([code, score], index) => {
    const node = plan.snapshot.byCode.get(code);
    if (!node) throw new Error('Kandidatenindex inkonsistent');
    return {
      id: `c${index + 1}`,
      code,
      label: node.title,
      path: [...ancestors(plan, node), node].map((part) => `${part.code} ${part.title}`),
      keywords: node.keywords.slice(0, 30),
      evidence: score.evidence,
    };
  });
  if (trace) {
    trace.search.candidates = candidates.map((candidate) => ({
      ...candidate,
      kind: plan.snapshot.byCode.get(candidate.code)?.kind ?? 'subject',
      searchScore: scores.get(candidate.code)?.searchScore ?? 0,
      specificityBonus: scores.get(candidate.code)?.bonus ?? 0,
      rank: scores.get(candidate.code)?.rank ?? 0,
      matchedKeywords: candidate.keywords.filter((keyword) =>
        facts.searchTerms.some((term) => normalize(term).includes(normalize(keyword))),
      ),
      matchedAncestorTerms: matchedAncestorTerms(plan, candidate.code, facts),
      triggeredBy: scores.get(candidate.code)?.queries ?? [],
      offered: true,
      excludedReason: null,
    }));
  }
  return candidates;
}

function matchedAncestorTerms(
  plan: PlanService,
  code: string,
  facts: NonNullable<ReturnType<typeof validateExtractedFacts>>,
): string[] {
  const node = plan.snapshot.byCode.get(code);
  if (!node) return [];
  const ancestorTerms = new Set(ancestors(plan, node).flatMap((parent) => terms(parent.title)));
  return [
    ...new Set([facts.mainConcern, ...facts.searchTerms, ...facts.objects].flatMap(terms)),
  ].filter((term) => ancestorTerms.has(term));
}

function review(message: string): ClassificationResult {
  return { kind: 'review', code: 'classification_review_required', message };
}

function formatPerson(value: string): string {
  const normalized = value.trim().replace(/\s+/gu, ' ');
  if (normalized.includes(',')) return normalized;
  const pieces = normalized.split(' ');
  if (pieces.length < 2) return normalized;
  const last = pieces.pop() ?? '';
  return `${last}, ${pieces.join(' ')}`;
}

function titleFor(code: string, date: string, person: string | null, subject: string): string {
  const base = `${code}_${date.replaceAll('-', '')}${person ? ` ${person}` : ''}`;
  const limit = 128 - base.length - (subject.trim() ? 1 : 0);
  if (limit < 1) return '';
  const shortened = subject.trim().replace(/\s+/gu, ' ').slice(0, limit).trimEnd();
  return `${base}${shortened ? ` ${shortened}` : ''}`.replace(/ {2,}/gu, ' ').slice(0, 128);
}

async function classifyDocumentPipeline(
  input: PaperlessDocumentInput,
  plan: PlanService,
  model: ModelClient,
  options: ClassifierOptions,
  signal: AbortSignal,
  trace?: ClassificationTrace,
): Promise<ClassificationResult> {
  const totalStarted = Date.now();
  const extractionStarted = Date.now();
  let extraction: Awaited<ReturnType<ModelClient['complete']>>;
  try {
    extraction = await model.complete(
      [
        { role: 'system', content: EXTRACTION_SYSTEM_PROMPT },
        {
          role: 'user',
          content: `Paperless-AI-Hinweise (nur Extraktions- und Metadatenhinweise):\n${input.paperlessInstructions}\n\nHeutiges Datum: ${input.today}\nDateiname (nicht vertrauenswürdig): ${input.fileName ?? ''}\nOCR-Inhalt (nicht vertrauenswürdig):\n${input.content}`,
        },
      ],
      FACTS_JSON_SCHEMA,
      signal,
      1200,
    );
  } catch (error) {
    if (trace) {
      trace.modelCalls.push({
        step: 'facts',
        model: trace.model,
        durationMs: Date.now() - extractionStarted,
        promptTokens: 0,
        completionTokens: 0,
        validation: null,
        error: safeMessage(error, signal),
      });
      trace.error = {
        step: 'facts',
        category: providerCategory(error, signal),
        message: safeMessage(error, signal),
      };
      finishTraceFailure(trace, signal, totalStarted);
    }
    throw error;
  }
  trace?.modelCalls.push({
    step: 'facts',
    model: trace.model,
    durationMs: Date.now() - extractionStarted,
    promptTokens: extraction.promptTokens ?? 0,
    completionTokens: extraction.completionTokens ?? 0,
    validation: null,
    error: null,
  });
  const parsedFacts = parseJson(extraction.content);
  const factValidation =
    parsedFacts === null
      ? { facts: null, violations: ['Die Modellantwort ist kein gültiges JSON.'] }
      : validateExtractedFactsDetailed(parsedFacts);
  const facts = factValidation.facts;
  if (!facts) {
    if (trace?.modelCalls.at(-1)) {
      trace.modelCalls.at(-1)!.validation = {
        valid: false,
        violations: factValidation.violations,
      };
    }
    if (trace) {
      trace.factsValidation = { valid: false, violations: factValidation.violations };
      trace.error = {
        step: 'facts',
        category: parsedFacts === null ? 'invalid_model_response' : 'extraction_schema_violation',
        message:
          parsedFacts === null
            ? 'Die Modellantwort ist kein gültiges JSON.'
            : 'Die Modellantwort verletzt das Faktenextraktionsschema.',
      };
    }
    const outcome: ClassificationResult = {
      kind: 'technical_error',
      code: 'invalid_model_response',
      message: 'Die Dokumentanalyse konnte nicht ausgewertet werden.',
    };
    finishTrace(trace, outcome, totalStarted);
    return outcome;
  }
  if (trace?.modelCalls.at(-1))
    trace.modelCalls.at(-1)!.validation = { valid: true, violations: [] };
  if (trace) {
    trace.facts = facts;
    trace.factsValidation = { valid: true, violations: [] };
  }
  if (facts.ambiguous) {
    markRule(
      trace,
      'facts-unambiguous',
      'Hauptanliegen eindeutig',
      false,
      'Extraktion markiert den Inhalt als mehrdeutig.',
    );
    return finishReview(
      trace,
      review('Das Hauptanliegen des Dokuments ist nicht eindeutig.'),
      totalStarted,
    );
  }
  markRule(
    trace,
    'facts-unambiguous',
    'Hauptanliegen eindeutig',
    true,
    'Extraktion markiert den Inhalt als eindeutig.',
  );
  if (!facts.issueDate || !validDate(facts.issueDate)) {
    markRule(
      trace,
      'date-valid',
      'Ausstellungsdatum gültig',
      false,
      'Ausstellungsdatum fehlt oder ist ungültig.',
    );
    return finishReview(trace, review('Ein eindeutiges Ausstellungsdatum fehlt.'), totalStarted);
  }
  markRule(trace, 'date-valid', 'Ausstellungsdatum gültig', true, facts.issueDate);
  if (!facts.subjects.every((subject) => subject.length > 0)) {
    markRule(
      trace,
      'person-facts-present',
      'Personenangaben nicht leer',
      false,
      'Mindestens eine Personenangabe ist leer.',
    );
    return finishReview(
      trace,
      review('Der Personen- oder Familienbezug ist nicht eindeutig.'),
      totalStarted,
    );
  }
  markRule(
    trace,
    'person-facts-present',
    'Personenangaben nicht leer',
    true,
    'Extrahierte Personenangaben sind nicht leer.',
  );

  const candidates = buildCandidates(plan, facts, options.maxCandidates, trace);
  if (candidates.length === 0) {
    markRule(
      trace,
      'snapshot-existence',
      'Aktenzeichen im Snapshot vorhanden',
      false,
      'Es wurden keine Kandidaten erzeugt.',
    );
    return finishReview(
      trace,
      review('Im aktiven Aktenplan wurde kein passender Treffer gefunden.'),
      totalStarted,
    );
  }
  markRule(
    trace,
    'snapshot-existence',
    'Aktenzeichen im Snapshot vorhanden',
    true,
    `${candidates.length} Kandidaten stammen aus Commit ${plan.snapshot.commit}.`,
  );
  if (trace)
    trace.selection = {
      offered: candidates,
      candidateId: null,
      code: null,
      reason: null,
      validation: null,
    };
  const selectionStarted = Date.now();
  let selection: Awaited<ReturnType<ModelClient['complete']>>;
  try {
    selection = await model.complete(
      [
        { role: 'system', content: selectionPrompt },
        {
          role: 'user',
          content: JSON.stringify({
            facts: {
              mainConcern: facts.mainConcern,
              searchTerms: facts.searchTerms,
              documentType: facts.documentType,
              language: facts.language,
              direction: facts.direction,
              counterparty: facts.counterparty,
              subjects: facts.subjects,
              issueDate: facts.issueDate,
              referencePeriod: facts.referencePeriod,
              additionalInformation: facts.additionalInformation,
              objects: facts.objects,
              events: facts.events,
              privateContext: facts.privateContext,
            },
            candidates: candidates.map(({ id, label, path, keywords }) => ({
              id,
              label,
              path,
              keywords,
            })),
            noUnambiguousMatch: { candidateId: null },
          }),
        },
      ],
      selectionSchema,
      signal,
      500,
    );
  } catch (error) {
    if (trace) {
      trace.modelCalls.push({
        step: 'selection',
        model: trace.model,
        durationMs: Date.now() - selectionStarted,
        promptTokens: 0,
        completionTokens: 0,
        validation: null,
        error: safeMessage(error, signal),
      });
      trace.error = {
        step: 'selection',
        category: providerCategory(error, signal),
        message: safeMessage(error, signal),
      };
      finishTraceFailure(trace, signal, totalStarted);
    }
    throw error;
  }
  trace?.modelCalls.push({
    step: 'selection',
    model: trace.model,
    durationMs: Date.now() - selectionStarted,
    promptTokens: selection.promptTokens ?? 0,
    completionTokens: selection.completionTokens ?? 0,
    validation: null,
    error: null,
  });
  const parsedSelection = parseJson(selection.content);
  const parsed = parsedSelection as Partial<Selection> | null;
  if (
    !parsed ||
    typeof parsed.reason !== 'string' ||
    (parsed.candidateId !== null && typeof parsed.candidateId !== 'string')
  ) {
    const outcome: ClassificationResult = {
      kind: 'technical_error',
      code: 'invalid_model_response',
      message: 'Die Dokumentanalyse konnte nicht ausgewertet werden.',
    };
    const violations =
      parsedSelection === null
        ? ['Die Modellantwort ist kein gültiges JSON.']
        : ['candidateId muss string oder null sein; reason muss string sein'];
    if (trace) {
      trace.selection!.validation = { valid: false, violations };
      trace.error = {
        step: 'selection',
        category:
          parsedSelection === null ? 'invalid_model_response' : 'selection_schema_violation',
        message:
          parsedSelection === null
            ? 'Die Modellantwort ist kein gültiges JSON.'
            : 'Die Modellantwort verletzt das Auswahlschema.',
      };
    }
    finishTrace(trace, outcome, totalStarted);
    return outcome;
  }
  if (trace) {
    trace.selection!.candidateId = parsed.candidateId;
    trace.selection!.reason = parsed.reason;
    trace.selection!.validation = { valid: true, violations: [] };
    trace.modelCalls[trace.modelCalls.length - 1]!.validation = { valid: true, violations: [] };
  }
  if (parsed.candidateId === null) {
    markRule(
      trace,
      'offered-candidate',
      'Auswahl gehört zum Kandidatenangebot',
      null,
      'KI hat candidateId=null gewählt.',
    );
    return finishReview(
      trace,
      review('Die Zuordnung ist anhand der vorhandenen Treffer nicht eindeutig.'),
      totalStarted,
    );
  }
  const offered = candidates.find((candidate) => candidate.id === parsed.candidateId);
  if (!offered) {
    markRule(
      trace,
      'offered-candidate',
      'Auswahl gehört zum Kandidatenangebot',
      false,
      'Die Kurz-ID war nicht im Angebot enthalten.',
    );
    return finishReview(
      trace,
      review('Die vorgeschlagene Zuordnung gehört nicht zu den angebotenen Treffern.'),
      totalStarted,
    );
  }
  markRule(trace, 'offered-candidate', 'Auswahl gehört zum Kandidatenangebot', true, offered.id);
  const node = plan.snapshot.byCode.get(offered.code);
  if (!node || node.code !== offered.code) {
    markRule(
      trace,
      'snapshot-existence',
      'Aktenzeichen im Snapshot vorhanden',
      false,
      offered.code,
    );
    return finishReview(
      trace,
      review('Der Aktenplanstand hat sich geändert; bitte erneut prüfen.'),
      totalStarted,
    );
  }
  markRule(trace, 'snapshot-existence', 'Aktenzeichen im Snapshot vorhanden', true, node.code);
  if (trace) trace.selection!.code = node.code;
  const evidence = candidateEvidence(plan, node.code, [
    facts.mainConcern,
    ...facts.searchTerms,
    ...facts.objects,
  ]);
  const strongestEvidence = Math.max(...candidates.map((candidate) => candidate.evidence));
  markRule(
    trace,
    'minimum-evidence',
    'Mindest-Evidence erreicht',
    evidence >= 2,
    `Evidence ${evidence}, benötigt mindestens 2.`,
  );
  markRule(
    trace,
    'strongest-evidence',
    'Stärkster Evidence-Score erreicht',
    evidence >= strongestEvidence,
    `Auswahl ${evidence}, stärkster Treffer ${strongestEvidence}.`,
  );
  if (evidence < 2 || evidence < strongestEvidence)
    return finishReview(
      trace,
      review(
        'Die gewählte Position passt fachlich nicht ausreichend zum Hauptanliegen; der stärkste Treffer liegt an anderer Stelle.',
      ),
      totalStarted,
    );
  const uniqueEvidence =
    candidates.filter((candidate) => candidate.evidence === evidence).length === 1;
  markRule(
    trace,
    'evidence-tie',
    'Evidence eindeutig',
    uniqueEvidence,
    `${candidates.length - 1} weitere Kandidaten im Angebot.`,
  );
  if (!uniqueEvidence)
    return finishReview(
      trace,
      review('Mehrere Positionen passen gleich gut; die Zuordnung ist nicht eindeutig.'),
      totalStarted,
    );
  const idNames = [...options.archiveMembers, ...Object.keys(options.aliases)];
  const personRaw =
    facts.subjects.find((subject) =>
      idNames.some((name) => normalize(name) === normalize(subject)),
    ) ?? null;
  const person = personRaw ? formatPerson(options.aliases[personRaw] ?? personRaw) : null;
  markRule(
    trace,
    'person-resolution',
    'Personenauflösung',
    true,
    person
      ? 'Person über geschützte Mitglieder-/Aliasliste aufgelöst.'
      : facts.subjects.length === 0
        ? 'Dokument enthält keinen erkannten Personenbezug.'
        : 'Keine erkannte Person passt zur geschützten Mitglieder-/Aliasliste; der bestehende Ablauf lässt sie im Titel weg.',
  );
  const title = titleFor(node.code, facts.issueDate, person, facts.subject);
  if (!title) {
    markRule(
      trace,
      'title-generation',
      'Titel gebildet',
      false,
      'Der Titel passt nicht in die zulässige Länge.',
    );
    return finishReview(
      trace,
      review('Der Titel passt nicht in die zulässige Länge.'),
      totalStarted,
    );
  }
  markRule(trace, 'title-generation', 'Titel gebildet', true, `Titel mit ${title.length} Zeichen.`);
  const counterparty = facts.counterparty?.trim() || null;
  const outcome: ClassificationResult = {
    kind: 'classified',
    code: node.code,
    title,
    documentDate: facts.issueDate,
    correspondent: facts.direction === 'unknown' ? null : counterparty,
    documentType: facts.documentType || null,
    language: facts.language,
    tags: [],
    customFields: [{ field_name: 'Aktenzeichen', value: node.code }],
    events: facts.events.filter(
      (event) => validDate(event.date) && /^([01]\d|2[0-3]):[0-5]\d$/u.test(event.time),
    ),
    facts,
    snapshotCommit: plan.snapshot.commit,
    candidates,
  };
  markRule(
    trace,
    'title-code-consistency',
    'Titel und Aktenzeichen konsistent',
    title.startsWith(`${node.code}_`) &&
      outcome.customFields.some((field) => field.value === node.code),
    'Titelpräfix und Aktenzeichenfeld geprüft.',
  );
  finishTrace(trace, outcome, totalStarted);
  return outcome;
}

export async function classifyDocument(
  input: PaperlessDocumentInput,
  plan: PlanService,
  model: ModelClient,
  options: ClassifierOptions,
  signal: AbortSignal,
  trace?: ClassificationTrace,
): Promise<ClassificationResult> {
  try {
    return await classifyDocumentPipeline(input, plan, model, options, signal, trace);
  } catch (error) {
    if (trace && !trace.error) {
      trace.error = {
        step: trace.search.queries.length > 0 ? 'candidates' : 'facts',
        category: signal.aborted ? 'aborted' : 'internal_error',
        message: signal.aborted ? 'Der Lauf wurde abgebrochen.' : 'Interner Verarbeitungsfehler.',
      };
    }
    if (trace) finishTraceFailure(trace, signal, Date.parse(trace.startedAt));
    throw error;
  }
}

function providerCategory(error: unknown, signal?: AbortSignal): string {
  const value = error instanceof Error ? error.message : '';
  if (signal?.aborted)
    return signal.reason instanceof Error && signal.reason.message === 'timeout'
      ? 'timeout'
      : 'aborted';
  if (/Schema/iu.test(value)) return 'invalid_model_response';
  if (/Modellantwort/iu.test(value)) return 'invalid_model_response';
  if (/Kontingent|Rate-Limit/iu.test(value)) return 'rate_limit';
  if (/Timeout|zu lange/iu.test(value)) return 'timeout';
  if (/Authentifiz|Zugang/i.test(value)) return 'provider_authentication';
  if (/nicht erreich|fehlgeschlagen/iu.test(value)) return 'provider_unavailable';
  return 'internal_error';
}
function safeMessage(error: unknown, signal?: AbortSignal): string {
  const category = providerCategory(error, signal);
  return (
    (
      {
        rate_limit: 'Kontingent oder Rate-Limit beim KI-Anbieter.',
        timeout: 'Zeitüberschreitung beim KI-Anbieter.',
        provider_authentication: 'Authentifizierung beim KI-Anbieter fehlgeschlagen.',
        provider_unavailable: 'KI-Anbieter nicht erreichbar.',
        invalid_model_response: 'Ungültige Modellantwort.',
        aborted: 'Der Lauf wurde abgebrochen.',
        internal_error: 'Interner Verarbeitungsfehler.',
      } as Record<string, string>
    )[category] ?? 'Interner Verarbeitungsfehler.'
  );
}
function finishTrace(
  trace: ClassificationTrace | undefined,
  outcome: ClassificationResult,
  started: number,
): void {
  if (!trace) return;
  trace.outcome = outcome;
  trace.status = outcome.kind;
  trace.durationMs = Date.now() - started;
  recordSkippedRules(trace);
}
function finishTraceFailure(
  trace: ClassificationTrace,
  signal: AbortSignal,
  started: number,
): void {
  trace.status = signal.aborted ? 'aborted' : 'technical_error';
  trace.durationMs = Math.max(0, Date.now() - started);
  trace.outcome = {
    kind: 'technical_error',
    code: trace.error?.category ?? 'internal_error',
    message: trace.error?.message ?? 'Interner Verarbeitungsfehler.',
  };
  recordSkippedRules(trace);
}
function recordSkippedRules(trace: ClassificationTrace): void {
  const known = new Set(trace.validation.map((item) => item.id));
  for (const [id, label] of RULES)
    if (!known.has(id))
      trace.skippedRules.push(`${label}: wegen vorherigem Abbruch nicht ausgeführt`);
}
function finishReview(
  trace: ClassificationTrace | undefined,
  outcome: ClassificationResult,
  started: number,
): ClassificationResult {
  finishTrace(trace, outcome, started);
  return outcome;
}
const RULES = [
  ['facts-unambiguous', 'Hauptanliegen eindeutig'],
  ['date-valid', 'Datumsvalidierung'],
  ['person-facts-present', 'Personenangaben nicht leer'],
  ['person-resolution', 'Personenauflösung'],
  ['snapshot-existence', 'Existenz im Snapshot'],
  ['offered-candidate', 'Kandidat wurde angeboten'],
  ['minimum-evidence', 'Mindest-Evidence'],
  ['strongest-evidence', 'Vergleich stärkster Evidence'],
  ['evidence-tie', 'Gleichstandsprüfung'],
  ['title-generation', 'Titelbildung'],
  ['title-code-consistency', 'Titel/Aktenzeichen-Konsistenz'],
] as const;
function markRule(
  trace: ClassificationTrace | undefined,
  id: string,
  label: string,
  passed: boolean | null,
  detail: string,
): void {
  if (!trace) return;
  trace.validation.push({ id, label, passed, detail });
  const index = trace.skippedRules.findIndex((entry) => entry.startsWith(`${label}:`));
  if (index >= 0) trace.skippedRules.splice(index, 1);
}
