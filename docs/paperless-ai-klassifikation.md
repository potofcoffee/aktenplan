# Paperless-AI-Klassifikation

## Zweck und Grenzen

Die optionale Integration stellt Paperless-AI 4.11.0 unter `/v1` einen eng begrenzten OpenAI-kompatiblen Anbieter bereit. Aktenplan analysiert den übergebenen OCR-Text mit Mistral und dem aktiven, validierten YAML-Snapshot. Paperless-AI bleibt für Dokumentzugriff, Vorschau und Speicherung zuständig. Aktenplan benötigt dafür weder Paperless-Zugangsdaten noch Git-Schreibrechte.

Die Funktion ist standardmäßig aus. Sie verarbeitet bei jeder Analyse den vollständigen empfangenen OCR-Text im Arbeitsspeicher. OCR, Dateiname, Prompts und Antworten werden nicht gespeichert. An Mistral werden ausschließlich strukturierte, datenminimierte Fakten und eine kleine Liste gültiger Aktenplankandidaten gesendet; der vollständige Aktenplan und der vollständige OCR-Text gehen nicht in die zweite KI-Stufe. Technische Logs enthalten Laufzeit, Tokenzahlen, Kandidatenzahl, Status und Snapshot-Commit, keine Dokumentinhalte oder Modellantworten.

