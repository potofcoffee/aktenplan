interface Candidate {
  id: string;
  code: string;
  label: string;
  path: string[];
  kind?: string;
  evidence: number;
  searchScore: number;
  specificityBonus: number;
  rank: number;
  matchedKeywords: string[];
  matchedAncestorTerms: string[];
  triggeredBy: string[];
  origins: string[];
  evidenceParts: Record<string, number>;
  evidenceSources?: Array<{ category: string; points: number; term: string; origin: string }>;
  ownEvidence?: number;
  classificationHint?: string | null;
  offered: boolean;
  excludedReason: string | null;
}
interface Trace {
  status: string;
  snapshotCommit: string;
  model: string;
  durationMs: number;
  input: Record<string, unknown>;
  extraction: Record<string, unknown>;
  modelCalls: Array<Record<string, unknown>>;
  facts: Record<string, unknown> | null;
  factsValidation: {
    valid: boolean;
    violations: string[];
    schemaDeviations?: string[];
    normalizations?: string[];
    discarded?: string[];
  } | null;
  normalizationWarnings: string[];
  suggestedGroups: {
    proposed: string[];
    valid: string[];
    invalid: string[];
    rationale: string;
  } | null;
  suggestedPositions?: {
    proposed: string[];
    valid: string[];
    invalid: string[];
  } | null;
  classificationHints?: Array<{ code: string; hint: string; usedInSelection: boolean }>;
  dates?: {
    selectedDate: string | null;
    source: string;
    conflicts: string[];
    roleConflicts?: string[];
    billingPeriod: string | null;
    explicitIssueDate: string | null;
    contractStart?: string | null;
    contractEnd?: string | null;
    serviceDate?: string | null;
    validThrough?: string | null;
    deliveryDate?: string | null;
    otherDates?: string[];
    ocrEvidence?: string;
    selectedRole?: string;
    selectionReason?: string;
    discardedCandidates?: string[];
    reviewRequired?: boolean;
    reviewReason?: string | null;
    ruleId?: string | null;
    ruleApplied?: boolean;
    ruleReason?: string | null;
    billingMonth?: string | null;
    dateOrigin?: string | null;
  } | null;
  persons?: {
    issuer: string | null;
    recipient: string | null;
    affectedPersons: string[];
    excludedArchivePersons: string[];
    direction: string;
    correspondent: string | null;
    correspondentRole: string;
  } | null;
  titleWork?: {
    originalSubject: string;
    cleanedSubject: string;
    fallbackUsed: boolean;
    rule: string;
    removedPersonNames: string[];
  } | null;
  documentTypeResolution?: {
    recognized: string;
    canonical: string;
    ambiguous: boolean;
    unknown: boolean;
    matchedSynonym: string | null;
  } | null;
  refund?: {
    detected: boolean;
    settled: boolean;
    application: boolean;
    hintCodes: string[];
    receiptDate?: string | null;
    reason: string;
  } | null;
  tagProposal?: {
    tags: string[];
    personTags: string[];
    aclTag: string | null;
    aclRule: string | null;
    warnings: string[];
    reviewRequired: boolean;
  } | null;
  search: {
    queries: string[];
    candidates: Candidate[];
    filtered: unknown[];
    originCounts: Record<string, number>;
    queryCount?: number;
    sensitiveTermsRemoved?: number;
  };
  selection: Record<string, unknown> | null;
  validation: Array<{ id: string; label: string; passed: boolean | null; detail: string }>;
  skippedRules: string[];
  error: Record<string, unknown> | null;
  expected?: {
    code: string | null;
    matches: boolean | null;
    documentDate?: string | null;
    documentDateMatches?: boolean | null;
    correspondent?: string | null;
    correspondentMatches?: boolean | null;
    title?: string | null;
    titleMatches?: boolean | null;
  };
  outcome: Record<string, unknown> | null;
  mode?: string;
  ocr?: Record<string, unknown>;
  secondaryEvidence?: Record<string, unknown> | null;
  decision?: Record<string, unknown> | null;
}
interface Run {
  trace: Trace;
  result: Record<string, unknown>;
  expectedMatch: boolean | null;
  learningProposals?: Array<{
    kind: string;
    term: string;
    targetCode: string;
    rationale: string;
    sources: readonly string[];
  }>;
}

const form = document.querySelector<HTMLFormElement>('#classifier-form')!;
const ocr = document.querySelector<HTMLTextAreaElement>('#ocr')!;
const fileInput = document.querySelector<HTMLInputElement>('#file')!;
const status = document.querySelector<HTMLElement>('#run-status')!;
const results = document.querySelector<HTMLElement>('#results')!;
const cancelButton = document.querySelector<HTMLButtonElement>('#cancel')!;
const expectedInput = document.querySelector<HTMLInputElement>('#expected')!;
const suggestions = document.querySelector<HTMLElement>('#expected-results')!;

let controller: AbortController | null = null;
let runs: Run[] = [];
let activeDateRules: string[] = [];
let classifierMode = 'strict';
let fallbackCode: string | null = null;
let searchTimer: ReturnType<typeof setTimeout> | null = null;
let sortBy = 'rank';
let sortDirection = -1;

