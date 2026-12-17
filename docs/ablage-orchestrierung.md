# Ablage-Orchestrierung (Issue #9)

Die Anwendung klassifiziert Dokumente, E-Mails und Dateien quellenunabhängig und plant daraus kontrollierte Ablageaktionen. Der YAML-Aktenplan bleibt die einzige Quelle fachlicher Aktenzeichen. Inhalte verbleiben in ihren Speichersystemen; die Auftragsverwaltung speichert weder Texte noch Zugangsdaten im Klartext.

Die Umsetzung umfasst den gemeinsamen Klassifikationskern, die Auftragsverwaltung, Gmail-, IMAP-, Paperless- und Dateiadapter, Kosten- und Tokenlimits, einen Scheduler, schreibende MCP-Werkzeuge mit eigenem Scope und eine quellenübergreifende Aktenansicht. Alle Funktionen sind standardmäßig deaktiviert.

## Aktivierung und Quellen

```dotenv
ABLAGE_ENABLED=true
KI_BASE_URL=https://api.mistral.ai/v1
KI_API_KEY=<Upstreamschlüssel>
ABLAGE_STRATEGIE=nur-klassifizieren
ABLAGE_MAX_PARALLEL=1
```

| Quelle           | Aktivierung                                                             | Verhalten                                                                                                              |
| ---------------- | ----------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| Manuell          | immer verfügbar                                                         | Titel und Text werden nur transient im Arbeitsspeicher gehalten.                                                       |
| Datei/NAS        | `ABLAGE_DATEI_QUELLE`, optional `ABLAGE_DATEI_ZIEL`                     | Text, Markdown, CSV, E-Mail-Dateien und – bei `ABLAGE_PDF_TEXT=true` – PDF-Dateien aus einem absoluten Eingangsordner. |
| Gmail            | Postfach unter `/postfaecher` oder Google-OAuth-Client aus der Umgebung | Archivierte Nachrichten ohne INBOX oder ausdrücklich benannte Eingangslabels.                                          |
| IMAP             | Postfach unter `/postfaecher` oder `ABLAGE_IMAP_*` aus der Umgebung     | TLS-Verbindung, konfigurierbarer Archivordner, UIDVALIDITY-Prüfung.                                                    |
| Paperless (Ziel) | `ABLAGE_PAPERLESS_URL` und Token                                        | Rest-API; keine direkten Schreibzugriffe auf den Medienbestand.                                                        |

Zugangsdaten werden mit AES-256-GCM verschlüsselt, wobei der Schlüssel über HKDF aus `ABLAGE_CREDENTIAL_SECRET` abgeleitet wird. Es wird keine eigene Kryptografie entworfen. Tokens erscheinen weder in der Datenbank im Klartext noch in Logs, Aufträgen oder Exporten.

## Strategien

| Strategie            | Verhalten                                                                                    |
| -------------------- | -------------------------------------------------------------------------------------------- |
| `nur-klassifizieren` | Nur Aktenzeichen und Metadaten bestimmen; keine Zielsystemänderung.                          |
| `nur-dateiablage`    | Zusätzlich Ablage im Zielverzeichnis oder – bei IMAP – Verschieben in einen Aktenplanordner. |
| `nur-paperless`      | Paperless-Zuordnung bzw. bestätigter Anhangsimport.                                          |
| `beides`             | Dateiablage und Paperless-Zuordnung; bei E-Mails zusätzlich hierarchische Labels.            |
| `manuelle-pruefung`  | Ergebnis wird grundsätzlich einer Person vorgelegt.                                          |

Die KI entscheidet nie über Aktionen oder Rechte. Die Aktionsplanung prüft das Aktenzeichen erneut gegen den Snapshot, verlangt für Ablagestrategien eine konkrete Einzelakte und respektiert konfigurierte Zielverfügbarkeit, Freigabe und Trockenlauf.

## Aufträge, Scheduler und Limits

Die Oberfläche `/auftraege` ist passkey-geschützt. Aufträge können angelegt, pausiert, fortgesetzt und abgebrochen werden; Detailansicht und Protokoll zeigen Status, Fortschritt, Tokenverbrauch, geschätzte Kosten und Aktionen. Formularaktionen prüfen Herkunft und CSRF-Token. Altbestandsaufträge (`aufraumen`) werden nur ausdrücklich gestartet; der Scheduler meldet ausschließlich neue Objekte aus konfigurierten Eingangsbereichen als `eingang`.

- `ABLAGE_SCHEDULER_INTERVALL` (Sekunden, mindestens 60) steuert die Eingangsprüfung; `0` schaltet sie aus.
- `ABLAGE_BATCH_GROESSE` begrenzt die Zahl neuer Aufträge je Lauf.
- `ABLAGE_MAX_PARALLEL` begrenzt die gleichzeitige Verarbeitung; laufende Archivpflege hat Vorrang.
- `ABLAGE_TOKENLIMIT_PRO_AUFTRAG` verhindert eine KI-Übermittlung bei zu langem Text ohne dass dieser gespeichert wird.
- `ABLAGE_KOSTENLIMIT_EURO` beendet neue Aufträge bei Erreichen des Tagesbudgets. Die Kosten sind eine transparent dokumentierte Schätzung, keine Abrechnung.

Idempotenz ergibt sich aus der eindeutigen Quellreferenz plus Zweck. Checkpoints, exponentiellem Backoff, Pause/Fortsetzen/Abbruch und Wiederaufnahme nach Neustart sind persistent. Bereits klassifizierte Nachrichten werden übersprungen; eine erneute Klassifikation ist nur über einen ausdrücklich angelegten Auftrag möglich.

## Gmail und IMAP

