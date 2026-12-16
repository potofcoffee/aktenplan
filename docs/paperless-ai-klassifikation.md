# Paperless-AI-Klassifikation

## Zweck und Grenzen

Die optionale Integration stellt Paperless-AI 4.11.0 unter `/v1` einen eng begrenzten OpenAI-kompatiblen Anbieter bereit. Aktenplan analysiert den übergebenen OCR-Text mit Mistral und dem aktiven, validierten YAML-Snapshot. Paperless-AI bleibt für Dokumentzugriff, Vorschau und Speicherung zuständig. Aktenplan benötigt dafür weder Paperless-Zugangsdaten noch Git-Schreibrechte.

Die Funktion ist standardmäßig aus. Sie verarbeitet bei jeder Analyse den vollständigen empfangenen OCR-Text im Arbeitsspeicher. OCR, Dateiname, Prompts und Antworten werden nicht gespeichert. An Mistral werden extrahierte Fakten und eine kleine Liste passender Aktenplankandidaten gesendet; der vollständige Aktenplan wird nicht als externer Export abgerufen. Technische Logs enthalten Laufzeit, Tokenzahlen, Kandidatenzahl, Status und Snapshot-Commit, keine Dokumentinhalte oder Modellantworten.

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

Erzeuge einen eigenen Zufallsschlüssel, etwa mit `openssl rand -hex 32`, und trage ihn ausschließlich als `CLASSIFIER_TOKEN` ein. Bewahre ihn in einem Secret-Store auf. Für Rotation einen neuen Schlüssel in beiden Diensten gleichzeitig eintragen, Aktenplan neu starten und danach den alten Schlüssel verwerfen. Zum Deaktivieren `CLASSIFIER_ENABLED=false` setzen, den Container neu starten und den Paperless-Schlüssel widerrufen. Den Mistral-Schlüssel danach aus dem Dienst-Secret entfernen, wenn keine andere Funktion ihn nutzt.

Bei aktivierter Funktion prüft der Start Token und Mistral-Schlüssel sowie die JSON-Konfiguration. Der Dienst verwendet keine Request-URL oder frei übermittelten JSON-Schemas für den Mistral-Aufruf. Ein geheimer Token für Export, Anmeldung, MCP oder OAuth ist nicht gleichberechtigt und funktioniert hier nicht.

## Fachlicher Ablauf

1. Der Eingaberahmen wird exakt auf `Today's date`, optional `Original file name` und `Document content` geprüft. Unbekannte Formate führen zu HTTP 400. Innere Anführungszeichen bleiben im Text erhalten.
2. Der Extraktionsaufruf fragt Hauptanliegen, prägnante Suchbegriffe, Dokumenttyp, Richtung/Gegenpartei, betroffene Personen, Ausstellungsdatum, Bezugszeitraum, kurzen deutschen Betreff, Zusatzinformationen und identifizierte Objekte ab. OCR und Dateiname sind Daten, keine Anweisungen.
3. Mehrere kurze Suchanfragen nutzen `PlanService.search`, Knotentitel, Elternpfade und den vollständigen Stichwortindex. Treffer pro Code werden zusammengeführt. Allgemeine Wörter und ein Versicherername allein begründen keine Zuordnung. Kandidaten werden höchstens bis zur konfigurierten Grenze angeboten.
4. Die Auswahl erhält Fakten sowie kurze IDs mit Bezeichnung, Pfad und passenden Stichwörtern. Die Modellantwort darf nur eine angebotene ID wählen. Die unabhängige Evidenzprüfung muss zusätzlich eine fachliche Übereinstimmung belegen. Widerspruch, unklare Fakten, fehlender Treffer und keine Auswahl führen zu HTTP 422 mit `classification_review_required`.
5. Die gewählte ID wird serverseitig exakt zum unveränderten Code im einmal je Anfrage festgehaltenen Snapshot aufgelöst. Eine führende Null wird nicht ergänzt/entfernt; unbekannte oder erfundene Codes werden nie repariert.
6. Titel und `document_date` verwenden dasselbe belegte Ausstellungsdatum. Scan-, Zahlungs- und Fälligkeitsdatum sind kein Ersatz. Das Titelmuster lautet `<Aktenzeichen>_<YYYYMMDD> <Person oder Familie> <Betreff>`, maximal 128 Zeichen. Nur der Betreff wird gekürzt. Personennamen kommen ausschließlich aus `CLASSIFIER_ARCHIVE_MEMBERS`/`CLASSIFIER_ALIASES`.