Die Eingabeform und das Modellprofil richten sich nach dem getesteten Paperless-AI-Vertrag 4.11.0 und dessen [Dokumentation](https://github.com/clusterzx/paperless-ai/tree/v4.11.0/docs/guide). Der Aktenplan selbst folgt dem tatsächlichen YAML-Schema aus [yaml-schema.md](yaml-schema.md); er wird nicht aus Beispielen oder Dokumenttexten ergänzt.

Der Adapter deckt nur Modellliste, Verbindungstest und nicht streamende Dokumentanalyse ab. Archivchat, Embeddings und allgemeine Workflow-Fragen werden damit nicht unterstützt. Ein HTTP-Fehler kann von Paperless-AI erneut versucht und als Fehlversuch gezählt werden. `classification_review_required` erzeugt keine garantierte eigene Prüfwarteschlange.

## Konfiguration

Die Konfiguration gehört in die geschützte `.env` des Aktenplan-Dienstes. `.env.example` enthält leere Geheimnisse. Niemals Schlüssel in Git, Tickets, Prompts oder Logs eintragen.

| Variable                     | Bedeutung                                                                                 |
| ---------------------------- | ----------------------------------------------------------------------------------------- |
| `CLASSIFIER_ENABLED`         | `true` registriert `/v1/models` und `/v1/chat/completions`; Standard `false`              |
| `CLASSIFIER_TOKEN`           | Eigenständiger Paperless-Dienstschlüssel, mindestens 32 Zeichen                           |
| `MISTRAL_API_KEY`            | Schlüssel für den fest vorgegebenen Upstream `https://api.mistral.ai/v1/chat/completions` |
| `CLASSIFIER_MODEL`           | Internes Mistral-Modell; Standard `mistral-small-latest`                                  |
| `CLASSIFIER_MAX_CANDIDATES`  | Obergrenze fachlicher Kandidaten; Standard `12`, zulässig `1` bis `30`                    |
| `CLASSIFIER_ARCHIVE_MEMBERS` | Geschützte JSON-Liste zulässiger Personen-/Familienbezeichnungen, z. B. `[]`              |
| `CLASSIFIER_ALIASES`         | Geschütztes JSON-Objekt von belegter Eingabebezeichnung zum Titelnamen, z. B. `{}`        |
| `CLASSIFIER_ARCHIVE_FAMILY`  | Name der Archivfamilie für gemeinsame Familienbezüge; Standard leer                       |
| `CLASSIFIER_TEMPERATURE`     | Explizite Temperatur beider KI-Stufen; Standard `0`, zulässig `0` bis `2`                 |

Erzeuge einen eigenen Zufallsschlüssel, etwa mit `openssl rand -hex 32`, und trage ihn ausschließlich als `CLASSIFIER_TOKEN` ein. Bewahre ihn in einem Secret-Store auf. Für Rotation einen neuen Schlüssel in beiden Diensten gleichzeitig eintragen, Aktenplan neu starten und danach den alten Schlüssel verwerfen. Zum Deaktivieren `CLASSIFIER_ENABLED=false` setzen, den Container neu starten und den Paperless-Schlüssel widerrufen. Den Mistral-Schlüssel danach aus dem Dienst-Secret entfernen, wenn keine andere Funktion ihn nutzt.

Bei aktivierter Funktion prüft der Start Token und Mistral-Schlüssel sowie die JSON-Konfiguration. Der Dienst verwendet keine Request-URL oder frei übermittelten JSON-Schemas für den Mistral-Aufruf. Ein geheimer Token für Export, Anmeldung, MCP oder OAuth ist nicht gleichberechtigt und funktioniert hier nicht.

## Temperatur und Reproduzierbarkeit

`CLASSIFIER_TEMPERATURE` gilt ausdrücklich für beide KI-Stufen und wird in jeder tatsächlich ausgehenden Mistral-Anfrage als Feld `temperature` gesetzt; der Standard ist `0`. Die von Paperless-AI im Chat-Request übermittelte Temperatur wird nicht übernommen und nicht an den Provider weitergeleitet. Ein Test prüft den tatsächlichen Request-Body und verhindert, dass eine Temperatureinstellung nur angenommen wird. Temperatur `0` verbessert die Reproduzierbarkeit, garantiert aber keine identischen Antworten; deshalb bleiben Wiederholungen im Playground möglich.

## Fachlicher Ablauf

1. Der Eingaberahmen wird exakt auf `Today's date`, optional `Original file name` und `Document content` geprüft. Unbekannte Formate führen zu HTTP 400. Innere Anführungszeichen bleiben im Text erhalten.
2. **Erste KI-Stufe – Fakten und Orientierung:** Der Extraktionsstufe werden eine dynamisch aus dem fixierten Snapshot erzeugte kompakte Übersicht aller Hauptgruppen und Sachgruppen (Aktenzeichen, Bezeichnung, Hierarchie; keine Unterpositionen, Einzelakten oder Stichwortlisten), eine datensparsame Liste bekannter Archivpersonen und Namensvarianten sowie die auf Metadatenhinweise gekürzten Paperless-AI-Hinweise übergeben. Die Antwort enthält primäres Hauptanliegen, getrennte abstrakte und konkrete Suchbegriffe, Dokumentart samt Synonymen, bis zu drei validierte Sachgruppen mit Begründung, Nebeninformationen, Personenrollen, Ausstellungsdatum und Termine. Die Übersicht wird bei Bedarf gekürzt; die Kürzung wird im Trace ausgewiesen.
3. **Archivperspektive:** Die Anweisung stellt klar, dass aus Sicht der archivierenden Personen klassifiziert wird. Persönliche Gehaltsabrechnungen, medizinische Unterlagen, private Verträge und persönliche Kopien beruflich veranlasster Erstattungsbelege sind privater Archivkontext; ein beruflicher Bezug allein macht kein Dokument ausschließlich dienstlich. Betroffene Archivperson, Empfänger, Absender, Aussteller und sonstige Personen werden getrennt betrachtet. `subjects` enthält keine Sachbegriffe und keine beteiligten Dritten.
4. **Robuste Validierung:** Kritische Angaben (Hauptanliegen, Dokumentdatum, Sprache, Richtung) bleiben zwingend. Optionale Angaben werden deterministisch repariert: Suchbegriffe werden dedupliziert, abstrakte Begriffe vor Nebendetails priorisiert und auf zwölf begrenzt; überlange Freitexte werden gekürzt; ungültige Uhrzeiten und nicht zuordenbare Terminarten führen zum Verwerfen des betroffenen Termins; vergangene Ereignisse werden keine Termine; ungültige einzelne Listeneinträge entfallen; fehlende optionale Daten werden nicht erfunden. Ungültige Sachgruppen werden verworfen und als Diagnosewarnung ausgewiesen. Alle Reparaturen erscheinen als datenschutzgerechte Warnungen ohne Rohwerte. Ein nicht reparierbarer Extraktionsfehler führt kontrolliert zum technischen Fehler; es gibt bewusst keinen unbegrenzten Wiederholungslauf.
5. **Kandidatensuche:** Drei unabhängige Wege werden zusammengeführt und dedupliziert: (A) hierarchische Suche aus den gültigen Sachgruppen samt Unterpositionen und passender Einzelakten, (B) lexikalische Suche aus Hauptanliegen, Dokumentart, Synonymen, abstrakten und konkreten Begriffen sowie Objekten, (C) gezielte Suche nach Einzelakten bei konkretem Objektbezug. Ein einzelner Suchweg darf höchstens die Hälfte der Kandidatenplätze belegen; übergeordnete Positionen bleiben im Angebot, wenn keine spezifischere Position hinreichend belegt ist. Einzelakten werden nur bei belegtem Objektbezug bevorzugt.
6. **Lexikalische Gewichtung:** Hauptanliegen und Dokumentart wiegen deutlich schwerer als Nebeninformationen. Bewertet werden Übereinstimmung mit dem Hauptanliegen, der Dokumentart, spezifischen Stichwörtern, abstrakten Fachbegriffen, konkreten Objekten, der hierarchischen Vorauswahl und nebensächlichen Erwähnungen. Die Bewertung nutzt Wortgrenzen, einfache deutsche Komposita, Synonymgruppen und das Stichwortregister; ein mehrfaches Auftreten desselben Konzepts zählt nur einmal. `Krankenversicherung` erzeugt dadurch keinen Treffer für `Kraftfahrzeugversicherung`. Die Gewichtung dient nur der Kandidatenermittlung und Priorisierung, nicht der fachlichen Entscheidung.
7. **Zweite KI-Stufe – fachliche Entscheidung:** Sie erhält nur Hauptanliegen, Dokumentart, relevante abstrakte und konkrete Sachbegriffe, vorgeschlagene Sachgruppen, objektbezogenen Kontext und die begrenzte Liste gültiger Kandidaten mit vollständigem hierarchischem Pfad. Kein vollständiger OCR-Text, keine Personennamen, vollständigen Anschriften oder Geldbeträge. Der Prompt erläutert allgemeine Prinzipien (Gehaltsabrechnung bleibt Gehaltsabrechnung trotz Versicherungsbeiträgen; Mietvertrag ist von Kauf und Leasing zu unterscheiden; Befundberichte werden anhand ihrer Dokumentfunktion eingeordnet), ohne daraus feste Regeln für einzelne Dokumentarten zu machen. Die Antwort enthält Kandidaten-ID oder null, kurze Begründung, optionale Alternative und die Kennzeichnung verbleibender fachlicher Mehrdeutigkeit. Die KI darf keine Aktenzeichen erfinden.
8. **Abschließende Validierung:** Die bisherigen zwingenden Ablehnungsregeln (höchste Evidenz, eindeutig höchste Evidenz, mindestens zwei Evidenzpunkte) sind entfernt. Ein lexikalischer Gleichstand oder ein niedrigerer Score allein ist kein Ablehnungsgrund. Zwingend bleiben: Auswahl gehört zum Angebot, Aktenzeichen existiert exakt im fixierten Snapshot, keine erfundenen oder eigenmächtig normalisierten Codes, keine unbelegte Einzelakte, keine Klassifikation bei festgestellter Mehrdeutigkeit, Titel und Aktenzeichenfeld stimmen überein, erforderliche Metadaten sind gültig. Bei tatsächlichen Widersprüchen oder fehlender fachlicher Grundlage erfolgt weiterhin die manuelle Prüfung. Eine Zwangsklassifikation jedes Dokuments findet nicht statt.
9. **Metadaten:** Der Titel folgt `<Aktenzeichen>_<YYYYMMDD> <Nachname>, <Vorname> <Betreff>` und ist maximal 128 Zeichen lang. Der Betreff wiederholt keinen Personennamen; doppelte Namensangaben werden deterministisch entfernt, während fachlich relevante Namen anderer Personen erhalten bleiben. Ein gemeinsamer Familienbezug wird als `Familie <Name>` aus der geschützten Konfiguration dargestellt. Der Korrespondent enthält keine vollständige Postanschrift. Als Dokumentdatum gilt ausschließlich das Ausstellungsdatum. Termine sind nur zukünftige, handlungsrelevante Ereignisse; ganztägige Termine ohne Uhrzeit werden unterstützt.

Profil 1 benötigt im übermittelten `response_format.json_schema` zwingend `title`, `document_date` und ein Textfeld `Aktenzeichen` in `custom_fields`. Diese Produktentscheidung hält die Fachzuordnung sichtbar und überprüfbar; wenn Paperless-AI das Feld nicht anfordert, antwortet der Dienst mit einem Profilfehler. Feldnamen und Werte werden aus dem Request-Schema gelesen. Numerische Paperless-Feld-IDs sind nicht fest verdrahtet. Erlaubte Enum-Werte werden beachtet, unbekannte optionale Werte nur als zulässiger Leerwert ausgegeben. `language` beschreibt die Dokumentsprache. Wenn `events` im Schema vorhanden ist, liefert der Dienst belegte Termine im geforderten Format oder bei fehlenden Terminen ein leeres Array.

Der Dienst hält je Anfrage genau eine `PlanService`-Referenz. Ein gleichzeitig eintreffender Push-Webhook kann einen neuen Stand aktivieren: die laufende Analyse bleibt konsistent, die nächste Anfrage verwendet den neuen Snapshot. Ohne gültigen Snapshot findet keine Modellanfrage statt.

## Tokenbudgets und Verbrauch

| Eingabe                     | Begrenzung                                                          | Hinweis                                            |
| --------------------------- | ------------------------------------------------------------------- | -------------------------------------------------- |
| Kompakte Aktenplanübersicht | 12.000 Zeichen (etwa 3.000 Tokens)                                  | nur Hauptgruppen und Sachgruppen; Kürzung im Trace |
| Paperless-Metadatenhinweise | 2.000 Zeichen (etwa 500 Tokens)                                     | fachliche Anweisungen bleiben außen vor            |
| OCR-Text                    | unverändert, bis 100.000 Zeichen im Playground, 700.000 am Endpunkt | keine unbemerkte pauschale Kürzung                 |
| Kandidaten an Stufe 2       | konfigurierbar, Standard 12, je höchstens 10 Stichwörter            | vollständiger hierarchischer Pfad                  |

Der Trace weist eine grobe Schätzung (`Zeichen / 4`) und die vom Provider gemeldeten `prompt_tokens`/`completion_tokens` je Aufruf getrennt aus; die Schätzung ist kein Messwert. Die beiden Aufrufe einer erfolgreichen Klassifikation bleiben erhalten; es gibt keine zusätzlichen regulären KI-Aufrufe. Lange OCR-Texte werden nicht gekürzt, sondern vollständig übermittelt; ein Provider-Kontextfehler führt zu einem technischen Fehler und wird nicht durch stille Datenverluste verdeckt. Der tatsächliche Verbrauch hängt vom Modell, vom Dokument und von der Snapshotgröße ab und ist vor einem Pilot anhand echter, freigegebener Stichproben zu messen.

## Einrichtung in Paperless-AI

Nach einer gesonderten Betreiberfreigabe für einen Praxistest:

1. Aktenplan mit eigenem `CLASSIFIER_TOKEN` und `MISTRAL_API_KEY` aktivieren. Vor Freigabe den HTTPS-Reverse-Proxy und Zertifikat prüfen.
2. In Paperless-AI „OpenAI-kompatibel“ wählen; Basis-URL `https://aktenplan.christoph-fischer.de/v1`, Modell `aktenplan-classifier` und als Schlüssel ausschließlich den eigenen Aktenplan-Dienstschlüssel setzen. Der Mistral-Schlüssel gehört nur in Aktenplan.
3. Externe Daten in Paperless-AI ausschalten. Titel, Dokumentdatum und das Textfeld `Aktenzeichen` aktivieren. Automatik ausgeschaltet lassen.
4. Modellliste und Verbindungstest prüfen. Der Verbindungstest ist eine einzelne User-Nachricht `Reply with "OK".` mit `max_tokens=16`; Aktenplan macht dabei genau einen kleinen echten Upstream-Aufruf und klassifiziert kein Dokument.
5. In Aktenplan unter **Klassifikations-Playground** mit freigegebenen Beispielen und gleicher Feldkonfiguration testen. Je Fall Sollwert, Ergebnis, Prüfbedarf, Laufzeit und Tokenverbrauch dokumentieren. Mehrfachläufe und verschiedene Dokumentarten aufnehmen. Falsche gültige Codes, erfundene Codes und Enthaltungen getrennt zählen.
6. Anschließend eine freigegebene Testkopie speichern und Titel, Datum sowie Textfeld in Paperless-ngx erneut lesen. Paperless-AI kann trotz Ablehnung eines einzelnen Felds die übrigen Änderungen speichern. Einen solchen Feldfehler ausschließlich in einer isolierten Testinstanz provozieren. Der Adapter kann die Konsistenz des Speicherns durch Paperless-AI nicht garantieren.

Andere KI-Funktionen (Archivchat, Embeddings, generische Workflow-Fragen) gesondert prüfen; sie gehören nicht zu diesem Vertrag.

## Bedienung des Klassifikations-Playgrounds

Der Playground erscheint in der Navigation nur, wenn `CLASSIFIER_ENABLED=true` gesetzt ist. Die Seite und alle zugehörigen Routen benötigen eine aktive Passkey-Sitzung. Der Paperless-Bearer-Token gewährt keinen Playground-Zugriff. POST-Anfragen verlangen eine gleichursprüngliche Browserherkunft. Es gibt keine öffentliche Diagnose-API.

OCR-Text kann eingefügt oder als UTF-8-Textdatei bis 400 KB eingelesen werden. Die serverseitige Grenze liegt bei 100.000 Zeichen. Optional sind Dateiname, Referenzdatum (voreingestellt auf heute), Paperless-AI-Metadatenhinweise und erwartetes Aktenzeichen. Das erwartete Aktenzeichen dient ausschließlich der Auswertung und fließt weder in Prompts noch in die Kandidatensuche ein. Die Aktenplansuche schlägt ausschließlich vorhandene Snapshotpositionen vor. Vor dem Lauf weist die Seite auf die Übertragung an den konfigurierten Anbieter hin. Der Playground schreibt weder Dokumente noch Aktenplan und speichert keine Eingabe dauerhaft.

Ein Lauf verwendet denselben `classifyDocument`-Kern und denselben Provider wie der OpenAI-Endpunkt. Ein Trace-Collector erfasst Werte aus bereits ausgeführten Schritten; er fügt keine Modellaufrufe hinzu und ändert weder Ranking noch Ablehnungsregeln. Drei Wiederholungen laufen nacheinander; die Browseroberfläche kann sie abbrechen und zeigt KI-Auswahl, tatsächlich akzeptiertes Aktenzeichen, Abweichung, Sollwertvergleich, Ablehnungsgründe, Laufzeit und Tokenverbrauch nebeneinander. Eine vorgeschlagene, aber verworfene Position erscheint in der Vergleichstabelle ausdrücklich **nicht** als erfolgreiche Klassifikation.

### Diagnosewerte interpretieren

- **Eingabe/Vorverarbeitung:** Zeichenlängen von OCR und Zusatzhinweisen, grobe Eingabetokenschätzung, dokumentierte Kürzungen, Übersichtszeichen, Anzahl bereitgestellter Personen und Referenzdatum.
- **Sachgruppenvorauswahl:** vorgeschlagene, gültige und verworfene Sachgruppen samt Begründung sowie alle Normalisierungswarnungen.
- **Faktenextraktion:** Modellfelder samt Validierungsstatus und Zod-Pfad der Schemaverletzungen; jeder Modellaufruf zeigt Laufzeit, vom Provider gemeldete Tokens, Temperatur und Modell.
- **Kandidatensuche:** Suchanfragen, Treffer je Suchweg (hierarchisch/lexikalisch/Einzelakte), sortierbare Kandidaten mit Code, Bezeichnung, Hierarchie, Positionsart, Suchscore, gewichteter Einzelmerkmale, Gesamtranking, übereinstimmenden Stichwörtern/Elternbegriffen, auslösender Abfrage, Herkunft und Angebotsstatus. Ausgeschlossene Treffer und Kandidaten außerhalb des Suchlimits werden ausgewiesen.
- **Fachliche Auswahl:** angebotene Kurz-IDs, Modellwahl, Begründung, alternative ID, Mehrdeutigkeitskennzeichen, abgeleiteter Code, KI-Auswahl, akzeptiertes Aktenzeichen, Ablehnungsgründe und Antwortvalidierung.
- **Deterministische Validierung:** ausgeführte Regeln mit Ergebnis und Detail einschließlich der neuen Plausibilitätsprüfung; die alten Evidence-Ablehnungsregeln entfallen. Nach einem Abbruch übersprungene Regeln bleiben explizit markiert.
- **Technische Fehler:** `provider_unavailable`, `provider_authentication`, `rate_limit`, `timeout`, `invalid_model_response`, `extraction_schema_violation`, `selection_schema_violation` oder `internal_error` ordnen Fehler dem Aufrufschritt zu. Providerantworttexte, HTTP-Header und Geheimnisse werden nicht angezeigt.

### Diagnoseexport und Datenschutz

JSON und Markdown werden aus dem aktuellen Browserlauf erstellt und als Download angeboten; es erfolgt keine automatische Übermittlung. Der Standardexport lässt OCR, Dateiname, Prompts, vollständige Antworten, Fakten, Freitexte, Suchbegriffe, KI-Begründungen, Sachgruppenbegründungen, Prüfdetails und personenbezogene Ergebnisfelder weg; Codes, Zahlen, Feedback zu Suchwegen und datenschutzgerechte Normalisierungswarnungen bleiben erhalten. Ein zweistufig ausdrücklich bestätigter Faktenexport enthält zusätzlich Freitexte und kann personenbezogene Daten enthalten. Vor Weitergabe lokal prüfen. Export-POSTs und Seitenantworten sind `no-store`; Eingaben und Läufe landen weder in SQLite, URLs, Logs noch in persistentem Browser-Speicher.

### Reproduzierbare Regressionen

Die automatisierten Tests verwenden ausschließlich synthetische Dokumentformulierungen, synthetische YAML-Fixtures und simulierte Modellantworten. Enthalten sind unter anderem: ärztlicher Befundbericht ohne wörtliche Übereinstimmung mit `Befunde`, Fahrzeugmietvertrag mit Versicherungsbedingungen, Gehaltsabrechnung mit Krankenversicherungsbeiträgen und lexikalischem Gleichstand, mehr als zwölf Suchbegriffe, überlange Zeitangabe, ungültiger Einzeltermin, ganztägiger Termin, Anrede, mehrere erwähnte Personen mit nur einer Archivperson, Familienbezug, doppelter Name im Betreff, ungültige Sachgruppenvorauswahl, Einzelakte mit und ohne Objektbezug, echte Mehrdeutigkeit, nicht klassifizierbares Dokument, erfundenes Aktenzeichen, Schutz personenbezogener Identifikationsnummern, Temperatur im ausgehenden Provider-Request und die unveränderte Kompatibilität mit Paperless-AI 4.11.0. Keine echten Dokumenttexte, Steuer-IDs, Familiennamen oder Gesundheitsdaten aus produktiven Diagnoseläufen übernehmen. Für eine Reproduktion Modell, Commit des Snapshots, Referenzdatum, Dokumenttyp, Sollcode, Laufstatus und Token-/Laufzeitwerte festhalten. OCR und vollständige Prompts nicht in Git, Tickets oder Logs übernehmen.

## Verbleibende Einschränkungen

1. Lokale simulierte Modellantworten belegen weder einen Live-Modellzugang noch die tatsächliche Klassifikationsgüte.
2. Die hierarchische Vorauswahl und die lexikalische Gewichtung sind heuristisch; die fachliche Entscheidung bleibt bei der zweiten KI-Stufe, kann aber bei Widersprüchen zur manuellen Prüfung führen.
3. Kein automatischer Wiederholungsversuch bei nicht reparierbaren Extraktionsfehlern; der Playground erlaubt manuell bis zu drei Läufe.
4. Die Paperless-AI-Temperatur wird bewusst ignoriert; `CLASSIFIER_TEMPERATURE` ist die einzige steuerbare Einstellung.
5. Die kompakte Übersicht und die Kandidateninformationen sind begrenzt; bei sehr großen Aktenplänen können relevante Positionen außerhalb der Vorauswahl liegen. Die unabhängige lexikalische Suche bleibt als Rückfall erhalten.
6. Der Playground zeigt Diagnosewerte, aber keine dauerhafte Prüfwarteschlange; `classification_review_required` muss im Paperless-AI-Workflow berücksichtigt werden.
7. Der tatsächliche Auslöseweg für neu eingehende Dokumente, echte Kontingente und der produktive Reverse-Proxy bleiben Betriebsprüfungen.

## Kontrollierter Pilot und Rückweg

Ein späterer Pilot soll ausschließlich neu eingehende, eigentümerlose Dokumente mit eigenem Eingangstag verarbeiten. Vor Analyse bei bereits gesetztem Aktenzeichen überspringen, sofern der konkrete Auslöseweg diese Vorprüfung durchläuft. Explizite Prompts und Workflow-Aufträge können diese normale Vorprüfung umgehen. Den tatsächlichen Auslöseweg zuerst in der installierten Paperless-AI-Version prüfen. Die Sichtbarkeit der rund 1.650 Bestandsdokumente für den Dienstbenutzer grenzt den Eingang nicht ein. Dieser Auftrag schaltet Automatik nicht ein und stößt keinen Bestandslauf an.

Rückweg: Automatik ausschalten, vorherige Anbieter- und Promptkonfiguration wiederherstellen, `CLASSIFIER_ENABLED=false` setzen und Aktenplan neu starten, Dienstschlüssel in Paperless-AI widerrufen und nicht mehr benötigte Mistral-Secrets entfernen. Den temporären Patch zur Erhöhung externer Tokenlimits benötigt diese Integration nicht.

## Lokale Abnahme und offene Live-Prüfungen

Die lokalen Tests verwenden ausschließlich synthetische YAML-Daten und simulierte Modellantworten. Der vollständige Vollcheck `./aktenplan check` umfasst Formatprüfung, Lint, Typprüfung, Unit-Tests und Build; `./aktenplan npm audit --audit-level=high` meldet keine Schwachstellen; das Produktionsimage lässt sich bauen. Die Browserprüfungen umfassen weiterhin axe und mobile Darstellung des Playgrounds im Passkey-Lauf; der kombinierte Passkey-OAuth-Lauf erreicht nach Consent weiterhin nicht den Callback. Die lokalen Prüfungen belegen weder Zugriff auf das Mistral-Konto noch Modellqualität. Vor echtem Betrieb bleiben offen: HTTPS-/Reverse-Proxy-Prüfung, Live-Verbindungstest einschließlich Kontingent, Paperless-AI-4.11.0-Einstellungstest, repräsentative Playground-Stichprobe, isolierter Paperless-ngx-Speichertest und die tatsächliche Auslöseweg-Prüfung. Es erfolgte in diesem Auftrag keine automatische Bestandsverarbeitung und keine Änderung am produktiven Paperless-Archiv.

## Spätere Freigabestufe für Datenänderungen

Vorschläge für Stichwörter, Einzelakten und neue Positionen benötigen später einen getrennten authentifizierten Freigabefluss: Begründung und Dublettenprüfung, Diff gegen den aktuellen Stand, explizite Freigabe, erneute Prüfung bei geänderter Basis und Snapshot-Commit mit getrennter Schreibberechtigung. Der bestehende Push-Webhook kann danach aktualisieren. Playground-Anfragen, Wiederholungen und Dokumenttexte lösen keine Commits aus. Diese Stufe ist nur dokumentiert und wird hier nicht implementiert.