Beliebig viele Postfächer werden von Administration unter `/postfaecher` angelegt; der Google-OAuth-Client (`ABLAGE_GMAIL_CLIENT_*`, `ABLAGE_GMAIL_REDIRECT_URI`) ist installationsweit und wird einmalig in der `.env` gesetzt. Jedes Postfach hat ein eigenes Prüfintervall in Minuten (`0` = aus) und eine eigene Batch-Größe; die Umgebungsvariablen `ABLAGE_SCHEDULER_INTERVALL` und `ABLAGE_BATCH_GROESSE` bleiben als Rückfall für die Dateiquelle erhalten. Die Schaltfläche **Testnachricht** legt die erste ausstehende Nachricht eines Postfachs als Trockenlauf-Auftrag an. Ein weiteres Gmail-Postfach aus der Umgebung bleibt nur als Rückfall erhalten. Quelle und Ziel werden je Quellkennung (`kind:sourceId`) aufgelöst, sodass zwei Gmail- oder IMAP-Konten sicher nebeneinander laufen. Eine vollständige Funktionliste und die Sicherheitsinvarianten stehen in [E-Mail-Klassifizierung](e-mail-klassifizierung.md); die Architekturentscheidung in [ADR 0012](adr/0012-postfaecher-und-konfiguration.md).

Gmail-OAuth läuft über Authorization Code mit PKCE und `access_type=offline`. Der OAuth-State trägt die Postfachkennung; das Trennen einer Freigabe wirkt nur auf dieses Postfach. Nur Administratoren dürfen ein Postfach verbinden oder trennen. Der Modus `archiviert` schließt INBOX, Spam, Papierkorb und Entwürfe aus; der Modus `labels` nutzt `ABLAGE_GMAIL_LABELS`. Nachrichten werden auf Nachrichtenebene mit stabiler ID und Synchronisationszustand verarbeitet. Der aktuelle Zustand wird vor jeder Änderung erneut gelesen. Es gibt keine Löschung und keine eigenmächtige INBOX-Bereinigung; die Entscheidung über „erledigt" bleibt beim Menschen.

Hierarchische Labels werden aus Code und Klartextbezeichnung des Aktenplans gebildet und nur hinzugefügt. Bestehende Labels bleiben erhalten. Paperless-Statuslabels aus `ABLAGE_PAPERLESS_STATUS_LABELS` verhindern eine erneute Bearbeitung bereits erledigter Nachrichten. Archivwürdige Anhänge werden nur nach Dublettenprüfung per Hash und bestätigtem Import an Paperless übergeben; die Quelle bleibt erhalten.

IMAP nutzt ausschließlich TLS. Ordner werden aus dem Aktenplan abgeleitet; vor dem Verschieben werden UID und UIDVALIDITY gegen den gespeicherten Zustand geprüft. Bei einem Wechsel wird die Nachricht zur Prüfung zurückgegeben statt verschoben. Es werden keine Nachrichten gelöscht.

## Paperless und Dateiablage

Paperless-Speicherpfade werden aus der YAML-Hierarchie abgeleitet und über die REST-API angelegt. Aktenzeichen und Datum werden als benutzerdefinierte Felder gesetzt und nach dem Schreiben verifiziert. Bestehende Tags bleiben erhalten, ACL-Freigabe wird nie vergeben, und `originals`/`archive` verwaltet ausschließlich Paperless.

Die Dateiablage benennt Ordnerrückgaben aus Codes und bereinigten Bezeichnungen. Bei identischem Inhalt wird die vorhandene Ablage erkannt, bei unterschiedlichem Inhalt ein eindeutiges Suffix vergeben. Die Quelldatei bleibt immer erhalten; Entfernen wäre nur mit einer ausdrücklich konfigurierten Freigabe möglich und ist derzeit nicht vorgesehen. Hashgleiche Inhalte werden nie automatisch gelöscht.

## Aktenansicht

Bei `ABLAGE_INDEX_ENABLED=true` zeigt `/aktenansicht` einen quellenübergreifenden Überblick über klassifizierte Objekte mit Aktenzeichen, Titel, Datum, Quelle und Link zum Originalsystem. Zugriffsbeschränkte Einträge und Einträge mit ACL-Tag sind ausschließlich für die Administration sichtbar; bestehende Zugriffsrechte werden nicht umgangen.

## Protokoll und MCP

Alle Statuswechsel, Freigaben und Aktionen werden im Audit-Log gespeichert, ohne Inhalte, Namen oder Geheimnisse. Lesende Werkzeuge (`liste_auftraege`, `auftrag_details`, `auftrag_protokoll`) nutzen den Scope `aktenplan.read`. Bei `ABLAGE_MCP_SCHREIBEN=true` steht unter `/mcp/verwaltung` ein zweiter Endpunkt mit dem Scope `aktenplan.verwalten` bereit: `auftrag_anlegen`, `auftrag_pausieren`, `auftrag_fortsetzen` und `auftrag_abbrechen`. Auch dort ist ein Trockenlauf voreingestellt; eine Freigabe setzt Administratorrecht voraus. Widerrufene Konten und Freigaben verlieren sofort den Zugriff.

## Verifikation

`./aktenplan check` besteht vollständig mit 252 Unit-Tests. Neben positiven Adaptertests gibt es negative Tests für manipulierte Verschlüsselung, falsche OAuth-Zustände, geänderte UIDVALIDITY, fehlende Freigabe, manipulierte Aktenzeichen, Token- und Kostenlimits sowie abgelehnte CSRF-/Herkunftsprüfungen. Details zur Architekturentscheidung: [ADR 0008](adr/0008-ablage-orchestrierung.md).