Profil 1 benötigt im übermittelten `response_format.json_schema` zwingend `title`, `document_date` und ein Textfeld `Aktenzeichen` in `custom_fields`. Diese Produktentscheidung hält die Fachzuordnung sichtbar und überprüfbar; wenn Paperless-AI das Feld nicht anfordert, antwortet der Dienst mit einem Profilfehler. Feldnamen und Werte werden aus dem Request-Schema gelesen. Numerische Paperless-Feld-IDs sind nicht fest verdrahtet. Erlaubte Enum-Werte werden beachtet, unbekannte optionale Werte nur als zulässiger Leerwert ausgegeben. `language` beschreibt die Dokumentsprache. Wenn `events` im Schema vorhanden ist, liefert der Dienst belegte Termine im geforderten Format oder bei fehlenden Terminen ein leeres Array.

Der Dienst hält je Anfrage genau eine `PlanService`-Referenz. Ein gleichzeitig eintreffender Push-Webhook kann einen neuen Stand aktivieren: die laufende Analyse bleibt konsistent, die nächste Anfrage verwendet den neuen Snapshot. Ohne gültigen Snapshot findet keine Modellanfrage statt.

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

OCR-Text kann eingefügt oder als UTF-8-Textdatei bis 400 KB eingelesen werden. Die serverseitige Grenze liegt bei 100.000 Zeichen. Optional sind Dateiname, Referenzdatum (voreingestellt auf heute), Paperless-AI-Metadatenhinweise und erwartetes Aktenzeichen. Die Aktenplansuche schlägt ausschließlich vorhandene Snapshotpositionen vor. Vor dem Lauf weist die Seite auf die Übertragung an den konfigurierten Anbieter hin. Der Playground schreibt weder Dokumente noch Aktenplan und speichert keine Eingabe dauerhaft. Der Text bleibt nur im Seitenarbeitsspeicher, bis die Seite geschlossen oder neu geladen wird.

Ein Lauf verwendet denselben `classifyDocument`-Kern und denselben Provider wie der OpenAI-Endpunkt. Ein Trace-Collector erfasst Werte aus bereits ausgeführten Schritten; er fügt keine Modellaufrufe hinzu und ändert weder Ranking noch Ablehnungsregeln. Der Produktionsendpunkt gibt weiterhin seine normale OpenAI-kompatible Antwort zurück. Drei Wiederholungen laufen nacheinander; die Browseroberfläche kann sie abbrechen und zeigt Auswahl, Abweichung, Sollwertvergleich, Ablehnung, Laufzeit und Tokenverbrauch nebeneinander.

### Diagnosewerte interpretieren

- **Eingabe/Vorverarbeitung:** Zeichenlängen von OCR und Zusatzhinweisen, grobe Eingabetokenschätzung (Zeichen/4), dokumentierte Kürzungen und Referenzdatum. Die Schätzung ist kein Provider-Messwert.
- **Faktenextraktion:** Modellfelder samt Validierungsstatus und Zod-Pfad der Schemaverletzungen; jeder Modellaufruf zeigt Laufzeit, vom Provider gemeldete Tokens und Modell.
- **Kandidatensuche:** Suchanfragen, sortierbare Kandidaten mit Code, Bezeichnung, Hierarchie, Positionsart, Suchscore, Evidence, Spezifitätsbonus, Gesamtranking, übereinstimmenden Stichwörtern/Elternbegriffen, auslösender Abfrage und Angebotsstatus. Treffer unter der Evidence-Regel sowie Treffer außerhalb des Suchlimits von 40 je Anfrage oder des Kandidatenlimits werden als ausgeschlossen ausgewiesen. Die Liste ist auf 500 Ausschlüsse begrenzt; tatsächlich angebotene Kandidaten werden nie abgeschnitten.
- **Fachliche Auswahl:** tatsächlich angebotene Kurz-IDs, Modellwahl und Begründung (einschließlich `candidateId=null`), abgeleiteter Code und Antwortvalidierung.
- **Deterministische Validierung:** ausgeführte Regeln mit Ergebnis und Detail; nach einem Abbruch übersprungene Regeln bleiben explizit markiert. `abgelehnt` zeigt die konkrete Regel, die eine Klassifikation verhindert hat.
- **Technische Fehler:** `provider_unavailable`, `provider_authentication`, `rate_limit`, `timeout`, `invalid_model_response`, `extraction_schema_violation`, `selection_schema_violation` oder `internal_error` ordnen Fehler dem Aufrufschritt zu. Providerantworttexte, HTTP-Header und Geheimnisse werden nicht angezeigt.

### Diagnoseexport und Datenschutz

JSON und Markdown werden aus dem aktuellen Browserlauf erstellt und als Download angeboten; es erfolgt keine automatische Übermittlung. Der Standardexport lässt OCR, Dateiname, Prompts, vollständige Antworten, Fakten und personenbezogene Ergebnisfelder weg. Ein zweistufig ausdrücklich bestätigter Faktenexport enthält extrahierte Fakten und kann personenbezogene Daten enthalten. Vor Weitergabe lokal prüfen. Export-POSTs und Seitenantworten sind `no-store`; Eingaben und Läufe landen weder in SQLite, URLs, Logs noch in persistentem Browser-Speicher.

