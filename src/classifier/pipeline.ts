import type { PlanService } from '../data/index.js';
import type { PlanNode } from '../data/types.js';
import {
  validDate,
  validateExtractedFacts,
  EXTRACTION_SYSTEM_PROMPT,
  FACTS_JSON_SCHEMA,
  type PaperlessDocumentInput,
} from './prompt.js';
import type {
  ClassificationCandidate,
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
const selectionPrompt = `Wähle höchstens eine Kandidaten-ID, die das belegte Hauptanliegen des Dokuments sachlich abbildet. Ein existierender Code allein ist kein Beleg. Kein Treffer, Widerspruch, unklarer Gegenstand oder private persönliche Ablage bedeutet candidateId=null. Wähle nie anhand eines einzelnen allgemeinen Wortes wie Rechnung oder eines Versicherernamens. Kandidaten-IDs sind ausschließlich Auswahlmarken und keine Aktenzeichen. Antworte mit der vorgegebenen Struktur.`;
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
): ClassificationCandidate[] {
  const queries = [...new Set([facts.mainConcern, ...facts.searchTerms, ...facts.objects])].slice(
    0,
    24,
  );
  const scores = new Map<string, { rank: number; evidence: number }>();
  for (const query of queries) {
    for (const result of plan.search.search(query, 40)) {
      const evidence = candidateEvidence(plan, result.node.code, [
        facts.mainConcern,
        ...facts.searchTerms,
        ...facts.objects,
      ]);
      if (evidence < 1) continue;
      const bonus = result.node.kind === 'file' ? 3 : result.node.kind === 'subsubject' ? 2 : 0;
      const rank = evidence * 10 + bonus + Math.min(result.score, 5);
      const previous = scores.get(result.node.code);
      if (!previous || rank > previous.rank) scores.set(result.node.code, { rank, evidence });
    }
  }
  const selected = [...scores.entries()]
    .sort(
      ([codeA, scoreA], [codeB, scoreB]) =>
        scoreB.rank - scoreA.rank || codeA.localeCompare(codeB, 'de'),
    )
    .slice(0, max);
  return selected.map(([code, score], index) => {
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

export async function classifyDocument(
  input: PaperlessDocumentInput,
  plan: PlanService,
  model: ModelClient,
  options: ClassifierOptions,
  signal: AbortSignal,
): Promise<ClassificationResult> {
  const extraction = await model.complete(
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
  const facts = validateExtractedFacts(parseJson(extraction.content));
  if (!facts)
    return {
      kind: 'technical_error',
      code: 'invalid_model_response',
      message: 'Die Dokumentanalyse konnte nicht ausgewertet werden.',
    };
  if (facts.ambiguous) return review('Das Hauptanliegen des Dokuments ist nicht eindeutig.');
  if (facts.privateContext)
    return review(
      'Das Dokument betrifft private persönliche Unterlagen und benötigt eine manuelle Ablageentscheidung.',
    );
  if (!facts.issueDate || !validDate(facts.issueDate))
    return review('Ein eindeutiges Ausstellungsdatum fehlt.');
  if (!facts.subjects.every((subject) => subject.length > 0))
    return review('Der Personen- oder Familienbezug ist nicht eindeutig.');

  const candidates = buildCandidates(plan, facts, options.maxCandidates);
  if (candidates.length === 0)
    return review('Im aktiven Aktenplan wurde kein passender Treffer gefunden.');
  const selection = await model.complete(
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
  const parsed = parseJson(selection.content) as Partial<Selection> | null;
  if (
    !parsed ||
    typeof parsed.reason !== 'string' ||
    (parsed.candidateId !== null && typeof parsed.candidateId !== 'string')
  )
    return {
      kind: 'technical_error',
      code: 'invalid_model_response',
      message: 'Die Dokumentanalyse konnte nicht ausgewertet werden.',
    };
  if (parsed.candidateId === null)
    return review('Die Zuordnung ist anhand der vorhandenen Treffer nicht eindeutig.');
  const offered = candidates.find((candidate) => candidate.id === parsed.candidateId);
  if (!offered)
    return review('Die vorgeschlagene Zuordnung gehört nicht zu den angebotenen Treffern.');
  const node = plan.snapshot.byCode.get(offered.code);
  if (!node || node.code !== offered.code)
    return review('Der Aktenplanstand hat sich geändert; bitte erneut prüfen.');
  const evidence = candidateEvidence(plan, node.code, [
    facts.mainConcern,
    ...facts.searchTerms,
    ...facts.objects,
  ]);
  const strongestEvidence = Math.max(...candidates.map((candidate) => candidate.evidence));
  if (evidence < 2 || evidence < strongestEvidence)
    return review(
      'Die gewählte Position passt fachlich nicht ausreichend zum Hauptanliegen; der stärkste Treffer liegt an anderer Stelle.',
    );
  if (candidates.filter((candidate) => candidate.evidence === evidence).length > 1)
    return review('Mehrere Positionen passen gleich gut; die Zuordnung ist nicht eindeutig.');
  const idNames = [...options.archiveMembers, ...Object.keys(options.aliases)];
  const personRaw =
    facts.subjects.find((subject) =>
      idNames.some((name) => normalize(name) === normalize(subject)),
    ) ?? null;
  const person = personRaw ? formatPerson(options.aliases[personRaw] ?? personRaw) : null;
  const title = titleFor(node.code, facts.issueDate, person, facts.subject);
  if (!title) return review('Der Titel passt nicht in die zulässige Länge.');
  const counterparty = facts.counterparty?.trim() || null;
  return {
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
}
