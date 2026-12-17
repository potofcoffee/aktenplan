# Ablage-Orchestrierung (Issue #9, Teil 1)

Die Anwendung kann Dokumente, E-Mails und Dateien quellenunabhängig klassifizieren und daraus kontrollierte Ablageaktionen planen. Der YAML-Aktenplan bleibt die einzige Quelle fachlicher Aktenzeichen. Inhalte verbleiben in ihren Speichersystemen; die Anwendung speichert weder Texte noch Zugangsdaten in der Auftragsverwaltung.

Dieser Stand umsetzt den gemeinsamen Klassifikationskern und die Auftragsverwaltung. Die quellspezifischen Meilensteine Gmail, IMAP, Paperless-Speicherpfade und NAS-Wege sowie schreibende MCP-Werkzeuge sind eigene, verlinkte Teil-Issues und noch nicht Bestandteil.

## Aktivierung

Die Funktion ist standardmäßig aus. Für die Klassifikation wird derselbe Mistral-Schlüssel wie für den optionalen Klassifikationsdienst verwendet; ein zweiter KI-Anbieter ist nicht nötig.

```dotenv
ABLAGE_ENABLED=true
MISTRAL_API_KEY=<Upstreamschlüssel>
ABLAGE_STRATEGIE=nur-klassifizieren
ABLAGE_MAX_PARALLEL=1
```

Für echte Dateiablagen zusätzlich zwei absolute Verzeichnisse angeben:

```dotenv
ABLAGE_DATEI_QUELLE=/srv/eingang
ABLAGE_DATEI_ZIEL=/srv/ablage
ABLAGE_STRATEGIE=nur-dateiablage
```

Beide Pfade müssen im Container existieren und für die Anwendungs-UID beschreibbar bzw. lesbar sein. Ohne Zielverzeichnis werden Dateiablage-Aufträge nicht ausgeführt, sondern zur manuellen Prüfung gegeben.

## Strategien

| Strategie            | Verhalten                                                                 |
| -------------------- | ------------------------------------------------------------------------- |
| `nur-klassifizieren` | Nur Aktenzeichen und Metadaten bestimmen; keine Zielsystemänderung.       |
| `nur-dateiablage`    | Zusätzlich Ablage im konfigurierten Zielverzeichnis.                      |
| `nur-paperless`      | Paperless-Zuordnung; derzeit ohne konfiguriertes Ziel → manuelle Prüfung. |
| `beides`             | Dateiablage und Paperless-Zuordnung.                                      |
| `manuelle-pruefung`  | Ergebnis wird grundsätzlich einer Person zur Prüfung vorgelegt.           |

Papierkorb-, Spam- und Entwurfsordner werden von der Dateiquelle nicht verarbeitet; es werden nur ausdrücklich im Eingangsordner liegende Text-, Markdown-, CSV- und E-Mail-Dateien gelesen. Dateiformat allein entscheidet nicht über die Archivwürdigkeit.

## Aufträge

Die Oberfläche `/auftraege` ist passkey-geschützt und in der Navigation verlinkt. Dort lassen sich Aufträge anlegen, pausieren, fortsetzen und abbrechen; die Detailansicht zeigt Status, Aktionen und Protokoll. Formularaktionen prüfen Herkunft und CSRF-Token. Ohne gültige Sitzung und ohne Aktivierung gibt es keinen Zugriff.

Ein Auftrag besteht aus Quellart, Quellkennung, Objektkennung, Profil, Zweck (`eingang` oder `aufraumen`) und Strategie. Das Quellobjekt wird zum Verarbeitungszeitpunkt erneut aus der Quelle geladen; die Datenbank enthält nur Referenzen. Für denselben Zweck und dieselbe Quellreferenz existiert höchstens ein Auftrag. Laufende Archivpflege hat Vorrang vor Altbestandsaufträgen.

- **Eingang** (`eingang`) ist für die kontinuierliche Verarbeitung ausdrücklich konfigurierter Eingangsbereiche gedacht.
- **Altbestand** (`aufraumen`) wird nur ausdrücklich gestartet und ist unabhängig von der Browser-Sitzung steuerbar.

Der Arbeiter läuft im Server alle zwei Sekunden. Nach einem Neustart werden unterbrochene Aufträge automatisch wieder aufgenommen. Fehler führen mit exponentiellem Backoff (bis eine Stunde) zum erneuten Versuch, danach zum endgültigen Fehlerstatus. Bereits klassifizierte Objekte werden übersprungen.

## Trockenlauf und Freigabe

Ein Trockenlauf ist voreingestellt. Er erzeugt einen vollständigen Aktionsplan und ein Protokoll, verändert aber keine Zielsysteme und benötigt keine Freigabe. Für echte Ablagen muss die Freigabe im Formular ausdrücklich gesetzt werden; sie ist auf Administratoren beschränkt, wird dem freigebenden Nutzerkonto zugeordnet und im Audit-Log festgehalten. Ohne Freigabe bleibt der Auftrag im Status `pruefung`.

## Aktenzeichen und Pfade

Jedes Klassifikationsergebnis wird gegen den aktuell aktiven Snapshot geprüft. Nicht vorhandene Codes werden nie übernommen. Für Ablagestrategien ist eine konkrete Einzelakte nötig; Gruppen und Sachgruppen führen zur Prüfung. Der Zielpfad wird ausschließlich aus den Codes und bereinigten Bezeichnungen der Hierarchie gebildet, zum Beispiel `P2 - Gesundheit/P21 - Medizinische Versorgung/P21.1 - …`. Pfadausbruch, Sonderzeichen und Überschreiben vorhandener Dateien sind ausgeschlossen: Bei identischem Inhalt wird die vorhandene Ablage erkannt, bei unterschiedlichem Inhalt erhält die neue Datei ein eindeutiges Suffix. Die Quelldatei bleibt immer erhalten.

## Protokoll und MCP

Alle Statuswechsel, Freigaben und Aktionen werden im Audit-Log gespeichert, ohne Inhalte, Namen oder Geheimnisse. Autorisierte MCP-Clients können über `liste_auftraege`, `auftrag_details` und `auftrag_protokoll` lesend auf Aufträge zugreifen; der bestehende OAuth-Scope `aktenplan.read` und der Widerruf von Freigaben und Konten gelten unverändert. Änderungen sind ausschließlich über die passkey-geschützte Oberfläche möglich.

## Grenzen und Ausblick

- Gmail und IMAP sind noch nicht angebunden; OAuth für Postfächer, Label- und Ordnerhierarchien sowie UIDVALIDITY-Behandlung fehlen.
- Paperless-Speicherpfade und der Import archivwürdiger Anhänge sind noch nicht angebunden. `nur-paperless` und `beides` planen die Aktion, führen sie aber ohne Zieladapter nicht aus.
- Die Dateiquelle unterstützt zunächst lokale Textdateien und `.eml`-Dateien; PDF-Textgewinnung und gemountete NAS-Speicher mit Schreibzugriff folgen in eigenen Teilen.
- Schreibende MCP-Werkzeuge benötigen einen eigenen Freigabescope und sind bewusst zurückgestellt.
- Ein quellenübergreifender Metadatenindex ist nicht enthalten; bestehende Zugriffsbeschränkungen werden nicht umgangen.

Details zur Architekturentscheidung: [ADR 0008](adr/0008-ablage-orchestrierung.md). Technische Einrichtung: [Konfiguration](betrieb/konfiguration.md#ablage-orchestrierung-issue-9).