const referenceDate = document.querySelector<HTMLInputElement>('#reference-date');
if (referenceDate && !referenceDate.value) {
  const now = new Date();
  referenceDate.value = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

const escapeHtml = (value: unknown): string =>
  (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean'
    ? String(value)
    : value === null || value === undefined
      ? ''
      : (JSON.stringify(value) ?? '')
  ).replace(
    /[&<>"']/gu,
    (character) =>
      ({
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;',
        "'": '&#39;',
      })[character] ?? character,
  );

function textValue(value: unknown): string {
  return typeof value === 'string' ? value : typeof value === 'number' ? String(value) : '';
}

async function postJson<T>(url: string, value: unknown, signal?: AbortSignal): Promise<T> {
  const response = await fetch(url, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(value),
    ...(signal ? { signal } : {}),
  });
  if (!response.ok) {
    const body = (await response.json().catch(() => ({}))) as { fehler?: string };
    throw new Error(body.fehler ?? `Anfrage fehlgeschlagen (HTTP ${response.status}).`);
  }
  return (await response.json()) as T;
}

fileInput.addEventListener('change', () => {
  void readSelectedFile();
});

async function readSelectedFile(): Promise<void> {
  const file = fileInput.files?.[0];
  const fileStatus = document.querySelector<HTMLElement>('#file-status');
  if (!file || !fileStatus) return;
  if (file.size > 400_000) {
    fileStatus.textContent = 'Die Datei ist größer als 400 KB.';
    fileInput.value = '';
    return;
  }
  try {
    const bytes = await file.arrayBuffer();
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    ocr.value = text;
    const name = document.querySelector<HTMLInputElement>('#filename');
    if (name && !name.value) name.value = file.name.slice(0, 260);
    fileStatus.textContent = 'UTF-8-Datei geladen. Der Inhalt wird nicht im Browser gespeichert.';
  } catch {
    fileStatus.textContent = 'Die Datei ist kein gültiger UTF-8-Text.';
    fileInput.value = '';
  }
}

expectedInput.addEventListener('input', () => {
  if (searchTimer) clearTimeout(searchTimer);
  searchTimer = setTimeout(() => void findCodes(expectedInput.value), 250);
});

async function findCodes(query: string): Promise<void> {
  suggestions.replaceChildren();
  if (query.trim().length < 2) return;
  try {
    const matches = await postJson<Array<{ code: string; title: string; excerpt: string }>>(
      '/api/classifier-playground/search',
      { query },
    );
    for (const match of matches) {
      const option = document.createElement('button');
      option.type = 'button';
      option.className = 'list-group-item list-group-item-action';
      option.setAttribute('role', 'option');
      option.textContent = `${match.code} ${match.title}`;
      option.addEventListener('click', () => {
        expectedInput.value = match.code;
        suggestions.replaceChildren();
      });
      suggestions.append(option);
    }
  } catch {
    suggestions.textContent = 'Aktenplansuche derzeit nicht verfügbar.';
  }
}

form.addEventListener('submit', (event) => {
  void submitClassification(event);
});

async function submitClassification(event: SubmitEvent): Promise<void> {
  event.preventDefault();
  if (!form.reportValidity()) return;
  const repeat = document.querySelector<HTMLInputElement>('#repeat');
  controller = new AbortController();
  cancelButton.classList.remove('d-none');
  status.textContent = 'Klassifikation läuft. Wiederholungen erfolgen nacheinander.';
  results.replaceChildren();
  runs = [];
  const totalRuns = repeat?.checked ? 3 : 1;
  try {
    for (let index = 0; index < totalRuns && !controller.signal.aborted; index += 1) {
      const response = await postJson<{
        runs: Run[];
        activeDateRules?: string[];
        classifierMode?: string;
        fallbackCode?: string | null;
      }>(
        '/api/classifier-playground/run',
        {
          content: ocr.value,
          fileName: document.querySelector<HTMLInputElement>('#filename')?.value || null,
          referenceDate: document.querySelector<HTMLInputElement>('#reference-date')?.value || '',
          paperlessInstructions:
            document.querySelector<HTMLTextAreaElement>('#instructions')?.value || '',
          expectedCode: expectedInput.value.trim() || null,
          expectedDate: document.querySelector<HTMLInputElement>('#expected-date')?.value || null,
          expectedCorrespondent:
            document.querySelector<HTMLInputElement>('#expected-correspondent')?.value || null,
          expectedTitle: document.querySelector<HTMLInputElement>('#expected-title')?.value || null,
          repetitions: 1,
        },
        controller.signal,
      );
      runs.push(...response.runs);
      activeDateRules = response.activeDateRules ?? [];
      classifierMode = response.classifierMode ?? 'strict';
      fallbackCode = response.fallbackCode ?? null;
      renderRuns();
      status.textContent = `Lauf ${runs.length} von ${totalRuns} abgeschlossen.`;
    }
    if (controller.signal.aborted)
      status.textContent = `Abgebrochen. ${runs.length} Lauf/Läufe abgeschlossen.`;
    else status.textContent = `${runs.length} Lauf/Läufe abgeschlossen.`;
  } catch (error) {
    status.textContent = controller.signal.aborted
      ? `Abgebrochen. ${runs.length} Lauf/Läufe abgeschlossen.`
      : error instanceof Error
        ? error.message
        : 'Klassifikation fehlgeschlagen.';
  } finally {
    controller = null;
    cancelButton.classList.add('d-none');
  }
}
cancelButton.addEventListener('click', () => controller?.abort());

function renderRuns(): void {
  if (!results) return;
  const ruleOverview = `<p class="text-muted">Entscheidungsmodus: <strong>${escapeHtml(classifierMode)}</strong>; Auffangposition: ${escapeHtml(fallbackCode || 'nicht konfiguriert')}; aktive Datumsregeln im Snapshot: ${escapeHtml(activeDateRules.join(', ') || 'keine')}</p>`;
  results.innerHTML =
    ruleOverview + comparisonHtml() + runs.map((run, index) => runHtml(run, index)).join('');
  results.querySelectorAll<HTMLButtonElement>('[data-export]').forEach((button) => {
    button.addEventListener(
      'click',
      () =>
        void exportRun(Number(button.dataset['export']), button.dataset['format'] === 'markdown'),
    );
  });
  results.querySelectorAll<HTMLButtonElement>('[data-sort]').forEach((button) => {
    button.addEventListener('click', () => {
      const key = button.dataset['sort'] ?? 'rank';
      sortDirection = key === sortBy ? -sortDirection : 1;
      sortBy = key;
      renderRuns();
    });
  });
  results.querySelectorAll<HTMLDetailsElement>('[data-detail]').forEach((details) => {
    details.addEventListener('toggle', () => {
      if (details.open) details.scrollIntoView({ block: 'nearest' });
    });
  });
}

function aclOf(run: Run): string {
  const proposal: unknown = run.trace.tagProposal;
  if (!proposal || typeof proposal !== 'object') return '–';
  return textValue((proposal as Record<string, unknown>)['aclTag']) || '–';
}

function traceExpected(run: Run): NonNullable<Trace['expected']> | null {
  return run.trace.expected ?? null;
}

function acceptedCode(run: Run): string {
  return run.result['kind'] === 'classified' && typeof run.result['code'] === 'string'
    ? run.result['code']
    : '';
}

function decisionLabel(run: Run): string {
  const decision =
    run.trace.decision && typeof run.trace.decision === 'object' ? run.trace.decision : null;
  const mode =
    textValue(decision?.['mode'] ?? run.result['decisionMode'] ?? run.trace.mode) || classifierMode;
  const used = decision?.['fallbackUsed'] === true || run.result['uncertain'] === true;
  const reason = textValue(decision?.['fallbackReason']);
  return used ? `${mode} (unsicher${reason ? `: ${reason}` : ''})` : mode;
}

function comparisonHtml(): string {
  if (runs.length < 2) return '';
  const codes = runs.map(acceptedCode);
  const first = codes[0] ?? '';
  return `<section class="card mb-4" aria-labelledby="comparison-heading"><div class="card-body"><h2 id="comparison-heading" class="h3">Vergleich der Wiederholungen</h2><div class="table-responsive" tabindex="0" role="region" aria-label="Vergleichstabelle"><table class="table table-sm"><caption>Nur tatsächlich akzeptierte Aktenzeichen zählen als erfolgreiche Klassifikation</caption><thead><tr><th scope="col">Lauf</th><th scope="col">KI-Auswahl</th><th scope="col">Akzeptiertes Aktenzeichen</th><th scope="col">Entscheidung</th><th scope="col">Abweichung</th><th scope="col">Erwartung</th><th scope="col">Ablehnungsgrund</th><th scope="col">Tokens</th><th scope="col">Laufzeit</th></tr></thead><tbody>${runs.map((run, index) => `<tr><th scope="row">${index + 1}</th><td>${escapeHtml(run.trace.selection?.['code'] ?? '–')}</td><td>${escapeHtml(codes[index] || '–')}</td><td>${escapeHtml(decisionLabel(run))}</td><td>${index === 0 ? 'Referenzlauf' : codes[index] === first ? 'Keine' : 'Aktenzeichen weicht ab'}</td><td>${run.expectedMatch === null ? 'Nicht angegeben' : run.expectedMatch ? 'Übereinstimmung' : 'Abweichung'}</td><td>${escapeHtml(Array.isArray(run.trace.selection?.['rejectionReasons']) && (run.trace.selection?.['rejectionReasons'] as unknown[]).length ? (run.trace.selection?.['rejectionReasons'] as string[]).join('; ') : run.result['kind'] === 'review' || run.result['kind'] === 'technical_error' ? run.result['message'] : '–')}</td><td>${run.trace.modelCalls.reduce((sum, call) => sum + Number(call['promptTokens'] ?? 0) + Number(call['completionTokens'] ?? 0), 0)}</td><td>${run.trace.durationMs} ms</td></tr>`).join('')}</tbody></table></div></div></section>`;
}

function runHtml(run: Run, index: number): string {
  const result = run.result;
  const kind = typeof result['kind'] === 'string' ? result['kind'] : run.trace.status;
  const classified = kind === 'classified';
  const resultCode = classified && typeof result['code'] === 'string' ? result['code'] : '';
  const aiCode =
    typeof run.trace.selection?.['code'] === 'string' ? run.trace.selection['code'] : '';
  const rejectionReasons = Array.isArray(run.trace.selection?.['rejectionReasons'])
    ? (run.trace.selection?.['rejectionReasons'] as string[])
    : [];
  const selected = run.trace.search.candidates.find((candidate) => candidate.code === resultCode);
  const path = selected?.path.join(' › ') ?? resultCode;
  const usage = run.trace.modelCalls.reduce(
    (sum, call) => sum + Number(call['promptTokens'] ?? 0) + Number(call['completionTokens'] ?? 0),
    0,
  );
  const title = classified
    ? `<dt class="col-sm-3">Titel</dt><dd class="col-sm-9">${escapeHtml(result['title'])}</dd>`
    : '';
  const dateUncertain = result['dateUncertain'] === true;
  const decision =
    run.trace.decision && typeof run.trace.decision === 'object' ? run.trace.decision : null;
  const fallback =
    result['fallback'] && typeof result['fallback'] === 'object'
      ? (result['fallback'] as Record<string, unknown>)
      : null;
  const decisionBlock = `<dt class="col-sm-3">Entscheidungsmodus</dt><dd class="col-sm-9">${escapeHtml(textValue(decision?.['mode'] ?? result['decisionMode'] ?? run.trace.mode) || '–')}</dd><dt class="col-sm-3">Unsicherheit / Rückfall</dt><dd class="col-sm-9">${fallback?.['used'] === true || result['uncertain'] === true || decision?.['fallbackUsed'] === true ? 'Ja' : 'Nein'}${fallback?.['used'] === true ? ` (${escapeHtml(textValue(fallback?.['kind']) || 'Rückfall')}: ${escapeHtml(textValue(fallback?.['reason']) || 'ohne Grund')})` : ''}</dd><dt class="col-sm-3">Alternativen</dt><dd class="col-sm-9">${escapeHtml((Array.isArray(fallback?.['alternatives']) ? (fallback?.['alternatives'] as string[]).join(', ') : '') || '–')}</dd>`;
  const metadata = classified
    ? `<dt class="col-sm-3">Dokumentdatum</dt><dd class="col-sm-9">${escapeHtml(result['documentDate'] || '– (unbekannt; vorhandenes Datum bleibt erhalten)')}</dd>${dateUncertain ? `<dt class="col-sm-3">Datums-Prüfbedarf</dt><dd class="col-sm-9">${escapeHtml(result['dateReviewReason'] ?? 'Dokumentdatum nicht gesichert.')}</dd>` : ''}<dt class="col-sm-3">Korrespondent</dt><dd class="col-sm-9">${escapeHtml(result['correspondent'])}</dd><dt class="col-sm-3">Dokumenttyp</dt><dd class="col-sm-3">${escapeHtml(result['documentType'])}</dd><dt class="col-sm-3">Tags</dt><dd class="col-sm-9">${escapeHtml(result['tags'])}</dd><dt class="col-sm-3">ACL-Vorschlag</dt><dd class="col-sm-9">${escapeHtml(aclOf(run))}</dd><dt class="col-sm-3">Personenbezug</dt><dd class="col-sm-9">${escapeHtml(run.trace.facts?.['subjects'])}</dd><dt class="col-sm-3">Tags</dt><dd class="col-sm-9">${escapeHtml(result['tags'])}</dd><dt class="col-sm-3">Weitere Metadaten</dt><dd class="col-sm-9">${escapeHtml(result['customFields'])}</dd>`
    : '';
  const statusLabel = classified
    ? 'Klassifiziert'
    : kind === 'review'
      ? 'Manuelle Prüfung erforderlich'
      : 'Technischer Fehler';
  const expected = traceExpected(run);
  const expectation = (
    label: string,
    value: string | null | undefined,
    matches: boolean | null,
  ): string =>
    value
      ? `<p>Erwarteter ${label} <strong>${escapeHtml(value)}</strong>: ${matches === null ? 'Nicht auswertbar' : matches ? 'Übereinstimmung' : 'Abweichung'}</p>`
      : '';
  const comparison = [
    expectation('Aktenzeichen', expected?.code ?? null, expected?.matches ?? null),
    expectation(
      'Dokumentdatum',
      expected?.documentDate ?? null,
      expected?.documentDateMatches ?? null,
    ),
    expectation(
      'Korrespondent',
      expected?.correspondent ?? null,
      expected?.correspondentMatches ?? null,
    ),
    expectation('Titel', expected?.title ?? null, expected?.titleMatches ?? null),
  ].join('');
  const learningPreview = run.learningProposals?.length
    ? `<section class="mt-3" aria-label="Lernvorschläge als Vorschau"><h3 class="h5">Lernvorschläge (Vorschau)</h3><p>Dieser Testlauf erzeugt keine produktiven Belege und keine Commits.</p><ul>${run.learningProposals.map((proposal) => `<li><strong>${escapeHtml(proposal.term)}</strong> → ${escapeHtml(proposal.targetCode || 'manuelle Zielwahl')} (${escapeHtml(proposal.kind)}): ${escapeHtml(proposal.rationale)}</li>`).join('')}</ul></section>`
    : '<p class="mt-3">Keine passenden Lernvorschläge.</p>';
  return `<article class="card mb-4" aria-labelledby="run-${index}-heading"><div class="card-body"><h2 class="h3" id="run-${index}-heading">Lauf ${index + 1}: ${statusLabel}</h2><dl class="row"><dt class="col-sm-3">KI-Auswahl</dt><dd class="col-sm-9">${escapeHtml(aiCode || '–')}</dd><dt class="col-sm-3">Akzeptiertes Aktenzeichen</dt><dd class="col-sm-9">${escapeHtml(resultCode || '–')}</dd><dt class="col-sm-3">Vollständiger Pfad</dt><dd class="col-sm-9">${escapeHtml(path || '–')}</dd>${title}${metadata}${decisionBlock}<dt class="col-sm-3">Laufzeit</dt><dd class="col-sm-9">${run.trace.durationMs} ms</dd><dt class="col-sm-3">Tokenverbrauch</dt><dd class="col-sm-9">${usage}</dd><dt class="col-sm-3">Metadatenvollständigkeit</dt><dd class="col-sm-9">${classified && result['documentDate'] && !dateUncertain && result['title'] ? 'Vollständig' : classified && dateUncertain ? 'Prüfbedarf Datum' : 'Unvollständig'}</dd><dt class="col-sm-3">Modell</dt><dd class="col-sm-9">${escapeHtml(run.trace.model)}</dd><dt class="col-sm-3">Aktenplan-Commit</dt><dd class="col-sm-9"><code>${escapeHtml(run.trace.snapshotCommit)}</code></dd></dl>${comparison}<p>${escapeHtml(result['message'] ?? '')}</p>${rejectionReasons.length ? `<p class="text-danger"><strong>Ablehnungsgründe:</strong> ${escapeHtml(rejectionReasons.join('; '))}</p>` : ''}${learningPreview}<div class="d-flex flex-wrap gap-2"><button class="btn btn-outline-secondary" type="button" data-export="${index}" data-format="json">JSON exportieren</button><button class="btn btn-outline-secondary" type="button" data-export="${index}" data-format="markdown">Markdown exportieren</button></div>${diagnosticHtml(run.trace, index, run)}</div></article>`;
}

function validationLists(trace: Trace): string {
  const validation = trace.factsValidation;
  const list = (title: string, values: readonly string[] | undefined): string =>
    `<h4 class="h6 mt-3">${escapeHtml(title)}</h4><ul>${(values ?? []).map((value) => `<li>${escapeHtml(value)}</li>`).join('') || '<li>Keine</li>'}</ul>`;
  return (
    list('Ursprüngliche Schemaabweichungen', validation?.schemaDeviations) +
    list('Erfolgreiche Normalisierungen', validation?.normalizations) +
    list('Verworfene Einzelwerte', validation?.discarded) +
    list('Nicht reparierbare Fehler', validation?.violations)
  );
}

function extraDiagnostics(trace: Trace, run: Run): string {
  const hintLines = (trace.classificationHints ?? [])
    .map(
      (entry) =>
        `<li><strong>${escapeHtml(entry.code)}</strong>${entry.usedInSelection ? ' (verwendet)' : ''}: ${escapeHtml(entry.hint)}</li>`,
    )
    .join('');
  const dates = trace.dates;
  const persons = trace.persons;
  const title = trace.titleWork;
  const dateDetails = `<dl class="row"><dt class="col-sm-4">Verwendetes Datum</dt><dd class="col-sm-8">${escapeHtml(dates?.selectedDate ?? '– (unbekannt)')}</dd><dt class="col-sm-4">Herkunft und Rolle</dt><dd class="col-sm-8">${escapeHtml(dates?.source ?? '–')} / ${escapeHtml(dates?.selectedRole ?? '–')}</dd><dt class="col-sm-4">Datumsregel</dt><dd class="col-sm-8">${escapeHtml(dates?.ruleId ?? 'Keine')}</dd><dt class="col-sm-4">Regelstatus</dt><dd class="col-sm-8">${dates?.ruleApplied ? 'Angewendet' : 'Nicht angewendet'}</dd><dt class="col-sm-4">Begründung (Regel)</dt><dd class="col-sm-8">${escapeHtml(dates?.ruleReason ?? 'Keine Regelprüfung dokumentiert')}</dd><dt class="col-sm-4">Abrechnungsmonat</dt><dd class="col-sm-8">${escapeHtml(dates?.billingMonth ?? '–')}</dd><dt class="col-sm-4">Herkunft des Archivdatums</dt><dd class="col-sm-8">${escapeHtml(dates?.dateOrigin ?? '–')}</dd><dt class="col-sm-4">Auswahlgrund</dt><dd class="col-sm-8">${escapeHtml(dates?.selectionReason ?? '–')}</dd><dt class="col-sm-4">OCR-Beleg</dt><dd class="col-sm-8">${escapeHtml(dates?.ocrEvidence ?? '–')}</dd><dt class="col-sm-4">Explizites Ausstellungsdatum</dt><dd class="col-sm-8">${escapeHtml(dates?.explicitIssueDate ?? '–')}</dd><dt class="col-sm-4">Abrechnungszeitraum</dt><dd class="col-sm-8">${escapeHtml(dates?.billingPeriod ?? '–')}</dd><dt class="col-sm-4">Vertragsbeginn/-ende</dt><dd class="col-sm-8">${escapeHtml([dates?.contractStart, dates?.contractEnd].filter(Boolean).join(' – ') || '–')}</dd><dt class="col-sm-4">Leistungsdatum</dt><dd class="col-sm-8">${escapeHtml(dates?.serviceDate ?? '–')}</dd><dt class="col-sm-4">Gültig bis / Lieferdatum</dt><dd class="col-sm-8">${escapeHtml([dates?.validThrough, dates?.deliveryDate].filter(Boolean).join(' / ') || '–')}</dd><dt class="col-sm-4">Weitere Daten</dt><dd class="col-sm-8">${escapeHtml((dates?.otherDates ?? []).join(', ') || '–')}</dd><dt class="col-sm-4">Verworfene Kandidaten</dt><dd class="col-sm-8">${escapeHtml((dates?.discardedCandidates ?? []).join('; ') || 'Keine')}</dd><dt class="col-sm-4">Widersprüche und Rollenkonflikte</dt><dd class="col-sm-8">${escapeHtml([...(dates?.conflicts ?? []), ...(dates?.roleConflicts ?? [])].join('; ') || 'Keine')}</dd><dt class="col-sm-4">Prüfbedarf</dt><dd class="col-sm-8">${dates?.reviewRequired ? escapeHtml(dates.reviewReason ?? 'Datumsunsicherheit; fachliche Prüfung erforderlich.') : 'Keiner'}</dd></dl>`;
  return (
    detail(
      'Vorgeschlagene konkrete Positionen und fachliche Hinweise',
      `<p>Konkrete Positionen: ${escapeHtml((trace.suggestedPositions?.valid ?? []).join(', ') || '–')}</p><p>Verworfen: ${escapeHtml((trace.suggestedPositions?.invalid ?? []).join(', ') || '–')}</p><ul>${hintLines || '<li>Keine Hinweise im Snapshot</li>'}</ul>`,
    ) +
    detail('Datumsbestimmung', dateDetails) +
    detail(
      'Aussteller, Empfänger und Titelbereinigung',
      `<dl class="row"><dt class="col-sm-4">Aussteller</dt><dd class="col-sm-8">${escapeHtml(persons?.issuer ?? '–')}</dd><dt class="col-sm-4">Empfänger</dt><dd class="col-sm-8">${escapeHtml(persons?.recipient ?? '–')}</dd><dt class="col-sm-4">Korrespondent</dt><dd class="col-sm-8">${escapeHtml(persons?.correspondent ?? '–')} (${escapeHtml(persons?.correspondentRole ?? 'none')})</dd><dt class="col-sm-4">Betroffene Personen</dt><dd class="col-sm-8">${escapeHtml((persons?.affectedPersons ?? []).join(', ') || '–')}</dd><dt class="col-sm-4">Ausgeschlossene Archivpersonen</dt><dd class="col-sm-8">${escapeHtml((persons?.excludedArchivePersons ?? []).join(', ') || '–')}</dd><dt class="col-sm-4">Ursprünglicher Betreff</dt><dd class="col-sm-8">${escapeHtml(title?.originalSubject ?? '–')}</dd><dt class="col-sm-4">Bereinigter Betreff</dt><dd class="col-sm-8">${escapeHtml(title?.cleanedSubject ?? '–')}</dd><dt class="col-sm-4">Regel</dt><dd class="col-sm-8">${escapeHtml(title?.rule ?? '–')}${title?.fallbackUsed ? ' (Ersatzregel)' : ''}</dd><dt class="col-sm-4">Entfernte Namen</dt><dd class="col-sm-8">${escapeHtml((title?.removedPersonNames ?? []).join(', ') || '–')}</dd></dl>`,
    ) +
    detail(
      'Dokumenttyp, Tags und ACL',
      `<dl class="row"><dt class="col-sm-4">Erkannter Typ</dt><dd class="col-sm-8">${escapeHtml(trace.documentTypeResolution?.recognized ?? '–')}</dd><dt class="col-sm-4">Kanonischer Typ</dt><dd class="col-sm-8">${escapeHtml(trace.documentTypeResolution?.canonical ?? '–')}${trace.documentTypeResolution?.unknown ? ' (Auffangtyp)' : ''}</dd><dt class="col-sm-4">Synonym</dt><dd class="col-sm-8">${escapeHtml(trace.documentTypeResolution?.matchedSynonym ?? '–')}</dd><dt class="col-sm-4">Personen-Tags</dt><dd class="col-sm-8">${escapeHtml((trace.tagProposal?.personTags ?? []).join(', ') || '–')}</dd><dt class="col-sm-4">Fachübergreifende Tags</dt><dd class="col-sm-8">${escapeHtml((trace.tagProposal?.tags ?? []).join(', ') || '–')}</dd><dt class="col-sm-4">ACL-Vorschlag</dt><dd class="col-sm-8">${escapeHtml(aclOf(run))}</dd><dt class="col-sm-4">Regelbegründung</dt><dd class="col-sm-8">${escapeHtml(trace.tagProposal?.aclRule ?? '–')}</dd><dt class="col-sm-4">Prüfbedarf</dt><dd class="col-sm-8">${escapeHtml((trace.tagProposal?.warnings ?? []).join('; ') || 'Keiner')}</dd></dl>`,
    ) +
    detail(
      'Suchbegriffe und Datenschutz',
      `<p>Tatsächliche Suchanfragen: ${Number(trace.search.queryCount ?? trace.search.queries.length)}</p><p>Entfernte sensible Suchbegriffe: ${Number(trace.search.sensitiveTermsRemoved ?? 0)}</p><p>Abweichende Auswahl: ${escapeHtml(textValue(trace.selection?.['conflict']) || '–')}</p><p>Begründung: ${escapeHtml(textValue(trace.selection?.['deviationJustification']) || '–')}</p>`,
    )
  );
}

function refundDetail(trace: Trace): string {
  if (!trace.refund) return '';
  const refund = trace.refund;
  return detail(
    'Private Erstattung',
    `<dl class="row"><dt class="col-sm-4">Erkannt</dt><dd class="col-sm-8">${refund.detected ? 'Ja' : 'Nein'}</dd><dt class="col-sm-4">Abgewickelt</dt><dd class="col-sm-8">${refund.settled ? 'Ja' : 'Nein'}</dd><dt class="col-sm-4">Antrag</dt><dd class="col-sm-8">${refund.application ? 'Ja' : 'Nein'}</dd><dt class="col-sm-4">Hinweispositionen</dt><dd class="col-sm-8">${escapeHtml(refund.hintCodes.join(', ') || '–')}</dd><dt class="col-sm-4">Begründung</dt><dd class="col-sm-8">${escapeHtml(refund.reason)}</dd></dl>`,
  );
}

function diagnosticHtml(trace: Trace, index: number, run: Run): string {
  return `<section class="mt-3" aria-label="Detaillierte Diagnose Lauf ${index + 1}">${detail('Entscheidung und OCR-Qualität', `<dl class="row"><dt class="col-sm-4">OCR-Qualität</dt><dd class="col-sm-8">${escapeHtml(textValue(trace.ocr?.['quality']) || '–')} (${escapeHtml(textValue(trace.ocr?.['reason']) || '–')}${trace.ocr?.['required'] === true ? '; OCR-Bedarf' : ''})</dd><dt class="col-sm-4">Entscheidung</dt><dd class="col-sm-8"><pre class="mb-0 text-break"><code>${escapeHtml(JSON.stringify({ decision: trace.decision, ocr: trace.ocr, secondaryEvidence: trace.secondaryEvidence }, null, 2))}</code></pre></dd></dl>`)}${detail('Eingabe und Vorverarbeitung', `<dl class="row"><dt class="col-sm-4">OCR-Zeichen</dt><dd class="col-sm-8">${Number(trace.input['ocrCharacters'] ?? 0)}</dd><dt class="col-sm-4">Hinweiszeichen</dt><dd class="col-sm-8">${Number(trace.input['instructionCharacters'] ?? 0)}</dd><dt class="col-sm-4">Geschätzte Eingabetokens</dt><dd class="col-sm-8">${Number(trace.input['estimatedInputTokens'] ?? 0)}</dd><dt class="col-sm-4">Referenzdatum</dt><dd class="col-sm-8">${escapeHtml(trace.input['referenceDate'])}</dd><dt class="col-sm-4">Übersichtszeichen</dt><dd class="col-sm-8">${Number(trace.extraction['overviewCharacters'] ?? 0)}</dd><dt class="col-sm-4">Personen in Extraktion</dt><dd class="col-sm-8">${Number(trace.extraction['membersProvided'] ?? 0)}</dd></dl>`)}${detail('Sachgruppenvorauswahl und Normalisierung', `<dl class="row"><dt class="col-sm-4">Vorgeschlagen</dt><dd class="col-sm-8">${escapeHtml(trace.suggestedGroups?.proposed.join(', ') || '–')}</dd><dt class="col-sm-4">Gültig</dt><dd class="col-sm-8">${escapeHtml(trace.suggestedGroups?.valid.join(', ') || '–')}</dd><dt class="col-sm-4">Verworfen</dt><dd class="col-sm-8">${escapeHtml(trace.suggestedGroups?.invalid.join(', ') || '–')}</dd><dt class="col-sm-4">Begründung</dt><dd class="col-sm-8">${escapeHtml(trace.suggestedGroups?.rationale || '–')}</dd></dl>${validationLists(trace)}`)}${extraDiagnostics(trace, run)}${refundDetail(trace)}${detail('Faktenextraktion', `<pre class="text-break"><code>${escapeHtml(JSON.stringify({ facts: trace.facts, validation: trace.factsValidation }, null, 2))}</code></pre>${calls(trace, 'facts')}`)}${detail('Kandidatensuche', `<p>Suchanfragen: ${escapeHtml(trace.search.queries.join(' · '))}</p><p>Treffer je Suchweg: ${escapeHtml(trace.search.originCounts)}</p>${candidateTable(trace)}<h4 class="h6 mt-3">Ausgeschlossene Treffer</h4><pre class="text-break"><code>${escapeHtml(JSON.stringify(trace.search.filtered, null, 2))}</code></pre>`)}${detail('Fachliche Auswahl', `<pre class="text-break"><code>${escapeHtml(JSON.stringify(trace.selection, null, 2))}</code></pre>${calls(trace, 'selection')}`)}${detail('Deterministische Validierung', `<ul>${trace.validation.map((rule) => `<li><strong>${escapeHtml(rule.label)}:</strong> ${rule.passed === null ? 'nicht bestanden' : rule.passed ? 'bestanden' : 'abgelehnt'} – ${escapeHtml(rule.detail)}</li>`).join('')}</ul><h4 class="h6">Wegen vorherigem Abbruch übersprungen</h4><ul>${trace.skippedRules.map((rule) => `<li>${escapeHtml(rule)}</li>`).join('')}</ul>`)}${detail('Technische Fehler', `<pre class="text-break"><code>${escapeHtml(JSON.stringify(trace.error, null, 2))}</code></pre>`)}</section>`;
}
function detail(title: string, content: string): string {
  return `<details class="mb-2"><summary class="py-2 fw-semibold">${escapeHtml(title)}</summary><div class="pt-2">${content}</div></details>`;
}
function calls(trace: Trace, step: string): string {
  return `<ul>${trace.modelCalls
    .filter((call) => call['step'] === step)
    .map(
      (call) =>
        `<li>${escapeHtml(call['model'])}: ${Number(call['durationMs'])} ms, ${Number(call['promptTokens']) + Number(call['completionTokens'])} Tokens, Validierung ${escapeHtml(JSON.stringify(call['validation']))}</li>`,
    )
    .join('')}</ul>`;
}
function candidateTable(trace: Trace): string {
  const candidates = [...trace.search.candidates].sort((a, b) => {
    const left: unknown = a[sortBy as keyof Candidate];
    const right: unknown = b[sortBy as keyof Candidate];
    const text = (value: unknown): string =>
      typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean'
        ? String(value)
        : '';
    return (
      (typeof left === 'number' && typeof right === 'number'
        ? left - right
        : text(left).localeCompare(text(right), 'de')) * sortDirection
    );
  });
  return `<div class="table-responsive" tabindex="0" role="region" aria-label="Kandidatentabelle"><table class="table table-sm table-striped"><caption>Kandidaten und tatsächlich angebotene Positionen</caption><thead><tr>${[
    ['code', 'Aktenzeichen'],
    ['label', 'Bezeichnung'],
    ['rank', 'Gesamtranking'],
    ['evidence', 'Evidence'],
    ['searchScore', 'Suchscore'],
    ['ownEvidence', 'Eigene Evidenz'],
  ]
    .map(
      ([key, label]) =>
        `<th scope="col"><button class="btn btn-link p-0" type="button" data-sort="${key}" aria-label="Nach ${label} sortieren">${label}</button></th>`,
    )
    .join(
      '',
    )}<th scope="col">Hierarchischer Pfad</th><th scope="col">Art</th><th scope="col">Spezifität</th><th scope="col">Stichwörter</th><th scope="col">Übergeordnete Begriffe</th><th scope="col">Suchanfrage</th><th scope="col">Herkunft</th><th scope="col">Gewichtung</th><th scope="col">Fachlicher Hinweis</th><th scope="col">Evidenzquellen</th><th scope="col">Angeboten</th></tr></thead><tbody>${candidates.map((candidate) => `<tr><th scope="row">${escapeHtml(candidate.code)}</th><td>${escapeHtml(candidate.label)}</td><td>${candidate.rank}</td><td>${candidate.evidence}</td><td>${candidate.searchScore}</td><td>${escapeHtml(candidate.path.join(' › '))}</td><td>${escapeHtml(candidate.kind ?? '')}</td><td>${candidate.specificityBonus}</td><td>${escapeHtml(candidate.matchedKeywords.join(', '))}</td><td>${escapeHtml(candidate.matchedAncestorTerms.join(', '))}</td><td>${escapeHtml(candidate.triggeredBy.join(', '))}</td><td>${escapeHtml(candidate.origins.join(', '))}</td><td>${escapeHtml(candidate.evidenceParts)}</td><td>${escapeHtml(candidate.classificationHint ?? '–')}</td><td>${escapeHtml((candidate.evidenceSources ?? []).map((source) => `${source.category}:${source.points} (${source.origin}) → ${source.term}`).join('; ') || '–')}</td><td>${candidate.offered ? 'Ja' : 'Nein'}</td></tr>`).join('')}</tbody></table></div>`;
}

async function exportRun(index: number, markdown: boolean): Promise<void> {
  const run = runs[index];
  if (!run) return;
  const includeFacts = window.confirm(
    'Erweiterter Export: Fakten können personenbezogene Daten enthalten. Fakten in den Export aufnehmen? Abbrechen erstellt nur den redigierten Standardexport.',
  );
  const confirmed =
    !includeFacts ||
    window.confirm('Ich bestätige, dass ich diesen Faktenexport lokal speichern darf.');
  if (includeFacts && !confirmed) return;
  try {
    const response = await fetch('/api/classifier-playground/export', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        trace: run.trace,
        format: markdown ? 'markdown' : 'json',
        includeFacts,
        confirmed,
      }),
    });
    if (!response.ok) throw new Error('Diagnoseexport fehlgeschlagen.');
    const blob = await response.blob();
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = markdown ? 'klassifikationsdiagnose.md' : 'klassifikationsdiagnose.json';
    link.click();
    URL.revokeObjectURL(url);
  } catch {
    if (status) status.textContent = 'Diagnoseexport fehlgeschlagen.';
  }
}
