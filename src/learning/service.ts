import { createHash, randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import type { AppConfig } from '../config/env.js';
import type { PlanService } from '../data/index.js';
import { isLikelyPersonalName, isSpecificTerm, normalizeTerm } from './normalize.js';
import { publishLearningChange, type LearningChange } from './publisher.js';
import { LearningStore } from './store.js';
import type { AuditEntry, LearningFilters, SuggestionRow } from './types.js';

/** Fachlicher Fehler mit stabilem Code für strukturierte MCP-Antworten. */
export class LearningFehler extends Error {
  public constructor(
    readonly code: string,
    message: string,
    readonly details: Readonly<Record<string, unknown>> = {},
  ) {
    super(message);
    this.name = 'LearningFehler';
  }
}

/** Identität, die eine Änderung fachlich zurechenbar macht. */
export interface LearningActor {
  readonly id: string;
  readonly art: 'oauth' | 'ui';
}

export interface FreigabeBlocker {
  readonly code: string;
  readonly nachricht: string;
}

export interface FreigabePruefung {
  readonly freigabefaehig: boolean;
  readonly blocker: readonly FreigabeBlocker[];
  readonly aenderungen: readonly LearningChange[];
}

export interface ZielInfo {
  readonly code: string;
  readonly titel: string | null;
  readonly pfad: string | null;
  readonly vorhanden: boolean;
}

/** Repository-Kennung wie in der UI; einzige Konstruktionsstelle. */
export function learningRepoId(config: AppConfig): string {
  return (config.AKTENPLAN_REPOSITORY_ID || config.AKTENPLAN_REPOSITORY).toLocaleLowerCase('en');
}

/** Dieselbe Admin-/Bearbeiterprüfung wie im passwortlosen Lernzentrum. */
export function istBearbeiter(
  database: Database.Database,
  config: AppConfig,
  userId: string,
): boolean {
  const user = database.prepare('SELECT is_admin, revoked_at FROM users WHERE id=?').get(userId) as
    { is_admin: number; revoked_at: string | null } | undefined;
  if (!user || user.revoked_at) return false;
  if (user.is_admin === 1) return true;
  return config.CLASSIFIER_LEARNING_EDITORS.split(',')
    .map((value) => value.trim())
    .filter(Boolean)
    .includes(userId);
}

/** Ziel mit Titel und Datenpfad ausschließlich aus dem aktiven Snapshot. */
export function zielInfo(plan: PlanService | null, code: string): ZielInfo {
  const node = code ? plan?.snapshot.byCode.get(code) : undefined;
  const pfad = node
    ? (plan?.snapshot.sourceFiles.find(
        (file) => file.path.startsWith('aktenplaene/') && file.document['prefix'] === node.prefix,
      )?.path ?? null)
    : null;
  return {
    code,
    titel: node?.title ?? null,
    pfad,
    vorhanden: Boolean(node),
  };
}

/**
 * Optimistischer Versionsstand. Erweist Paralleländerungen in der UI, neue
 * Konflikte und Snapshotwechsel als veraltet, ohne Geheimnisse aufzunehmen.
 */
export function versionsStand(row: SuggestionRow, plan: PlanService | null): string {
  return createHash('sha256')
    .update(
      JSON.stringify({
        id: row.id,
        status: row.status,
        updatedAt: row.updatedAt,
        decidedBy: row.decidedBy,
        commitSha: row.commitSha,
        blocked: row.blocked,
        term: row.term,
        targetCode: row.targetCode,
        conflictingCodes: row.conflictingCodes,
        snapshot: plan?.snapshot.commit ?? null,
      }),
    )
    .digest('hex')
    .slice(0, 16);
}

/** Einzige Implementierung der Freigaberegeln für Stichwortvorschläge. */
export function freigabePruefung(row: SuggestionRow, plan: PlanService | null): FreigabePruefung {
  const blocker: FreigabeBlocker[] = [];
  if (row.kind !== 'stichwort')
    blocker.push({
      code: 'FALSCHE_ART',
      nachricht: 'Nur Stichwortvorschläge können übernommen werden.',
    });
  if (row.status !== 'offen')
    blocker.push({
      code: 'FALSCHER_STATUS',
      nachricht: `Der Vorschlag ist ${row.status}, nicht offen.`,
    });
  if (row.blocked)
    blocker.push({
      code: 'GESPERRT',
      nachricht: 'Der Vorschlag ist dauerhaft ignoriert oder zurückgenommen.',
    });
  if (row.conflictingCodes.length > 0)
    blocker.push({
      code: 'KONFLIKT',
      nachricht: `Zielkonflikt mit ${row.conflictingCodes.join(', ')} muss zuerst aufgelöst werden.`,
    });
  if (!plan) blocker.push({ code: 'SNAPSHOT_FEHLT', nachricht: 'Datenbestand nicht verfügbar.' });
  else if (!plan.snapshot.byCode.has(row.targetCode))
    blocker.push({
      code: 'ZIEL_FEHLT',
      nachricht: `Das Ziel-Aktenzeichen ${row.targetCode} existiert im aktiven Snapshot nicht.`,
    });
  const term = row.termLabel.trim();
  if (isLikelyPersonalName(term) || !isSpecificTerm(normalizeTerm(term)))
    blocker.push({
      code: 'UNZULAESSIGER_BEGRIFF',
      nachricht: 'Der Begriff ist zu allgemein oder enthält ungeeignete Angaben.',
    });
  return {
    freigabefaehig: blocker.length === 0,
    blocker,
    aenderungen:
      blocker.length === 0 ? [{ kind: 'stichwort', term, targetCode: row.targetCode }] : [],
  };
}

/** Prüft, ob ein Ziel zum aktuellen Konflikt gehört und im Snapshot existiert. */
export function konfliktZielPruefung(
  row: SuggestionRow,
  plan: PlanService | null,
  code: string,
): { readonly ok: boolean; readonly grund: string | null } {
  if (!plan || !plan.snapshot.byCode.has(code))
    return {
      ok: false,
      grund: 'Das Ziel-Aktenzeichen ist nicht im aktiven Datenstand vorhanden.',
    };
  if (![row.targetCode, ...row.conflictingCodes].includes(code))
    return { ok: false, grund: 'Das Ziel gehört nicht zu diesem Konflikt.' };
  return { ok: true, grund: null };
}

/** Fachlich zulässige Folgeschritte, abgeleitet aus Status und Freigabeprüfung. */
export function erlaubteAktionen(row: SuggestionRow, plan: PlanService | null): string[] {
  const aktionen = ['lernvorschlag_details'];
  if (row.status === 'konflikt')
    aktionen.push('lernkonflikt_aufloesen', 'lernvorschlag_bearbeiten');
  if (row.status === 'offen') aktionen.push('lernvorschlag_bearbeiten');
  if (['offen', 'konflikt'].includes(row.status)) aktionen.push('lernvorschlaege_entscheiden');
  if (['abgelehnt', 'ignoriert', 'angenommen'].includes(row.status))
    aktionen.push('lernvorschlaege_entscheiden');
  if (freigabePruefung(row, plan).freigabefaehig)
    aktionen.push('lernvorschlaege_vorschau', 'lernvorschlaege_uebernehmen');
  return aktionen;
}

/** Kompakter Vorher/Nachher-Zustand ohne Belegtexte. */
function zustand(row: SuggestionRow): Record<string, unknown> {
  return {
    status: row.status,
    begriff: row.termLabel,
    ziel: row.targetCode,
    gesperrt: row.blocked,
    commitSha: row.commitSha,
    konflikte: row.conflictingCodes,
  };
}

function auditEintrag(
  repoId: string,
  row: SuggestionRow,
  actor: LearningActor,
  aktion: string,
  begruendung: string,
  vorher: Record<string, unknown>,
  nachher: Record<string, unknown>,
  commitSha: string | null = null,
): AuditEntry {
  return {
    id: randomUUID(),
    repoId,
    suggestionId: row.id,
    actor: actor.id,
    actorType: actor.art,
    aktion,
    begruendung,
    vorher,
    nachher,
    commitSha,
    createdAt: new Date().toISOString(),
  };
}

interface KonfliktAuflösungInput {
  readonly id: string;
  readonly ziel: string;
  readonly begruendung: string;
  readonly erwarteteVersion?: string | undefined;
}

interface BearbeitenInput {
  readonly id: string;
  readonly begriff?: string | undefined;
  readonly ziel?: string | undefined;
  readonly begruendung: string;
  readonly erwarteteVersion?: string | undefined;
}

interface EntscheidenInput {
  readonly ids: readonly string[];
  readonly aktion: 'ablehnen' | 'ignorieren' | 'wiedereroeffnen';
  readonly begruendung: string;
  readonly erwarteteVersionen?: Readonly<Record<string, string>> | undefined;
}

interface UebernehmenInput {
  readonly ids: readonly string[];
  readonly erwarteteVersionen?: Readonly<Record<string, string>> | undefined;
  readonly begruendung: string;
}

/**
 * Gemeinsame Fachlogik für die Weboberfläche und den Lernzentrum-MCP-Endpunkt.
 * Alle Schreiboperationen sind dem OAuth-Konto bzw. der UI-Sitzung zurechenbar,
 * prüfen den Versionsstand und protokollieren Vorher/Nachher.
 */
export class LearningService {
  readonly store: LearningStore;

  public constructor(
    private readonly database: Database.Database,
    private readonly config: AppConfig,
    private readonly getPlan: () => PlanService | null,
  ) {
    this.store = new LearningStore(database, learningRepoId(config));
  }

  private plan(): PlanService | null {
    return this.getPlan();
  }

  private requireEnabled(): void {
    if (!this.config.CLASSIFIER_LEARNING_ENABLED)
      throw new LearningFehler('LERNEN_DEAKTIVIERT', 'Die Lernfunktion ist deaktiviert.');
  }

  private requireEditor(actor: LearningActor): void {
    if (!istBearbeiter(this.database, this.config, actor.id))
      throw new LearningFehler(
        'KEINE_BERECHTIGUNG',
        'Für das Lernzentrum ist eine Admin- oder Bearbeiterberechtigung erforderlich.',
      );
  }

  private row(id: string): SuggestionRow {
    const row = this.store.get(id);
    if (!row) throw new LearningFehler('NICHT_GEFUNDEN', 'Vorschlag nicht gefunden.', { id });
    return row;
  }

  private requireVersion(
    row: SuggestionRow,
    erwarteteVersion: string | undefined,
    plan: PlanService | null,
  ): void {
    if (erwarteteVersion === undefined) return;
    const aktuelle = versionsStand(row, plan);
    if (aktuelle !== erwarteteVersion)
      throw new LearningFehler(
        'VERALTET',
        'Der Vorschlag wurde parallel geändert. Bitte erneut lesen und die Entscheidung wiederholen.',
        { id: row.id, erwarteteVersion, aktuelleVersion: aktuelle },
      );
  }

  private ids(ids: readonly string[]): string[] {
    const eindeutig = [...new Set(ids)];
    if (eindeutig.length === 0 || eindeutig.length > 50)
      throw new LearningFehler('UNGUELTIGE_AUSWAHL', 'Es sind 1 bis 50 Vorschläge auszuwählen.');
    return eindeutig;
  }

  private snapshotInfo(): { commit: string | null; aktiviertAm: string | null } {
    const plan = this.plan();
    return {
      commit: plan?.snapshot.commit ?? null,
      aktiviertAm: plan?.snapshot.activatedAt ?? null,
    };
  }

  syncZustand(): Record<string, unknown> {
    const sync = this.database
      .prepare('SELECT status, requested_at FROM sync_jobs ORDER BY requested_at DESC LIMIT 1')
      .get() as { status: string; requested_at: string } | undefined;
    const state = this.store.state();
    return {
      letzterAbgleich: sync ? { status: sync.status, angefordertAm: sync.requested_at } : null,
      letzterFehler: state.lastError,
      hinweis: sync ? null : 'noch kein Webhook-Abgleich',
    };
  }

  auflisten(input: {
    readonly status?: string | undefined;
    readonly art?: string | undefined;
    readonly ziel?: string | undefined;
    readonly konflikt?: boolean | undefined;
    readonly offset?: number | undefined;
    readonly limit?: number | undefined;
  }): Record<string, unknown> {
    this.requireEnabled();
    const plan = this.plan();
    const filters: LearningFilters = {
      status: input.status ?? 'alle',
      art: input.art ?? 'alle',
      az: input.ziel,
      konflikt: input.konflikt,
      offset: input.offset ?? 0,
      limit: input.limit,
    };
    const rows = this.store.list(filters);
    return {
      ok: true,
      gesamt: this.store.count(filters),
      offset: filters.offset ?? 0,
      limit: filters.limit ?? rows.length,
      snapshot: this.snapshotInfo(),
      eintraege: rows.map((row) => ({
        id: row.id,
        begriff: row.termLabel,
        art: row.kind,
        ziel: zielInfo(plan, row.targetCode),
        status: row.status,
        bearbeitungsstand: {
          entschiedenVon: row.decidedBy,
          entschiedenAm: row.decidedAt,
          commitSha: row.commitSha,
        },
        konflikt: row.conflictingCodes.length > 0,
        alternativeZiele: row.conflictingCodes,
        beobachtungen: row.observations,
        qualifizierteBelege: row.qualifiedObservations,
        aktualisiertAm: row.updatedAt,
        version: versionsStand(row, plan),
      })),
    };
  }

  details(id: string): Record<string, unknown> {
    this.requireEnabled();
    const row = this.row(id);
    const plan = this.plan();
    const belege = this.store.evidence(row.term);
    const referenzen = this.store.documentReferences(row.term);
    const pruefung = freigabePruefung(row, plan);
    const minimum = Math.max(3, this.config.CLASSIFIER_LEARNING_MIN_EVIDENCE);
    const belegeZu = (
      code: string,
    ): { ziel: string; beobachtungen: number; qualifizierteBelege: number } =>
      belege.find((eintrag) => eintrag.ziel === code) ?? {
        ziel: code,
        beobachtungen: 0,
        qualifizierteBelege: 0,
      };
    return {
      ok: true,
      id: row.id,
      begriff: row.termLabel,
      art: row.kind,
      ziel: zielInfo(plan, row.targetCode),
      alternativeZiele: row.conflictingCodes.map((code) => ({
        ...zielInfo(plan, code),
        belege: belegeZu(code),
      })),
      bestehendeStichwortzuordnungen: [
        ...new Set(plan?.snapshot.keywords.get(normalizeTerm(row.termLabel)) ?? []),
      ].map((code) => zielInfo(plan, code)),
      fachlicheHinweise: {
        begruendung: row.rationale,
        herkunft: row.sources,
        modellvorschlag: row.proposedByModel,
        classificationHint: plan?.snapshot.byCode.get(row.targetCode)?.classificationHint ?? null,
      },
      belege: belege.map((eintrag) => ({
        ...eintrag,
        dokumentreferenzen: referenzen
          .filter((referenz) => referenz.ziel === eintrag.ziel)
          .map((referenz) => referenz.referenz),
      })),
      belegLage: {
        erforderlicheBelege: minimum,
        hinweis:
          belegeZu(row.targetCode).qualifizierteBelege >= minimum
            ? 'Ausreichend qualifizierte unabhängige Belege vorhanden.'
            : 'Keine oder unzureichend qualifizierte unabhängige Belege vorhanden.',
      },
      konfliktgrund: row.conflictingCodes.length
        ? `Der Begriff wurde zusätzlich für ${row.conflictingCodes.join(', ')} beobachtet.`
        : null,
      status: row.status,
      blockiert: row.blocked,
      commitSha: row.commitSha,
      erlaubteAktionen: erlaubteAktionen(row, plan),
      freigabefaehig: pruefung.freigabefaehig,
      freigabehindernisse: pruefung.blocker.map((blocker) => blocker.nachricht),
      version: versionsStand(row, plan),
      snapshot: this.snapshotInfo(),
    };
  }

  bearbeiten(input: BearbeitenInput, actor: LearningActor): Record<string, unknown> {
    this.requireEnabled();
    this.requireEditor(actor);
    const row = this.row(input.id);
    const plan = this.plan();
    this.requireVersion(row, input.erwarteteVersion, plan);
    const vorher = zustand(row);
    let ziel = row.targetCode;

    if (input.ziel !== undefined && input.ziel !== row.targetCode) {
      const zielwert = input.ziel.trim();
      const info = zielInfo(plan, zielwert);
      if (!info.vorhanden)
        throw new LearningFehler(
          'ZIEL_UNBEKANNT',
          'Das Ziel-Aktenzeichen ist im aktiven Datenstand nicht vorhanden.',
        );
      if (row.conflictingCodes.length > 0) {
        if (![row.targetCode, ...row.conflictingCodes].includes(zielwert))
          throw new LearningFehler(
            'ZIEL_GEHOERT_NICHT_ZUM_KONFLIKT',
            'Das gewählte Ziel gehört nicht zum aktuellen Konflikt.',
          );
        return this.konfliktAufloesen(
          {
            id: input.id,
            ziel: zielwert,
            begruendung: input.begruendung,
            erwarteteVersion: input.erwarteteVersion,
          },
          actor,
        );
      }
      this.store.editTarget(row.id, zielwert, actor.id);
      this.store.refresh(row.id);
      ziel = zielwert;
    }

    if (input.begriff !== undefined) {
      const begriff = input.begriff.trim();
      if (isLikelyPersonalName(begriff) || !isSpecificTerm(normalizeTerm(begriff)))
        throw new LearningFehler(
          'UNZULAESSIGER_BEGRIFF',
          'Der Begriff ist zu allgemein oder enthält ungeeignete Angaben.',
        );
      this.store.edit(row.id, begriff, row.rationale, actor.id);
    }

    const nachher = this.row(input.id);
    this.store.recordAudit([
      auditEintrag(
        this.store.repoId,
        nachher,
        actor,
        'bearbeiten',
        input.begruendung,
        vorher,
        zustand(nachher),
      ),
    ]);
    return {
      ok: true,
      id: row.id,
      begriff: nachher.termLabel,
      ziel: zielInfo(this.plan(), ziel),
      status: nachher.status,
      version: versionsStand(nachher, this.plan()),
      naechsterSchritt: 'lernvorschlag_details',
    };
  }

  entscheiden(input: EntscheidenInput, actor: LearningActor): Record<string, unknown> {
    this.requireEnabled();
    this.requireEditor(actor);
    const plan = this.plan();
    const ids = this.ids(input.ids);
    const rows = ids.map((id) => {
      const row = this.row(id);
      this.requireVersion(row, input.erwarteteVersionen?.[id], plan);
      return row;
    });
    const vorher = new Map(rows.map((row) => [row.id, zustand(row)]));
    this.database.transaction(() => {
      this.store.decideMany(ids, input.aktion, actor.id);
      this.store.recordAudit(
        ids.map((id) =>
          auditEintrag(
            this.store.repoId,
            this.row(id),
            actor,
            input.aktion,
            input.begruendung,
            vorher.get(id) ?? {},
            zustand(this.row(id)),
          ),
        ),
      );
    })();
    return {
      ok: true,
      ids,
      aktion: input.aktion,
      anzahl: ids.length,
      zustaende: ids.map((id) => {
        const row = this.row(id);
        return {
          id,
          status: row.status,
          blockiert: row.blocked,
          version: versionsStand(row, this.plan()),
        };
      }),
      hinweis: 'Prüfentscheidungen ändern nur den lokalen Bearbeitungsstand, keinen Git-Commit.',
    };
  }

  konfliktAufloesen(input: KonfliktAuflösungInput, actor: LearningActor): Record<string, unknown> {
    this.requireEnabled();
    this.requireEditor(actor);
    const row = this.row(input.id);
    const plan = this.plan();
    if (!plan) throw new LearningFehler('DATENBESTAND_FEHLT', 'Datenbestand nicht verfügbar.');
    this.requireVersion(row, input.erwarteteVersion, plan);
    if (row.kind !== 'stichwort' || row.conflictingCodes.length === 0)
      throw new LearningFehler(
        'KEIN_KONFLIKT',
        'Für diesen Vorschlag besteht kein offener Konflikt.',
      );
    const ziel = input.ziel.trim();
    const zielPruefung = konfliktZielPruefung(row, plan, ziel);
    if (!zielPruefung.ok) {
      if (!plan.snapshot.byCode.has(ziel))
        throw new LearningFehler(
          'ZIEL_UNBEKANNT',
          'Das Ziel-Aktenzeichen ist im aktiven Snapshot nicht vorhanden.',
          { ziel },
        );
      throw new LearningFehler(
        'ZIEL_GEHOERT_NICHT_ZUM_KONFLIKT',
        zielPruefung.grund ?? 'Das gewählte Ziel gehört nicht zum aktuellen Konflikt.',
        { ziel, erlaubteZiele: [row.targetCode, ...row.conflictingCodes] },
      );
    }
    const minimum = Math.max(3, this.config.CLASSIFIER_LEARNING_MIN_EVIDENCE);
    const belege = this.store.evidence(row.term).find((eintrag) => eintrag.ziel === ziel);
    if ((belege?.qualifizierteBelege ?? 0) < minimum)
      throw new LearningFehler(
        'UNZUREICHENDE_BELEGE',
        'Für dieses Ziel gibt es zu wenige qualifizierte unabhängige Belege. Der Konflikt bleibt offen.',
        {
          ziel,
          vorhandeneBelege: belege?.qualifizierteBelege ?? 0,
          erforderlicheBelege: minimum,
          rueckfrage: `Soll ${row.termLabel} trotz nur ${belege?.qualifizierteBelege ?? 0} qualifizierten Belegen dem Ziel ${ziel} zugeordnet werden?`,
        },
      );

    const betroffene = [
      ...rowsForTerm(this.store, row.term, 'konflikt'),
      ...rowsForTerm(this.store, row.term, 'offen'),
    ];
    const vorher = new Map(betroffene.map((eintrag) => [eintrag.id, zustand(eintrag)]));
    const ergebnis = this.store.resolveConflict(row.id, ziel, actor.id, input.begruendung);
    const ids = [...new Set([...ergebnis.affectedIds, ergebnis.chosenId])];
    this.store.recordAudit(
      ids.map((id) =>
        auditEintrag(
          this.store.repoId,
          this.row(id),
          actor,
          'konflikt_aufloesen',
          input.begruendung,
          vorher.get(id) ?? {},
          zustand(this.row(id)),
        ),
      ),
    );
    const gewaehlt = this.row(row.id);
    const verbleibend = rowsForTerm(this.store, row.term)
      .filter((eintrag) => eintrag.id !== row.id && ['offen', 'konflikt'].includes(eintrag.status))
      .map((eintrag) => zielInfo(this.plan(), eintrag.targetCode));
    const veroeffentlicht = rowsForTerm(this.store, row.term)
      .filter(
        (eintrag) => ['angenommen', 'automatisch'].includes(eintrag.status) && eintrag.commitSha,
      )
      .map((eintrag) => ({
        ...zielInfo(this.plan(), eintrag.targetCode),
        commitSha: eintrag.commitSha,
      }));
    const pruefung = freigabePruefung(gewaehlt, this.plan());
    return {
      ok: true,
      id: row.id,
      gewaehltesZiel: zielInfo(this.plan(), ziel),
      betroffeneIds: ids,
      neuerStatus: gewaehlt.status,
      verbleibendeAlternativen: verbleibend,
      bereitsVeroeffentlichteZuordnungen: veroeffentlicht,
      freigabefaehig: pruefung.freigabefaehig,
      freigabehindernisse: pruefung.blocker.map((blocker) => blocker.nachricht),
      version: versionsStand(gewaehlt, this.plan()),
      naechsterSchritt: pruefung.freigabefaehig
        ? 'lernvorschlaege_vorschau'
        : 'lernvorschlag_details',
      hinweis: 'Die Entscheidung allein erzeugt keinen Commit.',
    };
  }

  vorschau(ids: readonly string[], actor: LearningActor): Record<string, unknown> {
    this.requireEnabled();
    this.requireEditor(actor);
    const plan = this.plan();
    const auswahl = this.ids(ids);
    const aenderungen: Array<Record<string, unknown>> = [];
    const blocker: Array<{ id: string; code: string; nachricht: string }> = [];
    for (const id of auswahl) {
      const row = this.row(id);
      const pruefung = freigabePruefung(row, plan);
      if (!pruefung.freigabefaehig)
        for (const eintrag of pruefung.blocker)
          blocker.push({ id, code: eintrag.code, nachricht: eintrag.nachricht });
      else
        for (const aenderung of pruefung.aenderungen)
          if (aenderung.kind === 'stichwort')
            aenderungen.push({ id, ...aenderung, ziel: zielInfo(plan, aenderung.targetCode) });
    }
    return {
      ok: true,
      ids: auswahl,
      snapshot: this.snapshotInfo(),
      aenderungen,
      blocker,
      freigabefaehig: blocker.length === 0,
      aenderungenGeplant: aenderungen.length,
      naechsterSchritt:
        blocker.length === 0 ? 'lernvorschlaege_uebernehmen' : 'lernvorschlag_details',
      hinweis: 'Die Vorschau ändert weder den lokalen Stand noch das Datenrepository.',
    };
  }

  async uebernehmen(
    input: UebernehmenInput,
    actor: LearningActor,
  ): Promise<Record<string, unknown>> {
    this.requireEnabled();
    this.requireEditor(actor);
    const plan = this.plan();
    if (!plan) throw new LearningFehler('DATENBESTAND_FEHLT', 'Datenbestand nicht verfügbar.');
    const ids = this.ids(input.ids);
    const rows = ids.map((id) => {
      const row = this.row(id);
      this.requireVersion(row, input.erwarteteVersionen?.[id], plan);
      return row;
    });
    const neu: SuggestionRow[] = [];
    const bereits: SuggestionRow[] = [];
    const blocker: Array<{ id: string; code: string; nachricht: string }> = [];
    for (const row of rows) {
      if (['angenommen', 'automatisch'].includes(row.status) && row.commitSha) {
        bereits.push(row);
        continue;
      }
      const pruefung = freigabePruefung(row, plan);
      if (!pruefung.freigabefaehig)
        for (const eintrag of pruefung.blocker)
          blocker.push({ id: row.id, code: eintrag.code, nachricht: eintrag.nachricht });
      else neu.push(row);
    }
    if (blocker.length > 0)
      throw new LearningFehler(
        'NICHT_FREIGABEFAEHIG',
        'Die Auswahl enthält nicht freigabefähige Vorschläge; es wurde kein Commit erzeugt.',
        { blocker },
      );
    const statusProId = (
      sha: string | null,
    ): Array<{
      id: string;
      status: string;
      commitSha: string | null;
      wiederholt: boolean;
    }> =>
      [...neu, ...bereits].map((row) => ({
        id: row.id,
        status: row.status,
        commitSha: sha ?? row.commitSha,
        wiederholt: bereits.includes(row),
      }));
    if (neu.length === 0) {
      return {
        ok: true,
        wiederholung: true,
        commitSha: bereits[0]?.commitSha ?? null,
        kannNeuenCommitErzeugen: false,
        statusProId: statusProId(null),
        aktiverSnapshot: this.snapshotInfo(),
        sync: this.syncZustand(),
        hinweis: 'Alle Vorschläge sind bereits übernommen; es wurde kein zweiter Commit erzeugt.',
      };
    }
    const changes = neu.map(
      (row) => ({ kind: 'stichwort', term: row.termLabel, targetCode: row.targetCode }) as const,
    );
    let sha: string;
    try {
      sha = await publishLearningChange(this.config, changes);
    } catch (error) {
      const nachricht = error instanceof Error ? error.message : 'Git-Übernahme fehlgeschlagen.';
      this.store.setState(nachricht);
      throw new LearningFehler('GIT_FEHLER', nachricht, { blocker: [] });
    }
    this.store.recordManualCommit(
      neu.map((row) => row.id),
      sha,
      actor.id,
    );
    this.store.recordAudit(
      neu.map((row) =>
        auditEintrag(
          this.store.repoId,
          this.row(row.id),
          actor,
          'uebernehmen',
          input.begruendung,
          zustand(row),
          zustand(this.row(row.id)),
          sha,
        ),
      ),
    );
    return {
      ok: true,
      wiederholung: false,
      commitSha: sha,
      kannNeuenCommitErzeugen: false,
      statusProId: statusProId(sha),
      lokaleEntscheidungen: {
        hinweis: 'Prüfentscheidungen werden lokal gespeichert und lösen keinen Git-Commit aus.',
      },
      gitVeroeffentlichung: { commitSha: sha, aenderungen: changes.length },
      aktiverSnapshot: this.snapshotInfo(),
      sync: this.syncZustand(),
      hinweis:
        'Der Git-Commit ist aktiviert, sobald der signierte Webhook den Snapshot aktualisiert hat.',
    };
  }
}

function rowsForTerm(
  store: LearningStore,
  term: string,
  status?: string,
): readonly SuggestionRow[] {
  return store
    .list({ art: 'stichwort' })
    .filter((row) => row.term === term && (status === undefined || row.status === status));
}