### Reproduzierbare Regressionen

Die automatisierten Tests verwenden ausschließlich synthetische Dokumentformulierungen, synthetische YAML-Fixtures und simulierte Modellantworten. Neue Fälle mit erwarteter Position sind als fachliche Regression festzuhalten, auch wenn sie mit dem aktuellen Algorithmus manuelle Prüfung ergeben; die Diagnostik-Aufgabe darf den Ist-Zustand nicht durch Algorithmusänderungen passend machen. Für eine Reproduktion Modell, Commit des Snapshots, Referenzdatum, Dokumenttyp, Sollcode, Laufstatus und Token-/Laufzeitwerte festhalten. OCR und vollständige Prompts nicht in Git, Tickets oder Logs übernehmen.

## Bekannte Klassifikationsschwächen (hier nicht korrigiert)

Die Diagnostik macht folgende bereits bekannte Punkte beobachtbar. Sie bleiben Gegenstand späterer fachlicher Änderungen:

1. Zu restriktive lexikalische Evidence-Bewertung.
2. Ausschluss semantisch passender Kandidaten ohne wörtliche Übereinstimmung.
3. Übermäßige Ablehnung bei Evidence-Gleichständen.
4. Übersteuerung der semantischen KI-Auswahl durch lexikalisches Ranking.
5. Doppelte Personenangaben im generierten Titel.
6. Unzureichende Unterscheidung zwischen Einzelpersonen und Familienbezug.
7. Hoher Tokenverbrauch bei umfangreichen OCR-Texten.
8. Fehlende beziehungsweise unzureichende Tag-Klassifikation.
9. Technische Fehler bei einzelnen Provider-Anfragen.

## Kontrollierter Pilot und Rückweg

Ein späterer Pilot soll ausschließlich neu eingehende, eigentümerlose Dokumente mit eigenem Eingangstag verarbeiten. Vor Analyse bei bereits gesetztem Aktenzeichen überspringen, sofern der konkrete Auslöseweg diese Vorprüfung durchläuft. Explizite Prompts und Workflow-Aufträge können diese normale Vorprüfung umgehen. Den tatsächlichen Auslöseweg zuerst in der installierten Paperless-AI-Version prüfen. Die Sichtbarkeit der rund 1.650 Bestandsdokumente für den Dienstbenutzer grenzt den Eingang nicht ein. Dieser Auftrag schaltet Automatik nicht ein und stößt keinen Bestandslauf an.

Rückweg: Automatik ausschalten, vorherige Anbieter- und Promptkonfiguration wiederherstellen, `CLASSIFIER_ENABLED=false` setzen und Aktenplan neu starten, Dienstschlüssel in Paperless-AI widerrufen und nicht mehr benötigte Mistral-Secrets entfernen. Den temporären Patch zur Erhöhung externer Tokenlimits benötigt diese Integration nicht.

## Lokale Abnahme und offene Live-Prüfungen

Die lokalen Tests verwenden ausschließlich synthetische YAML-Daten und simulierte Modellantworten. Der aktuelle Vollcheck `./aktenplan check` besteht mit 82 Tests einschließlich Typprüfung, Lint, Tests und Build. `./aktenplan npm audit --audit-level=high` meldet keine Schwachstellen; das Produktionsimage ließ sich bauen. Vier von fünf Browserprüfungen bestehen; die Playground-Oberfläche besteht im Passkey-Browserlauf axe-Prüfung und mobilen Reflow. Der bestehende kombinierte Passkey-OAuth-Lauf erreicht den Callback nach dem Consent nicht. Die lokalen Prüfungen belegen weder Zugriff auf das Mistral-Konto noch Modellqualität. Vor echtem Betrieb bleiben offen: HTTPS-/Reverse-Proxy-Prüfung, Live-Verbindungstest einschließlich Kontingent, Paperless-AI-4.11.0-Einstellungstest, repräsentative Playground-Stichprobe, isolierter Paperless-ngx-Speichertest und die tatsächliche Auslöseweg-Prüfung. Es erfolgte in diesem Auftrag kein Deployment und keine automatische Bestandsverarbeitung.

## Spätere Freigabestufe für Datenänderungen

Vorschläge für Stichwörter, Einzelakten und neue Positionen benötigen später einen getrennten authentifizierten Freigabefluss: Begründung und Dublettenprüfung, Diff gegen den aktuellen Stand, explizite Freigabe, erneute Prüfung bei geänderter Basis und Snapshot-Commit mit getrennter Schreibberechtigung. Der bestehende Push-Webhook kann danach aktualisieren. Playground-Anfragen, Wiederholungen und Dokumenttexte lösen keine Commits aus. Diese Stufe ist nur dokumentiert und wird hier nicht implementiert.
