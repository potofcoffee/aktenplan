# Paperless-AI-Klassifikation

## Zweck und Grenzen

Die optionale Integration stellt Paperless-AI 4.11.0 unter `/v1` einen eng begrenzten OpenAI-kompatiblen Anbieter bereit. Aktenplan analysiert den übergebenen OCR-Text mit dem konfigurierten OpenAI-kompatiblen KI-Anbieter und dem aktiven, validierten YAML-Snapshot. Paperless-AI bleibt für Dokumentzugriff, Vorschau und Speicherung zuständig. Aktenplan benötigt dafür weder Paperless-Zugangsdaten noch Git-Schreibrechte.

Die Funktion ist standardmäßig aus. Sie verarbeitet bei jeder Analyse den vollständigen empfangenen OCR-Text im Arbeitsspeicher. OCR, Dateiname, Prompts und Antworten werden nicht gespeichert. An den KI-Anbieter werden ausschließlich strukturierte, datenminimierte Fakten und eine kleine Liste gültiger Aktenplankandidaten gesendet; der vollständige Aktenplan und der vollständige OCR-Text gehen nicht in die zweite KI-Stufe. Technische Logs enthalten Laufzeit, Tokenzahlen, Kandidatenzahl, Status und Snapshot-Commit, keine Dokumentinhalte oder Modellantworten.

Die Eingabeform und das Modellprofil richten sich nach dem getesteten Paperless-AI-Vertrag 4.11.0 und dessen [Dokumentation](https://github.com/clusterzx/paperless-ai/tree/v4.11.0/docs/guide). Der Aktenplan selbst folgt dem tatsächlichen YAML-Schema aus [yaml-schema.md](yaml-schema.md); er wird nicht aus Beispielen oder Dokumenttexten ergänzt.

Der Adapter deckt nur Modellliste, Verbindungstest und nicht streamende Dokumentanalyse ab. Archivchat, Embeddings und allgemeine Workflow-Fragen werden damit nicht unterstützt. Ein HTTP-Fehler kann von Paperless-AI erneut versucht und als Fehlversuch gezählt werden. `classification_review_required` erzeugt keine garantierte eigene Prüfwarteschlange.

## Konfiguration

Die Konfiguration gehört in die geschützte `.env` des Aktenplan-Dienstes. `.env.example` enthält leere Geheimnisse. Niemals Schlüssel in Git, Tickets, Prompts oder Logs eintragen.

| Variable                     | Bedeutung                                                                                                   |
| ---------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `CLASSIFIER_ENABLED`         | `true` registriert `/v1/models` und `/v1/chat/completions`; Standard `false`                                |
| `CLASSIFIER_TOKEN`           | Eigenständiger Paperless-Dienstschlüssel, mindestens 32 Zeichen                                             |
| `KI_BASE_URL`                | OpenAI-kompatible Basis-URL; `/chat/completions` wird angehängt; HTTPS oder localhost                       |
| `KI_API_KEY`                 | Schlüssel des KI-Upstreams; `KI_API_KEY` gilt nur als veralteter Fallback                                   |
| `CLASSIFIER_MODEL`           | Internes KI-Modell des gewählten Anbieters; Standard `mistral-small-latest`                                 |
| `CLASSIFIER_MAX_CANDIDATES`  | Obergrenze fachlicher Kandidaten; Standard `12`, zulässig `1` bis `30`                                      |
| `CLASSIFIER_ARCHIVE_MEMBERS` | Geschützte JSON-Liste zulässiger Personen-/Familienbezeichnungen, z. B. `[]`                                |
| `CLASSIFIER_ALIASES`         | Geschütztes JSON-Objekt von belegter Eingabebezeichnung zum Titelnamen, z. B. `{}`                          |
| `CLASSIFIER_ARCHIVE_FAMILY`  | Name der Archivfamilie für gemeinsame Familienbezüge; Standard leer                                         |
| `CLASSIFIER_TEMPERATURE`     | Explizite Temperatur beider KI-Stufen; Standard `0`, zulässig `0` bis `2`                                   |
| `CLASSIFIER_MODE`            | Entscheidungsprofil: `best-effort` (Standard der Anwendung) oder `strict` (Diagnostik/Vertragstests)        |
| `CLASSIFIER_FALLBACK_CODE`   | Optionales, im aktiven Snapshot validiertes Aktenzeichen einer ablagefähigen Auffangposition; Standard leer |

Erzeuge einen eigenen Zufallsschlüssel, etwa mit `openssl rand -hex 32`, und trage ihn ausschließlich als `CLASSIFIER_TOKEN` ein. Bewahre ihn in einem Secret-Store auf. Für Rotation einen neuen Schlüssel in beiden Diensten gleichzeitig eintragen, Aktenplan neu starten und danach den alten Schlüssel verwerfen. Zum Deaktivieren `CLASSIFIER_ENABLED=false` setzen, den Container neu starten und den Paperless-Schlüssel widerrufen. Den KI-Schlüssel danach aus dem Dienst-Secret entfernen, wenn keine andere Funktion ihn nutzt.

Bei aktivierter Funktion prüft der Start Token und KI-Schlüssel sowie die JSON-Konfiguration. Der Dienst verwendet keine Request-URL oder frei übermittelten JSON-Schemas für den KI-Aufruf. Ein geheimer Token für Export, Anmeldung, MCP oder OAuth ist nicht gleichberechtigt und funktioniert hier nicht.

## Temperatur und Reproduzierbarkeit

`CLASSIFIER_TEMPERATURE` gilt ausdrücklich für beide KI-Stufen und wird in jeder tatsächlich ausgehenden KI-Anfrage als Feld `temperature` gesetzt; der Standard ist `0`. Die von Paperless-AI im Chat-Request übermittelte Temperatur wird nicht übernommen und nicht an den Provider weitergeleitet. Ein Test prüft den tatsächlichen Request-Body und verhindert, dass eine Temperatureinstellung nur angenommen wird. Temperatur `0` verbessert die Reproduzierbarkeit, garantiert aber keine identischen Antworten; deshalb bleiben Wiederholungen im Playground möglich.

## Fachlicher Ablauf

1. Der Eingaberahmen wird exakt auf `Today's date`, optional `Original file name` und `Document content` geprüft. Unbekannte Formate führen zu HTTP 400. Innere Anführungszeichen bleiben im Text erhalten.
2. **Erste KI-Stufe – Fakten und Orientierung:** Der Extraktionsstufe werden eine dynamisch aus dem fixierten Snapshot erzeugte kompakte Übersicht aller Hauptgruppen und Sachgruppen (Aktenzeichen, Bezeichnung, Hierarchie; keine Unterpositionen, Einzelakten oder Stichwortlisten), eine datensparsame Liste bekannter Archivpersonen und Namensvarianten sowie die auf Metadatenhinweise gekürzten Paperless-AI-Hinweise übergeben. Die Antwort enthält primäres Hauptanliegen, getrennte abstrakte und konkrete Suchbegriffe, Dokumentart samt Synonymen, bis zu drei validierte Sachgruppen mit Begründung, Nebeninformationen, Personenrollen, Ausstellungsdatum und Termine. Die Übersicht wird bei Bedarf gekürzt; die Kürzung wird im Trace ausgewiesen.
3. **Archivperspektive:** Die Anweisung stellt klar, dass aus Sicht der archivierenden Personen klassifiziert wird. Persönliche Gehaltsabrechnungen, medizinische Unterlagen, private Verträge und persönliche Kopien beruflich veranlasster Erstattungsbelege sind privater Archivkontext; ein beruflicher Bezug allein macht kein Dokument ausschließlich dienstlich. Betroffene Archivperson, Empfänger, Absender, Aussteller und sonstige Personen werden getrennt betrachtet. `subjects` enthält keine Sachbegriffe und keine beteiligten Dritten.
4. **Dreistufige Validierung:** Erst eine tolerante Transportvalidierung (nur Struktur und technische Größenlimits zum Ressourcenschutz), dann die deterministische Normalisierung und schließlich die strikte Validierung des internen fachlichen Datenmodells. Eine einzelne reparierbare Abweichung – etwa ein überlanger Sachgruppenvorschlag – verwirft damit nicht mehr die gesamte Antwort. Suchbegriffe werden dedupliziert, abstrakte Begriffe vor Nebendetails priorisiert und auf zwölf begrenzt; überlange Freitexte und Listeneinträge werden gekürzt; ungültige Uhrzeiten und nicht zuordenbare Terminarten führen zum Verwerfen des betroffenen Termins; vergangene Ereignisse werden keine Termine; ungültige einzelne Listeneinträge entfallen; fehlende optionale Daten werden nicht erfunden. Das Hauptanliegen bleibt zwingend; ein ungültiges Dokumentdatum wird als einzelner Wert verworfen und als unsicher ausgewiesen, ohne die ansonsten eindeutige Klassifikation zu verhindern.

   Das JSON-Schema für `suggestedGroups` erzeugt eine `enum` dynamisch aus den Haupt- und Sachgruppen des fixierten Snapshots; es sind keine Aktenzeichen fest codiert. Die Normalisierung akzeptiert ein Aktenzeichen allein oder Aktenzeichen plus Bezeichnung, sofern die Bezeichnung eindeutig zum angebotenen Eintrag passt (etwa `P21`, `P21 Medizinische Versorgung`, `P21 – Medizinische Versorgung`). `P999 Unbekannt` und `P21 Falsche Bezeichnung` werden verworfen; es gibt keine blinde Kürzung und keine Reparatur erfundener Codes. Sind alle Vorschläge ungültig, läuft die unabhängige lexikalische Suche weiter. Ursprüngliche Schemaabweichungen, erfolgreiche Normalisierungen, verworfene Einzelwerte und tatsächlich nicht reparierbare Fehler werden getrennt ausgewiesen. Ein nicht reparierbarer Fehler führt kontrolliert zum technischen Fehler; es gibt bewusst keinen unbegrenzten Wiederholungslauf.

5. **Kandidatensuche:** Drei unabhängige Wege werden zusammengeführt und dedupliziert: (A) hierarchische Suche aus den gültigen Sachgruppen samt Unterpositionen und passender Einzelakten, (B) lexikalische Suche aus Hauptanliegen, Dokumentart, Synonymen, abstrakten und konkreten Begriffen sowie Objekten, (C) gezielte Suche nach Einzelakten bei konkretem Objektbezug. Ein einzelner Suchweg darf höchstens die Hälfte der Kandidatenplätze belegen; übergeordnete Positionen bleiben im Angebot, wenn keine spezifischere Position hinreichend belegt ist. Einzelakten werden nur bei belegtem Objektbezug bevorzugt.
6. **Lexikalische Gewichtung:** Hauptanliegen und Dokumentart wiegen deutlich schwerer als Nebeninformationen. Bewertet werden Übereinstimmung mit dem Hauptanliegen, der Dokumentart, spezifischen Stichwörtern, abstrakten Fachbegriffen, konkreten Objekten, der hierarchischen Vorauswahl und nebensächlichen Erwähnungen. Die Bewertung nutzt Wortgrenzen, einfache deutsche Komposita, Synonymgruppen und das Stichwortregister; ein mehrfaches Auftreten desselben Konzepts zählt nur einmal. `Krankenversicherung` erzeugt dadurch keinen Treffer für `Kraftfahrzeugversicherung`. Die Gewichtung dient nur der Kandidatenermittlung und Priorisierung, nicht der fachlichen Entscheidung.
7. **Zweite KI-Stufe – fachliche Entscheidung:** Sie erhält nur Hauptanliegen, Dokumentart, relevante abstrakte und konkrete Sachbegriffe, vorgeschlagene Sachgruppen, objektbezogenen Kontext und die begrenzte Liste gültiger Kandidaten mit vollständigem hierarchischem Pfad. Kein vollständiger OCR-Text, keine Personennamen, vollständigen Anschriften oder Geldbeträge. Der Prompt erläutert allgemeine Prinzipien (Gehaltsabrechnung bleibt Gehaltsabrechnung trotz Versicherungsbeiträgen; Mietvertrag ist von Kauf und Leasing zu unterscheiden; Befundberichte werden anhand ihrer Dokumentfunktion eingeordnet), ohne daraus feste Regeln für einzelne Dokumentarten zu machen. Die Antwort enthält Kandidaten-ID oder null, kurze Begründung, optionale Alternative und die Kennzeichnung verbleibender fachlicher Mehrdeutigkeit. Die KI darf keine Aktenzeichen erfinden.
8. **Abschließende Validierung:** Die bisherigen zwingenden Ablehnungsregeln (höchste Evidenz, eindeutig höchste Evidenz, mindestens zwei Evidenzpunkte) sind entfernt. Ein lexikalischer Gleichstand oder ein niedrigerer Score allein ist kein Ablehnungsgrund. Zwingend bleiben: Auswahl gehört zum Angebot, Aktenzeichen existiert exakt im fixierten Snapshot, keine erfundenen oder eigenmächtig normalisierten Codes, keine unbelegte Einzelakte, keine Klassifikation bei festgestellter Mehrdeutigkeit, Titel und Aktenzeichenfeld stimmen überein, erforderliche Metadaten sind gültig. Bei tatsächlichen Widersprüchen oder fehlender fachlicher Grundlage erfolgt weiterhin die manuelle Prüfung. Eine Zwangsklassifikation jedes Dokuments findet nicht statt.
9. **Metadaten:** Der Titel folgt bei gesichertem Datum `<Aktenzeichen>_<YYYYMMDD> <Nachname>, <Vorname> <Betreff>` und ohne gesichertes Datum `<Aktenzeichen> <Nachname>, <Vorname> <Betreff>` – ohne Unterstrich, Platzhalter oder erfundenes Datum. Beide Varianten sind maximal 128 Zeichen lang. Der Betreff wiederholt keinen Personennamen; doppelte Namensangaben werden deterministisch entfernt, während fachlich relevante Namen anderer Personen erhalten bleiben. Ein gemeinsamer Familienbezug wird als `Familie <Name>` aus der geschützten Konfiguration dargestellt. Der Korrespondent enthält keine vollständige Postanschrift. Als Dokumentdatum gilt ausschließlich das Ausstellungsdatum. Termine sind nur zukünftige, handlungsrelevante Ereignisse; ganztägige Termine ohne Uhrzeit werden unterstützt.

### Fachliche Erweiterungen in V3

Die erste Stufe erhält die vollständige Hierarchie inklusive Untergruppen und optionaler `classification_hint`-Fachdaten und darf konkrete Untergruppen direkt vorschlagen; die Enum `suggestedPositions` wird wie `suggestedGroups` dynamisch aus dem Snapshot erzeugt. Alle Vorschläge werden gegen den aktiven Snapshot validiert; ungültige Vorschläge werden verworfen, gültige erhalten Modellvorauswahlpunkte. Die unabhängige lexikalische Suche bleibt aktiv und findet auch Positionen außerhalb der Vorauswahl.

Die Evidenz unterschiedet exakte Stichworttreffer, vollständige und teilweise Wortübereinstimmungen, Treffer in der Positions- und in übergeordneten Bezeichnungen, Modellvorauswahl und konkrete Objektidentifikation. Ein gemeinsamer Bestandteil wie `Kfz` ergibt nur einmal starke Punkte; dasselbe fachliche Signal wird nicht mehrfach gewichtet. Einzelakten erscheinen nur bei belegtem Objektbezug, und Kandidaten ohne eigene Evidenz belegen keine Plätze vor besser belegten Alternativen.

Die zweite Stufe entscheidet nach archivischer Funktion, primärem Geschäftsvorgang und den Hinweisen, nicht nach dem numerisch höchsten Score. Ein befundbericht bleibt trotz Therapieempfehlung ein Befundbericht, ein Mietvertrag trotz Versicherungsbedingungen ein Mietvorgang und eine Gehaltsabrechnung trotz Bank-/Steuerdaten eine Vergütungsunterlage. Wird ein Kandidat mit exaktem, spezifischem Stichworttreffer zugunsten eines schwächer belegten verworfen, muss die Begründung dies fachlich nachvollziehbar tun; bei unauflösbarem Widerspruch wird review zurückgegeben.

Aussteller, Empfänger, betroffene Archivpersonen und Richtung werden getrennt extrahiert. Bei Dokumenten zwischen zwei externen Stellen ist der Aussteller der Korrespondent, bei ausgehenden eigenen Schreiben die Gegenpartei; Archivpersonen werden nie als Korrespondent übernommen. Datumsangaben werden nach Ausstellungsdatum, Abrechnungszeitraum, Vertragsbeginn/-ende, Leistungsdatum, Gültigkeitsende, Frist und technischem Lieferdatum getrennt. Ohne explizites Ausstellungsdatum wird nur ein tatsächlich genannter Kalendertag des Abrechnungszeitraums abgeleitet und in der Diagnose markiert; aus Monat/Jahr wird kein Tag erfunden. Formularstände, Geburts-, Druck-, Import-, Stammdaten-, Gültigkeits-, Frist-, Leistungs- und Lieferdaten werden nicht als Ausstellungsdatum übernommen. Ein belegtes Ausstellungsdatum hat Vorrang; unterschiedliche Rollen allein begründen keinen Konflikt. Der Betreff ist personenfrei und grammatisch vollständig; bei Fragmenten oder eingebetteten Namen greift eine deterministische Ersatzregel auf Dokumenttyp und Bezugszeitraum zurück. Die Titelbildung ergänzt Personennamen weiterhin ausschließlich selbst.

Sämtliche Suchbegriffe werden zentral um IBAN, BIC, Steuer-IDs, Steuernummern, Zahlungs-/Kartendaten, Anschriften und sachfremde Identifikationsdaten bereinigt; die tatsächliche Anzahl der Suchanfragen und die Anzahl entfernter Begriffe werden diagnostiziert. Die Standarddiagnose maskiert Identifikatoren auch im erweiterten Export.

### Erweiterungen in V3.1 (Issue #6)

Zusätzlich zum Aktenplan lädt der Snapshot `metadaten/dokumenttypen.yaml` und `metadaten/tags.yaml` (Schema 1, strikt validiert). Die 32 kanonischen Dokumenttypen und die sechs fachübergreifenden Tags stammen ausschließlich aus diesen Dateien. Synonyme wie `Arztbrief` → `Befundbericht`, `Besoldungsmitteilung` → `Gehaltsabrechnung`, `Leasing` → `Vertrag`, `Merkblatt` → `Informationsmaterial`, `Kassenbon` → `Quittung` und `Rentenbescheid` → `Bescheid` werden kontextabhängig auf kanonische Namen abgebildet; der intern differenzierte Typ bleibt für die Aktenplansuche erhalten. Unbekannte Typen erhalten `Sonstiges` und `Zuordnung prüfen`.

Personen-Tags werden nur aus tatsächlich betroffenen Personen und den geschützten Identitäten in `CLASSIFIER_PERSONS` abgeleitet. Aussteller, Empfänger, Ansprechpartner und bloß erwähnte Personen zählen nicht; der bloße Nachname `Fischer` genügt nicht. Für ein ausdrücklich gemeinsames Ehepaardokument wird `ACL-Ehepaar`, für ein ausdrückliches Familiendokument `ACL-Familie` und für eine eindeutige Einzelperson deren ACL-Tag vorgeschlagen; alle anderen Fälle erhalten `ACL-Prüfen`. Es wird genau ein ACL-Tag ausgegeben. `ACL-Freigabe` wird technisch ausgeschlossen, auch wenn ein Paperless-Schema es als Tag anbietet. Die vom Klassifikator erzeugten Tags werden nur dann an Paperless übermittelt, wenn das angeforderte Schema sie zulässt.

Bei nur bekanntem Monat und Jahr wird kein Dokumentdatum erfunden; die fachliche Klassifikation bleibt mit HTTP 200, leerem `document_date` und dem Tag `Zuordnung prüfen` erhalten. Geburts-, Druck-, Import-, Stammdaten-, Gültigkeits-, Frist- und Lieferdaten werden getrennt erfasst und nie als Ausstellungsdatum übernommen. Der Playground zeigt erkannten und kanonischen Typ, Personen-Tags, fachübergreifende Tags, ACL-Vorschlag samt Regelbegründung, alle Datumswerte und deren Herkunft, bereinigte Suchbegriffe sowie Warnungen. Diagnosefelder werden nicht in die Paperless-AI-Antwort aufgenommen.

Profil 1 benötigt im übermittelten `response_format.json_schema` zwingend `title`, `document_date` und ein Textfeld `Aktenzeichen` in `custom_fields`. Diese Produktentscheidung hält die Fachzuordnung sichtbar und überprüfbar; wenn Paperless-AI das Feld nicht anfordert, antwortet der Dienst mit einem Profilfehler. Feldnamen und Werte werden aus dem Request-Schema gelesen. Numerische Paperless-Feld-IDs sind nicht fest verdrahtet. Erlaubte Enum-Werte werden beachtet, unbekannte optionale Werte nur als zulässiger Leerwert ausgegeben. Bei unsicherem Datum wird `document_date` ausdrücklich als leerer String gesendet; ein Profil ohne zulässigen Leerwert meldet seit V3.2.4 einen feldbezogenen `classification_profile_mismatch` mit HTTP 422 (siehe unten). `created` wird vom Adapter nicht gesendet, sodass ein vorhandenes Paperless-Datum unverändert bleibt. `language` beschreibt die Dokumentsprache. Wenn `events` im Schema vorhanden ist, liefert der Dienst belegte Termine im geforderten Format oder bei fehlenden Terminen ein leeres Array.

### Korrektur in V3.1.1 (Issue #7)

`minItems` ist keine Zielanzahl: fehlendes `minItems` und `minItems: 0` liefern die geprüften Tags statt einer leeren Liste. Der Adapter übernimmt die Vorschläge des Klassifikators in ihrer Reihenfolge; ein vorhandenes `items.enum` legt nur die Schreibweise fest, während das tatsächliche 4.11.0-Profil mit `items: { type: 'string' }` ohne Enum ebenfalls unterstützt wird. `minItems` und `maxItems` werden geprüft: eine Mindestzahl wird nie durch erfundene Tags erfüllt, und Personen- oder ACL-Vorschläge werden weder durch Kürzung noch durch fehlende Enum-Werte stillschweigend verworfen. Kann das angeforderte Profil die geprüften Vorschläge nicht darstellen, antwortet der Dienst kontrolliert mit einem feldbezogenen Profilfehler: `classification_profile_mismatch` (HTTP 422) bei fehlenden Enumwerten, `classification_profile_unavailable` (HTTP 400) bei einem generell unbrauchbaren Profil. `ACL-Freigabe` bleibt in allen Schreibvarianten ausgeschlossen; Besitzerrechte, Workflows und manuelle Freigabe bleiben unberührt. Es gibt keine zusätzlichen Modellaufrufe und keine Änderung an der fachlichen Klassifikationspipeline.

Der Dienst hält je Anfrage genau eine `PlanService`-Referenz. Ein gleichzeitig eintreffender Push-Webhook kann einen neuen Stand aktivieren: die laufende Analyse bleibt konsistent, die nächste Anfrage verwendet den neuen Snapshot. Ohne gültigen Snapshot findet keine Modellanfrage statt.

## Tokenbudgets und Verbrauch

| Eingabe                         | Begrenzung                                                          | Hinweis                                                                                                                         |
| ------------------------------- | ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| Vollständige Aktenplanübersicht | 40.000 Zeichen (etwa 10.000 Tokens)                                 | Haupt-, Sach- und Untergruppen mit Codes und fachlichen Hinweisen; keine Einzelakten/Stichwortlisten; Kürzung explizit im Trace |
| Paperless-Metadatenhinweise     | 2.000 Zeichen (etwa 500 Tokens)                                     | fachliche Anweisungen bleiben außen vor                                                                                         |
| OCR-Text                        | unverändert, bis 100.000 Zeichen im Playground, 700.000 am Endpunkt | keine unbemerkte pauschale Kürzung                                                                                              |
| Kandidaten an Stufe 2           | konfigurierbar, Standard 12, je höchstens 10 Stichwörter            | vollständiger hierarchischer Pfad                                                                                               |

Der Trace weist eine grobe Schätzung (`Zeichen / 4`) und die vom Provider gemeldeten `prompt_tokens`/`completion_tokens` je Aufruf getrennt aus; die Schätzung ist kein Messwert. Die beiden Aufrufe einer erfolgreichen Klassifikation bleiben erhalten; es gibt keine zusätzlichen regulären KI-Aufrufe. Lange OCR-Texte werden nicht gekürzt, sondern vollständig übermittelt; ein Provider-Kontextfehler führt zu einem technischen Fehler und wird nicht durch stille Datenverluste verdeckt. Der tatsächliche Verbrauch hängt vom Modell, vom Dokument und von der Snapshotgröße ab und ist vor einem Pilot anhand echter, freigegebener Stichproben zu messen.

## Einrichtung in Paperless-AI

Nach einer gesonderten Betreiberfreigabe für einen Praxistest:

1. Aktenplan mit eigenem `CLASSIFIER_TOKEN` und `KI_API_KEY` aktivieren. Vor Freigabe den HTTPS-Reverse-Proxy und Zertifikat prüfen.
2. In Paperless-AI „OpenAI-kompatibel“ wählen; Basis-URL `https://aktenplan.christoph-fischer.de/v1`, Modell `aktenplan-classifier` und als Schlüssel ausschließlich den eigenen Aktenplan-Dienstschlüssel setzen. Der KI-Schlüssel gehört nur in Aktenplan.
3. Externe Daten in Paperless-AI ausschalten. Titel, Dokumentdatum und das Textfeld `Aktenzeichen` aktivieren. Automatik ausgeschaltet lassen.
4. Modellliste und Verbindungstest prüfen. Der Verbindungstest ist eine einzelne User-Nachricht `Reply with "OK".` mit `max_tokens=16`; Aktenplan macht dabei genau einen kleinen echten Upstream-Aufruf und klassifiziert kein Dokument.
5. In Aktenplan unter **Klassifikations-Playground** mit freigegebenen Beispielen und gleicher Feldkonfiguration testen. Je Fall Sollwert, Ergebnis, Prüfbedarf, Laufzeit und Tokenverbrauch dokumentieren. Mehrfachläufe und verschiedene Dokumentarten aufnehmen. Falsche gültige Codes, erfundene Codes und Enthaltungen getrennt zählen.
6. Anschließend eine freigegebene Testkopie speichern und Titel, Datum sowie Textfeld in Paperless-ngx erneut lesen. Paperless-AI kann trotz Ablehnung eines einzelnen Felds die übrigen Änderungen speichern. Einen solchen Feldfehler ausschließlich in einer isolierten Testinstanz provozieren. Der Adapter kann die Konsistenz des Speicherns durch Paperless-AI nicht garantieren.

Andere KI-Funktionen (Archivchat, Embeddings, generische Workflow-Fragen) gesondert prüfen; sie gehören nicht zu diesem Vertrag.

## Bedienung des Klassifikations-Playgrounds

Der Playground erscheint in der Navigation nur, wenn `CLASSIFIER_ENABLED=true` gesetzt ist. Die Seite und alle zugehörigen Routen benötigen eine aktive Passkey-Sitzung. Der Paperless-Bearer-Token gewährt keinen Playground-Zugriff. POST-Anfragen verlangen eine gleichursprüngliche Browserherkunft. Es gibt keine öffentliche Diagnose-API.

OCR-Text kann eingefügt oder als UTF-8-Textdatei bis 400 KB eingelesen werden. Die serverseitige Grenze liegt bei 100.000 Zeichen. Optional sind Dateiname, Referenzdatum (voreingestellt auf heute), Paperless-AI-Metadatenhinweise, erwartetes Aktenzeichen sowie optional erwartetes Dokumentdatum, erwarteter Korrespondent und erwarteter Titel. Die Vergleichstabelle trennt technische Stabilität (Laufstatus), fachliche Übereinstimmung (Sollwertvergleiche) und Metadatenvollständigkeit. Das erwartete Aktenzeichen dient ausschließlich der Auswertung und fließt weder in Prompts noch in die Kandidatensuche ein. Die Aktenplansuche schlägt ausschließlich vorhandene Snapshotpositionen vor. Vor dem Lauf weist die Seite auf die Übertragung an den konfigurierten Anbieter hin. Der Playground schreibt weder Dokumente noch Aktenplan und speichert keine Eingabe dauerhaft.

Ein Lauf verwendet denselben `classifyDocument`-Kern und denselben Provider wie der OpenAI-Endpunkt. Ein Trace-Collector erfasst Werte aus bereits ausgeführten Schritten; er fügt keine Modellaufrufe hinzu und ändert weder Ranking noch Ablehnungsregeln. Drei Wiederholungen laufen nacheinander; die Browseroberfläche kann sie abbrechen und zeigt KI-Auswahl, tatsächlich akzeptiertes Aktenzeichen, Abweichung, Sollwertvergleich, Ablehnungsgründe, Laufzeit und Tokenverbrauch nebeneinander. Eine vorgeschlagene, aber verworfene Position erscheint in der Vergleichstabelle ausdrücklich **nicht** als erfolgreiche Klassifikation.

## Lernzentrum am Paperless-AI-Endpunkt

Bei `CLASSIFIER_LEARNING_ENABLED=true` sammelt der normale Paperless-AI-Endpunkt `/v1/chat/completions` mit dem vorhandenen `CLASSIFIER_TOKEN`. Paperless AI hängt den Pfad selbst an die konfigurierte Basis-URL `/v1` an; ein separater Produktivpfad oder zweiter Dienstschlüssel ist daher nicht nötig. Jede gültige Dokumentklassifikation über diesen Endpunkt kann Vorschläge erzeugen, einschließlich externer Playground- oder Testläufe. Der reine Verbindungstest `Reply with "OK"`, die Modellsuche und der interne Browser-Playground speichern nichts.

Das Lernzentrum unter `/lernzentrum` ist zusätzlich durch Passkey-Sitzung und Admin-/Bearbeiterfreigabe geschützt. Es zeigt fachlich gefilterte Begriffe, datensparsame Begründungen, Quellkategorien, unabhängige Belegzahlen, Konflikte, Zielpfad und Änderungsvorschau. Dokumentlinks werden nicht angeboten, weil der Klassifikator-Vertrag keine belastbare Paperless-Berechtigungsprüfung bereitstellt. Technische Fehler erzeugen keine Vorschläge; Review-Ergebnisse zählen nicht als unabhängige Bestätigung. Der Sammler ist vom Antwortpfad entkoppelt: SQLite-Fehler beeinträchtigen die Paperless-Antwort nicht.

Die manuelle Freigabe unterstützt Stichwörter, Ergänzungen bestehender Zuordnungen, `classification_hint`, neue Sach- und Untergruppen unter einer vorhandenen Elternposition sowie manuell vergebene Einzelakten. Neue Positionen prüfen das Präfix, den Elternbereich und die nächste freie Untergruppennummer; bestehende Positionen werden nicht umsortiert oder umnummeriert. Für die Aktenplanstruktur gibt es keine automatischen Änderungen. Sämtliche Git-Änderungen werden gegen den jeweils aktuellen Datenrepo-Stand neu aufgebaut, vollständig geladen und validiert, dann ohne Force gepusht. Automatische Änderungen dürfen ausschließlich neue Stichwörter in `register/stichwoerter.yaml` ergänzen, frühestens nach dem konfigurierten Intervall und nur bei mindestens drei verschiedenen produktiven Dokument-HMACs mit Dokumentbeleg, unabhängiger AZ-Evidenz, vorhandenem Ziel und ohne Konflikt. Das Lernzentrum unterscheidet Git-Commit-SHA und den im Webprozess aktiven Snapshot; die Aktivierung erfolgt über den vorhandenen signierten Push-Webhook. Die Funktion bleibt in Bestandsinstallationen aus, die produktive Konfiguration wird mit diesem Release nicht eingeschaltet. Einrichtung und Rückweg: [Betriebsanleitung](betrieb/konfiguration.md#lernzentrum-issue-8), Architektur: [ADR 0007](adr/0007-lernzentrum.md).

### Diagnosewerte interpretieren

- **Eingabe/Vorverarbeitung:** Zeichenlängen von OCR und Zusatzhinweisen, grobe Eingabetokenschätzung, dokumentierte Kürzungen, Übersichtszeichen, Anzahl bereitgestellter Personen und Referenzdatum.
- **Sachgruppenvorauswahl:** vorgeschlagene, gültige und verworfene Sachgruppen samt Begründung. Vier getrennte Listen unterscheiden **ursprüngliche Schemaabweichungen**, **erfolgreiche Normalisierungen**, **verworfene Einzelwerte** und **nicht reparierbare Fehler**. Eine überlange, aber eindeutig zuordenbare Bezeichnung erscheint damit als tolerierte Abweichung und erfolgreiche Auflösung, kein erfundener Code als gültige Position.
- **Faktenextraktion:** Modellfelder samt Validierungsstatus und Zod-Pfad der Schemaverletzungen; jeder Modellaufruf zeigt Laufzeit, vom Provider gemeldete Tokens, Temperatur und Modell. Der Status `valid` bezieht sich auf die strikte Validierung nach der Normalisierung.
- **Kandidatensuche:** Suchanfragen, Treffer je Suchweg (hierarchisch/lexikalisch/Einzelakte), sortierbare Kandidaten mit Code, Bezeichnung, Hierarchie, Positionsart, Suchscore, gewichteter Einzelmerkmale, Gesamtranking, übereinstimmenden Stichwörtern/Elternbegriffen, auslösender Abfrage, Herkunft und Angebotsstatus. Ausgeschlossene Treffer und Kandidaten außerhalb des Suchlimits werden ausgewiesen.
- **Konkrete Positionen und Hinweise:** direkt vorgeschlagene Untergruppen, verwendete fachliche Hinweise mit Angabe, ob sie in die Auswahl eingingen.
- **Datumsbestimmung:** ausgewähltes Datum und dessen Herkunft (explizit oder abgeleitet), Datumsrolle, Auswahlgrund, OCR-Belegkategorie, verworfene Kandidaten, erkannte Widersprüche, Rollenkonflikte und Prüfbedarf. Ein Datum ohne Fundstelle im OCR-Text oder mit Geburts-, Formular-, Druck-, Import-, Gültigkeits-, Frist- oder Lieferdatenrolle wird nicht als Ausstellungsdatum übernommen. Datumswerte erscheinen im Diagnoseexport nur maskiert.
- **Personenrollen und Titel:** Aussteller, Empfänger, Korrespondent und Rolle, betroffene und ausgeschlossene Archivpersonen, Ursprung und bereinigter Betreff, angewandte Ersatzregel und entfernte Namen. Die diagnosezeigten Ablehnungsgründe nennen nur Kategorien (etwa „Vollständiger Personenname im OCR-Text nicht belegt" oder „Person nur als Kontakt oder z. Hd. erwähnt"), keine Namen oder Datumswerte.
- **Tag- und ACL-Vorschlag:** kanonischer Dokumenttyp, Personen-Tags, genau ein ACL-Tag samt Regel, Warnungen und Prüfbedarf. Auch bei angeforderten Tags wird `ACL-Freigabe` ausgeschlossen.
- **Datenschutz:** tatsächliche Anzahl Suchanfragen und Anzahl entfernter sensitiver Suchbegriffe; im erweiterten Export bleiben Identifikatoren maskiert.
- **Fachliche Auswahl:** angebotene Kurz-IDs, Modellwahl, Begründung, alternative ID, Mehrdeutigkeitskennzeichen, abgeleiteter Code, KI-Auswahl, akzeptiertes Aktenzeichen, Ablehnungsgründe, Konflikt mit stärker belegten Kandidaten und Antwortvalidierung.
- **Deterministische Validierung:** ausgeführte Regeln mit Ergebnis und Detail einschließlich der neuen Plausibilitätsprüfung; die alten Evidence-Ablehnungsregeln entfallen. Nach einem Abbruch übersprungene Regeln bleiben explizit markiert.
- **Technische Fehler:** `provider_unavailable`, `provider_authentication`, `rate_limit`, `timeout`, `invalid_model_response`, `extraction_schema_violation`, `selection_schema_violation` oder `internal_error` ordnen Fehler dem Aufrufschritt zu. Providerantworttexte, HTTP-Header und Geheimnisse werden nicht angezeigt.

### Diagnoseexport und Datenschutz

JSON und Markdown werden aus dem aktuellen Browserlauf erstellt und als Download angeboten; es erfolgt keine automatische Übermittlung. Der Standardexport lässt OCR, Dateiname, Prompts, vollständige Antworten, Fakten, Freitexte, Suchbegriffe, KI-Begründungen, Sachgruppenbegründungen, Prüfdetails und personenbezogene Ergebnisfelder weg; Codes, Zahlen, Feedback zu Suchwegen und datenschutzgerechte Normalisierungswarnungen bleiben erhalten. Ein zweistufig ausdrücklich bestätigter Faktenexport enthält zusätzlich Freitexte und kann personenbezogene Daten enthalten. Vor Weitergabe lokal prüfen. Export-POSTs und Seitenantworten sind `no-store`; Eingaben und Läufe landen weder in SQLite, URLs, Logs noch in persistentem Browser-Speicher.

### Reproduzierbare Regressionen

Die automatisierten Tests verwenden ausschließlich synthetische Dokumentformulierungen, synthetische YAML-Fixtures und simulierte Modellantworten. Enthalten sind unter anderem: dynamisch erzeugte Sachgruppen-Enum aus zwei verschiedenen Snapshots, Aktenzeichen allein und mit eindeutiger Bezeichnung, überlange Sachgruppenbezeichnung, gemischte gültige und ungültige Vorschläge, ausschließlich ungültige Vorschläge mit lexikalischem Rückfall, keine blinde Kürzung erfundener Codes, überlange optionale Felder in allen Listen, ungültige einzelne Listeneinträge, ärztlicher Befundbericht ohne wörtliche Übereinstimmung mit `Befunde`, Fahrzeugmietvertrag mit Versicherungsbedingungen, Gehaltsabrechnung mit Krankenversicherungsbeiträgen und lexikalischem Gleichstand, mehr als zwölf Suchbegriffe, überlange Zeitangabe, ungültiger Einzeltermin, ganztägiger Termin, Anrede, mehrere erwähnte Personen mit nur einer Archivperson, Familienbezug, doppelter Name im Betreff, Einzelakte mit und ohne Objektbezug, echte Mehrdeutigkeit, nicht klassifizierbares Dokument, erfundenes Aktenzeichen, Schutz personenbezogener Identifikationsnummern, Temperatur im ausgehenden Provider-Request und die unveränderte Kompatibilität mit Paperless-AI 4.11.0. Keine echten Dokumenttexte, Steuer-IDs, Familiennamen oder Gesundheitsdaten aus produktiven Diagnoseläufen übernehmen. Für eine Reproduktion Modell, Commit des Snapshots, Referenzdatum, Dokumenttyp, Sollcode, Laufstatus und Token-/Laufzeitwerte festhalten. OCR und vollständige Prompts nicht in Git, Tickets oder Logs übernehmen.

## V3.2.1 – OCR-Belegprüfung und Metadatenbereinigung (Issue #15)

Der Paperless-Pilot zeigte unbelegte Zugriffszuordnungen, mitten im Wort abgeschnittene Titel und einen gespeicherten Vorschlag ohne sichtbaren ACL-Tag. V3.2.1 prüft die Modellangaben daher deterministisch gegen den OCR-Text desselben Requests. Es bleibt bei höchstens zwei Modellaufrufen; die Prüfung verwendet keine zusätzliche KI-Stufe.

- **Personen und ACL:** Personen-Tags und ACL werden nur aus betroffenen Archivpersonen abgeleitet, deren vollständiger Name im OCR-Text in normaler oder umgekehrter Reihenfolge belegt ist. Akzent- und Bindestrichvarianten werden normalisiert; ein ähnlicher Vorname oder der bloße Nachname genügt nicht. Eine Nennung als „z. Hd.", Ansprechpartner, Sachbearbeiter oder Unterzeichner stützt keine persönliche ACL, wohl aber ein im Text genanntes betroffenes Kind. Titel, Personen-Tags und ACL verwenden dieselbe geprüfte Identität; jede Person wird nur einmal genannt. Ein gemeinsamer Familien- oder Ehepaarbezug benötigt einen eigenen OCR-Beleg; Rundschreiben ohne namentlichen Bezug erzeugen weder Kindernamen im Titel noch einen Familienzugriff. Bei jeder Unsicherheit gilt `ACL-Prüfen`, niemals `ACL-Freigabe`.
- **Datum:** Ein Ausstellungsdatum wird nur übernommen, wenn es im OCR-Text als vollständiges Datum vorkommt und keine Geburts-, Formular-, Druck-, Import- oder Stammdatenrolle hat. „Im November 2025" rechtfertigt keinen 01.11.2025; unleserliche Datumswerte erzeugen keine scheinbar präzisen Angaben. Die Ablehnung bei unsicherem Datum wurde in V3.2.2 durch eine erfolgreiche Klassifikation mit leerem Datum ersetzt (siehe unten).
- **Titel:** Nach Beibehaltung von Aktenzeichen und Datum wird der Betreff an Wortgrenzen gekürzt und reserviert Platz für einen sinnvollen Betreff. Verwaiste Präpositionen und doppelte Namen werden weiterhin bereinigt.
- **Kanonische Typen:** Aus Dokumentfunktion, `preciseDocumentType` und Synonymen des Snapshots werden BAföG-Bescheid und Leistungsbescheid zu `Bescheid`, Domainrechnung zu `Rechnung` und Lohnsteuerbescheinigung zu `Bescheinigung` aufgelöst. Ein allgemeines Gehaltsrundschreiben wird nicht als individuelle Gehaltsabrechnung behandelt. Die zulässigen Namen stammen ausschließlich aus `metadaten/dokumenttypen.yaml` des aktiven Snapshots.
- **Kaufgegenstand bei Rechnungen:** Synthetische Regressionen decken Routermiete (`I21`, nicht Wohnungsmiete), Buchkauf (`P82.1`), Stoffkauf (`P43.6`), Krankheitshilfe (`P22.3`), Jugendticket-Abo (`P53.3`) und Lohnsteuerbescheinigung (`P33.4`) ab. DieseCodes existieren ausschließlich in synthetischen Test-Fixtures; im Anwendungscode stehen keine festen privaten Aktenzeichen.
- **Diagnose:** Der Playground zeigt datensparsame Ablehnungsgründe für Personen-, Datum- und ACL-Prüfungen; Namen, OCR-Auszüge und Datumswerte erscheinen dort nicht. Fehlt im Paperless-Tag-Enum ein geprüfter ACL-Vorschlag, meldet der Adapter einen Profilfehler statt den Vorschlag stillschweigend zu verlieren – eine mögliche Ursache für den fehlenden Vorschlag im gespeicherten Pilot. Vorhandene Paperless-Tags und Workflows werden vom Klassifikator nicht verändert.

### Erforderliche Datenrepo-Änderungen (potofcoffee/privater-aktenplan)

Die Anwendung enthält bewusst keine privaten Aktenzeichen und keine festen Namenslisten. Für den produktiven Einsatz sind im Datenrepository separat zu prüfen und zu dokumentieren:

1. `metadaten/dokumenttypen.yaml`: Synonyme `BAföG-Bescheid`, `Leistungsbescheid` → `Bescheid`, `Domainrechnung` → `Rechnung`, `Lohnsteuerbescheinigung` → `Bescheinigung`, `Gehaltsrundschreiben` → `Schreiben`. Mehrdeutige Synonyme dürfen nicht auf mehrere kanonische Typen passen.
2. `register/stichwoerter.yaml`: Kaufgegenstände `Routermiete`, `Buchkauf`, `Stoffkauf`, `Krankheitshilfe`, `Jugendticket`/`Jugendticket-Abo`, `Lohnsteuerbescheinigung` mit den fachlich zuständigen, im Snapshot vorhandenen Zielen.
3. `classification_hint`: Abgrenzung `Pflegepflichtversicherung` gegenüber allgemeinen Versicherungen sowie historische Organisationsunterlagen gegenüber privatem Hosting. Diese Abgrenzungen sind fachlich noch zu klären; die Anwendung trifft dafür keine eigene Entscheidung.
4. `CLASSIFIER_PERSONS` und `CLASSIFIER_FAMILY_TAG` bleiben in der geschützten Anwendungskonfiguration; Identitäten, Geburtsdaten und Familiennamen gehören nicht ins Datenrepository.

### Erneuter Pilotlauf vor einer ACL-Freigabe

1. Bestandsdokumente unverändert lassen; ausschließlich neue, eigentümerlose Dokumente im konfigurierten Eingangsbereich verarbeiten.
2. Im Playground je Stichprobe OCR-Text, Referenzdatum und erwartetes Aktenzeichen eingeben, Laufstatus, Ablehnungsgründe, Datum-Fundstelle, Personenbeleg und ACL-Vorschlag prüfen. Keine echten OCR-Auszüge oder Familienidentitäten in Tickets, Logs oder Git übernehmen.
3. In einer isolierten Paperless-Testinstanz das Profil mit eingeschränkter Tag-Auswahl prüfen: Genau ein erlaubter ACL-Vorschlag muss gespeichert werden; fehlt er im Enum, muss der Adapter den Profilfehler melden. Titel, Datum, Textfeld `Aktenzeichen`, vorhandene Tags und Workflows nach dem Speichern erneut auslesen.
4. Erst nach manueller Sichtprüfung der gespeicherten Metadaten darf eine gesonderte Freigabekomponente über `ACL-Freigabe` entscheiden. Automatische Freigaben und Lern-Commits bleiben in diesem Release aus.

## V3.2.2 – Dokumentdatum getrennt validieren (Issue #18)

Der Nachtest zu V3.2.1 zeigte, dass 26 von 30 HTTP-422-Antworten eine Datumsursache hatten. V3.2.2 trennt die Datumsprüfung von der fachlichen Klassifikation. Es bleiben höchstens zwei Modellaufrufe; alle neuen Prüfungen sind deterministisch und arbeiten im Request-Speicher. Details: [ADR 0010](adr/0010-dokumentdatum-getrennt-validieren.md).

- **Datumswerte:** ungültige Kalendertage werden verworfen und weitere Belege geprüft; aus Monat/Jahr entsteht kein Tag. Geburts-, Druck-, Import-, Stammdaten-, Gültigkeits-, Frist- und technische Lieferdaten werden nie zum Ausstellungsdatum. Unterschiedliche Rollen allein sind kein Konflikt; ein OCR-belegtes Ausstellungsdatum gewinnt. Bei zwei gleichrangigen, ungeklärten Ausstellungsdaten bleibt das Datum unbekannt.
- **Ergebnis:** bei fehlendem, ungültigem oder ungelöst widersprüchlichem Datum laufen Kandidatensuche, zweite KI-Stufe und alle übrigen Prüfungen weiter. Bei sonst erfolgreicher Klassifikation folgt HTTP 200 mit `documentDate: ""`, `dateUncertain: true`, `issueDate: null`, `Zuordnung prüfen` bei angeforderten Tags und unveränderten Aktenzeichen-, Typ-, Korrespondent-, Personen- und ACL-Regeln. `ACL-Freigabe` wird nie erteilt. Ein unklares Hauptanliegen oder eine fachliche Mehrdeutigkeit bleibt HTTP 422; technische Fehler bleiben HTTP 503.
- **Titel:** gesichertes Datum `<Aktenzeichen>_YYYYMMDD …`, unsicheres Datum `<Aktenzeichen> <Personen> <Betreff>`. Beide Varianten prüfen Präfix, 128-Zeichen-Limit und Aktenzeichenfeld.
- **Paperless-AI 4.11.0:** `document_date` wird bei unbekanntem Datum ausdrücklich als `""` serialisiert; ein Enum ohne leeren Wert führt zum klar benannten Profilfehler `classification_profile_date_unavailable` (HTTP 503), nicht zu einer globalen Lockerung der Schemavalidierung. Das vorhandene `created` bleibt unverändert, weil der Adapter kein `created`-Feld sendet. Automatische und manuelle Übernahme wurden mit dem synthetischen 4.11.0-Profil geprüft.
- **Lernzentrum und Diagnose:** Datumsunsicherheit ist keine bestätigte Tatsache; das Ergebnis trägt intern `issueDate: null`. Der Playground zeigt Datumsrolle, Auswahlgrund, verworfene Kandidaten und Prüfbedarf; Datumswerte werden im Export maskiert.

### Nachtest der Datumsfälle

Der produktive Nachtest aus Issue #15 wurde nicht gegen echte Dokumente wiederholt. Die elf damaligen Datumsablehnungen (acht widersprüchliche, zwei fehlende und ein ungültiges Datum) sind als synthetische Regressionen nachgestellt:

| Fall (synthetisch)                                            | Ergebnis mit V3.2.2                                                                       |
| ------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| Acht Fälle mit Datumsangaben unterschiedlicher Rolle/Konflikt | Belegtes Ausstellungsdatum übernommen oder HTTP 200 mit leerem Datum                      |
| Zwei Fälle ohne Datumsangabe                                  | HTTP 200, leeres Datum, `Zuordnung prüfen`, vorhandenes Paperless-Datum bleibt            |
| Ein Fall mit ungültigem Kalendertag                           | HTTP 200, leeres Datum, Prüfhinweis, kein erfundener Tag                                  |
| Gehaltsabrechnung mit historischem ELStAM-Lieferdatum         | Lieferdatum ausgeschlossen, HTTP 200 mit leerem Datum statt fälschlich übernommenem Datum |

Zusätzlich bleiben die sieben Fälle der Akzeptanztabelle als synthetische Regressionen erhalten: Domainrechnung mit abweichendem Leistungsende, Lizenz mit „Date of issue"/„Valid through", Rundschreiben mit Einführungstermin und Frist, Bescheid mit späterem Versicherungsbeginn, ELStAM-Lieferdatum, Monat/Jahr beziehungsweise ungültiger Tag beziehungsweise zwei gleichrangige Ausstellungsdaten sowie fehlendes Datum mit unklarem Hauptanliegen (weiterhin HTTP 422).

## V3.2.3 – Archivdatum aus Abrechnungsmonat (Issue #20)

Monatliche ELKW-Gehaltsmitteilungen enthalten häufig nur den Abrechnungsmonat. V3.2.3 erlaubt dafür eine ausdrücklich konfigurierte, eng begrenzte Ausnahme von der Regel „aus Monat und Jahr wird kein Tag erfunden". Details: [ADR 0011](adr/0011-archivdatum-aus-abrechnungsmonat.md).

- **Aktivierung im privaten Datenrepository:** Datei `metadaten/datumsregeln.yaml` im selben, weiterhin read-only eingebundenen Snapshot anlegen und committen. Beispiel für `potofcoffee/privater-aktenplan`:

  ```yaml
  schema_version: 1
  regeln:
    - id: elkw-gehaltsabrechnung
      dokumenttyp: Gehaltsabrechnung
      aktenzeichen: P64.4
      korrespondenten:
        - Evangelische Landeskirche in Württemberg
        - Ev. Landeskirche in Württemberg
        - Evangelischer Oberkirchenrat
        - Evangelischer Oberkirchenrat Zentrale Gehaltsabrechnungsstelle
      bei_fehlendem_ausstellungsdatum: erster_tag_abrechnungsmonat
  ```

  Die Datei ist optional; ohne sie gilt weiterhin V3.2.2. Die Datei wird wie alle anderen YAML-Dateien strikt validiert: eindeutige `id`, bekannte Strategie, keine unbekannten Felder. Bei einer fehlerhaften Datei bleibt der letzte gültige Snapshot aktiv. Es werden keine Geheimnisse oder privaten Einzelakten in die Regeldatei geschrieben.

- **Anwendungsgrenzen:** Die Regel greift erst nach Auflösung von Aktenzeichen, kanonischem Typ und Aussteller und nur wenn alle drei Kriterien zutreffen. Aussteller werden mit normierten vollständigen Namen oder konfigurierten Aliasen abgeglichen; eine bloße Erwähnung im Fließtext genügt nicht. Abgeleitet wird ausschließlich bei fehlendem Ausstellungsdatum und genau einem eindeutig belegten Abrechnungsmonat mit Jahr. Der Monat muss im OCR-Text in Abrechnungskontext stehen; ELStAM-, Gültigkeits-, Geburts- und technische Lieferdaten zählen nicht. Ein belegtes Ausstellungsdatum hat Vorrang; Konflikte, mehrere Monate und konkurrierende Regeln behalten das V3.2.2-Verhalten.
- **Ergebnis:** `documentDate` und Titelpräfix erhalten denselben Monatsersten, zum Beispiel `2024-10-01` und `P64.4_20241001`. Das explizite Ausstellungsdatum in der Diagnose bleibt leer. Die erfolgreiche Ableitung allein erzeugt kein `Zuordnung prüfen`; alle anderen Prüfgründe und ACL-Regeln bleiben erhalten. Der Playground zeigt Regel-ID, Abrechnungsmonat und die Herkunft „Archivdatum aus Abrechnungsmonat". Es gibt keine zusätzlichen Modellaufrufe.

### Synthetische Abnahme

| Fall (synthetisch)                                                                         | Erwartung                                             |
| ------------------------------------------------------------------------------------------ | ----------------------------------------------------- |
| Gehaltsmitteilung Oktober 2024, ELStAM-Lieferdatum 06.12.2023                              | `2024-10-01`, `P64.4_20241001`                        |
| Gehaltsmitteilungen Juni/Juli 2026 ohne Ausstellungsdatum                                  | `2026-06-01` beziehungsweise `2026-07-01`             |
| Juli 2026, ausdrücklich ausgestellt am 25.06.2026                                          | `2026-06-25`, explizites Datum gewinnt                |
| Rundschreiben, Lohnsteuerbescheinigung, anderer Arbeitgeber oder abweichendes Aktenzeichen | Keine Sonderregel                                     |
| Zwei unklare Monate, fehlendes Jahr oder widersprüchliche Ausstellungsdaten                | V3.2.2: leeres Datum, datumsfreier Titel, Prüfhinweis |
| Snapshot ohne Regeldatei                                                                   | V3.2.2-Verhalten                                      |

Paperless-AI-Antwort und Playground werden gemeinsam getestet; es werden ausschließlich synthetische Daten verwendet.

## V3.2.4 – Dokumentbezogene Profilfehler (Issue #23)

Ein Pilotlauf mit HTTP 503 und der Meldung „Das angeforderte Dokumentprofil ist für die Klassifikation nicht verfügbar." ließ Paperless-AI 4.11.0 den KI-Anbieter als unerreichbar melden und die gesamte Warteschlange pausieren. Ursache war ein einzelnes Dokument, dessen Wert das Profil nicht darstellen konnte. V3.2.4 trennt die Fehlerklassen und benennt das betroffene Feld. Details: [ADR 0014](adr/0014-dokumentbezogene-profilfehler.md).

### HTTP-Vertrag

| Situation                                                                    | Status | Code                                                                       | `type`                  |
| ---------------------------------------------------------------------------- | ------ | -------------------------------------------------------------------------- | ----------------------- |
| Ungültige Anfrage (Modell, Stream, Werkzeuge, Schemaform, Dokumentformat)    | 400    | `invalid_request` und weitere                                              | `invalid_request_error` |
| Generell inkompatibles Profil (Titel, Datum oder Aktenzeichen fehlen)        | 400    | `classification_profile_unavailable`                                       | `invalid_request_error` |
| Ansonsten gültiges Profil passt nicht zum konkreten Dokument                 | 422    | `classification_profile_mismatch`                                          | `classification_error`  |
| Fachlicher Prüfbedarf / Mehrdeutigkeit                                       | 422    | `classification_review_required`                                           | `classification_error`  |
| Kein aktiver Snapshot, Abbruch, Anbieter nicht erreichbar, ungültige Antwort | 503    | `service_unavailable`, `upstream_unavailable`, `invalid_model_response`, … | `server_error`          |
| Parallelitätsgrenze, Modellkontingent, Rate-Limit                            | 429    | `rate_limit_exceeded`                                                      | `rate_limit_error`      |

Die Antwort behält das OpenAI-kompatible Format:

```json
{
  "error": {
    "message": "Das Feld document_type lässt den ermittelten Wert nicht zu.",
    "type": "classification_error",
    "param": "document_type",
    "code": "classification_profile_mismatch",
    "reason": "enum_value_missing"
  }
}
```

`param` ist ein sicherer Feldbezeichner aus einer festen Menge, `reason` einer der festen Gründe `enum_value_missing`, `empty_value_not_allowed`, `empty_date_not_allowed`, `value_altered`, `array_size_constraint`, `field_type_unsupported`, `unsupported_schema`, `custom_field_unavailable`, `required_field_unrepresentable` oder `profile_incomplete`. Es werden keine Werte, Enum-Listen, OCR-Auszüge, Modellantworten oder Zugangsdaten übermittelt. Die Diagnosekennung wird aus dem `x-request-id`-Header übernommen, sofern dieser höchstens 128 Zeichen lang ist; anderenfalls erzeugt der Dienst eine `chatcmpl-…`-Kennung.

Jeder Profilfehler wird außerdem strukturiert protokolliert: `requestId`, `snapshotCommit`, `errorCode`, `field`, `reason`, `status` und `durationMs`. Die Meldung ist eine feste deutsche Vorlage je Grund; es erscheinen keine Dokumentinhalte oder Feldwerte im Log. Ein vom Anbieter als `Modellkontingent …` gemeldetes Limit wird unabhängig von der Groß-/Kleinschreibung als HTTP 429 erkannt.

### Reproduzierbarer Nachtest mit Paperless-AI 4.11.0

Der Test verwendet ausschließlich neu eingehende, eigentümerlose synthetische Dokumente in einer isolierten Testinstanz; Bestandsdokumente und Produktivarchive bleiben unberührt.

1. In Paperless-AI „OpenAI-kompatibel" mit Basis-URL `https://aktenplan.christoph-fischer.de/v1`, Modell `aktenplan-classifier` und dem eigenen `CLASSIFIER_TOKEN` konfigurieren. Automatik bleibt aus. Titel, Dokumentdatum und das Textfeld `Aktenzeichen` sind aktiviert; als Dokumenttyp wird in der Paperless-Feldkonfiguration ausschließlich `Gehaltsabrechnung` zugelassen und das Feld als Pflichtfeld gesetzt.
2. Modellliste und Verbindungstest (`Reply with "OK".`) prüfen. Beide Antworten müssen HTTP 200 sein; der Verbindungstest darf kein Dokument klassifizieren.
3. Dokument A mit eindeutigem synthetischem Inhalt einer `Rechnung` manuell analysieren. Erwartung: Die Antwort ist HTTP 422 mit `classification_profile_mismatch`, `param: document_type` und `reason: enum_value_missing`; der Meldungstext nennt das Feld, aber keinen Dokumentwert. Paperless-AI zeigt einen Dokumentfehler, **keinen** „Anbieter nicht erreichbar"-Hinweis. Die Warteschlange bleibt aktiv.
4. Unmittelbar danach Dokument B mit demselben Profil und eindeutiger `Gehaltsabrechnung` analysieren. Erwartung: HTTP 200, `document_type: "Gehaltsabrechnung"` in der Antwort, keine vorherige Anbieter-Pause und keine Verzögerung durch den Fehler von A.
5. Zusätzlich ein Dokument ohne belegtes Datum mit einem Profil ohne leeren `document_date`-Enumwert analysieren. Erwartung: HTTP 422 mit `param: document_date` und `reason: empty_date_not_allowed`; weiterhin HTTP 200 für das nächste kompatible Dokument.
6. In den Aktenplan-Logs die strukturierte Diagnosezeile prüfen: `requestId` (Header oder `chatcmpl-…`), `snapshotCommit`, `errorCode`, `field`, `reason`, `status` und `durationMs` vorhanden; keine OCR-Texte, Feldwerte oder Zugangsdaten.
7. Nach dem Speichern Titel, Datum, Textfeld `Aktenzeichen`, Tags und Workflows in der isolierten Paperless-Instanz erneut auslesen. Der Adapter ändert keine ACL-Regeln und vergibt nie `ACL-Freigabe`.

Die automatisierten API-Tests bilden Schritt 3 und 4 mit zwei aufeinanderfolgenden Anfragen nach; ein echter Upstream-Ausfall wird weiterhin als HTTP 503 und ein Kontingent als HTTP 429 geprüft. Ohne echten Live-Modellzugang bleibt Schritt 2–6 eine manuelle Betriebsprüfung.

## V3.2.5 – Zuverlässigere Zuordnung und Diagnose (Issue #24)

Die Pipeline prüft Datumswerte vor der Übernahme nach OCR-Beleg und Rolle. `Gilt-ab`, Eintritts-, Geburts-, Liefer- und ähnliche Daten gewinnen nicht als Ausstellungsdatum und erzeugen keinen Scheinkonflikt, der eine konfigurierte Datumsregel blockiert. Der eindeutige Hauptmonat wird aus der OCR-Überschrift auch bei Zeilenwechseln, dazwischenstehenden Abrechnungsnummern und fehlender oder unvollständiger Modellperiode erkannt; Rückrechnungen werden abgegrenzt, der Aussteller wird vor dem Aliasabgleich von Adresszusätzen getrennt. Bei praktisch unleserlichem Text ohne Funktionsbeleg gibt es fachliches Review; Platzhalter als Korrespondent und Orts-/Schadensstellenrollen werden nicht als Gegenpartei gespeichert.

Private Gehaltsnachweise ohne dienstlichen Anlass erhalten keinen `Dienstlich – prüfen`-Hinweis; bei kombinierten Belegen führt der kirchliche Buchungsbeleg. Neue Synonyme und fachliche Hinweise aus dem Datenrepo werden für Spendenbescheinigung, Fahrschulnachweis, Lohnsteuerbescheinigung, OP-Bericht, Kfz-Mietvertrag und Leasingabrechnung genutzt; eine Einzelakte wird nur bei konkretem Objektbezug oder eindeutiger Modellvorauswahl bevorzugt. ACL-Schutzregeln, das Paperless-AI-Profil und die Höchstzahl von zwei Modellaufrufen bleiben unverändert.

Der Playground zeigt jetzt die aktiven Datumsregeln des Snapshots, den Snapshot-Commit, den Regelstatus und den konkreten Grund für Anwendung oder Ablehnung. Das Diagnosefeld `dates.ruleApplied` und `dates.ruleReason` ergänzt die bestehenden Angaben; Datumswerte bleiben im Export maskiert. Details in [ADR 0015](adr/0015-issue24-klassifikationszuverlaessigkeit.md).

### Betriebliche Beobachtungen getrennt behandeln

Vier PATCH-Timeouts trotz später sichtbarer Metadaten und 17 unveränderte Dokumente ohne Fehlerlisteneintrag sind **zwei getrennte Befunde**. Die Anwendung führt keine PATCH-Aufrufe aus. Zeitabgleich, Warteschlange, Verlauf, Filter, Serverlogs und der gespeicherte Zustand vor einer Wiederholung sind in [Diagnose und Nachtest](betrieb/diagnose-paperless-ai.md) beschrieben. Ursachen bleiben offen, bis Logs sie belegen; pauschale Wiederholungen und Änderungen an Fremdsystemen sind ausgeschlossen.

## V3.2.6 – Private Auslagennachweise und Datumsfälle (Issue #25)

Ausgehend von V3.2.5 und dem echten Snapshot mit P64.7 „Berufliche Auslagen und Erstattungen" werden persönliche Kopien kirchlicher Ausgabenbelege als private Erstattungsnachweise erkannt. Entscheidend ist die Kombination aus Buchungsbeleg-/Ausgabenformular, im OCR belegter Auszahlung an eine eindeutig identifizierte Archivperson und privater Ablagekonvention. Die konkrete Konvention liegt im vorhandenen `classification_hint` der Position und im Stichwortregister des Datenrepositories, die Personsnamen in der geschützten Anwendungskonfiguration. Es gibt keine hartcodierten Aktenzeichen, Namen, Organisationen oder Dokument-IDs. Ohne Formular, bei fremdem Zahlungsempfänger oder bei rein institutionellem Original bleibt die bisherige Entscheidung erhalten.

Bei erkannter Erstattung erhält die Position mit passendem Fachhinweis eigene Evidenz und einen reservierten Platz im Kandidatenangebot, damit sie weder im Kandidatenlimit verloren geht noch mangels Evidenz von der Plausibilitätsprüfung verworfen wird. Der Diagnoseexport enthält `refund` mit Erkennungsstatus, `settled`, `application`, Hinweis-Aktenzeichen und datensparsammer Begründung; ein fehlendes Angebot wird als Ablehnungsgrund festgehalten. Alte gespeicherte Titel werden nicht als Nachweis für eine neue Auswahl benutzt.

Abgewickelte Erstattungen erhalten den kanonischen Typ `Abrechnung`, echte Anträge `Antrag` – beides aus dem geladenen Metadatenverzeichnis. Ein Kaufgegenstand aus einem beigefügten Beleg kann als Betreffzusatz erscheinen; die auszahlende Stelle bleibt Korrespondent, das Kaufdatum wird vom Belegdatum getrennt und ein Zahlungsstatus ohne Beleg nicht behauptet. Private Erstattungen erhalten weder `dienstlich` noch `Dienstlich – prüfen` allein wegen des kirchlichen Formulars; ACL-Tags bleiben an validierte Betroffenheit gebunden.

Für Gehaltsabrechnungen gewinnt der im OCR-Überschriftskopf eindeutig belegte Abrechnungsmonat jetzt auch dann, wenn ein neutrales Bestandsdatum im Text steht oder die Modellperiode aus fachfremden Altdaten stammt und im OCR nicht belegt ist. Ein ausdrücklich belegtes Ausstellungsdatum, zwei im OCR belegte Monate und echte Konflikte bleiben Sperrgründe; bei fehlendem gesichertem Wert wird weiterhin das leere Datum ausgegeben. Datum und Titelpräfix werden konsistent gesetzt, der ausschlaggebende Regelgrund bleibt im Playground sichtbar.

Bei praktisch unleserlichem OCR ersetzt eine Modellbehauptung keinen fehlenden Textbeleg: ohne zusammenhängend belegte Dokumentfunktion gibt es Review/422 und keine Lernvorschläge. Generische Rollen wie „Arztpraxis oder medizinische Einrichtung" und „Mietfahrzeugvermieter" werden als unbelegte Korrespondenten verworfen; ist das Feld optional, bleibt es leer, sonst folgt der präzise Profilfehler aus #23. Doppelte Namen und verwaiste Präpositionen im Betreff werden bereinigt; nicht validierte Namen aus der Konfiguration dürfen die Personenauflösung nicht umgehen. Fahrschulnachweise werden über das Datenrepository als `Bescheinigung` aufgelöst.

Paperless-AI-Vertrag, ACL-Schutzregeln, höchstens zwei Modellaufrufe und bestehende Freigaberegeln bleiben unverändert. Details in [ADR 0016](adr/0016-issue25-private-erstattungsnachweise.md); Beispiele für den Datenrepo in [YAML-Datenvertrag](yaml-schema.md#fachkonvention-für-private-erstattungen-issue-25). Der Nachtest ist in [Diagnose und Nachtest](betrieb/diagnose-paperless-ai.md) ergänzt.

## V3.2.7 – Unbekannter Korrespondent und Profil-Leerwerte (Issue #31)

Produktive Klassifizierungen scheiterten bei allgemeinen AGB, Merkblättern und Dokumenten ohne eindeutig erkennbaren Aussteller mit `HTTP 422: Das Feld correspondent benötigt einen Leerwert, den das Profil nicht zulässt.` Ursache war nicht das Paperless-AI-Profil, sondern die Leerwertprüfung des Adapters: Für ein Pflichtfeld ohne Enum prüfte `emptyEnum()` ausschließlich ein Enum-String `''` und verwarf auch ein offenes `{ "type": "string" }`, obwohl dieses Schema den leeren String zulässt. Paperless-AI 4.11.0 erzeugt in `buildJsonSchema()` für einen nicht eingeschränkten Korrespondenten genau dieses Pflichtfeld `{ "type": "string", "description": "Sender/institution in the shortest form, empty if unknown" }`; bei eingeschränkten Korrespondenten ergänzt es `''` als Enum-Wert (bis 400 bestehende Korrespondenten), darüber fällt es wieder auf den offenen String zurück. Der Applier `planAutomaticUpdate()` prüft vor dem Schreiben `if (p.functions.correspondent && s.correspondent)` und wendet damit weder `""` noch `null` an; ein vorhandener Korrespondent bleibt erhalten, und es wird kein Korrespondent angelegt oder aufgelöst. Titel, Dokumentdatum, Dokumenttyp und Aktenzeichen werden weiterhin übertragen, sofern die jeweiligen Felder gültig sind.

Der Adapter leitet einen fehlenden Wert jetzt ausdrücklich aus dem Feld-Schema ab und erfindet keinen Ersatzwert:

- **Optionales Feld:** Bei fehlendem Wert wird das Feld weggelassen; es entsteht auch kein Objektschlüssel mit `undefined`.
- **Nullable Pflichtfeld:** Erlaubt das Schema ausdrücklich `null` (`type: ["string", "null"]`, `type: "null"` oder `nullable: true`) und steht `null` im Enum oder es gibt kein Enum, wird `null` gesendet.
- **Zulässiger leerer String:** Erlaubt ein Pflichtfeld eine Zeichenkette ohne Enum oder enthält das Enum `''`, wird `""` gesendet – für Paperless-AI 4.11.0 ist dies der normale offene Korrespondent und eine Nichtänderung.
- **Pflicht-Enum ohne Leerwert:** Enthält ein Pflicht-Enum weder `''` noch `null`, bleibt es beim präzisen Dokumentfehler HTTP 422 `classification_profile_mismatch` mit `param: correspondent` und `reason: empty_value_not_allowed`. Es werden weder ein vorhandenes Enum-Element oder ein Platzhalter noch eine stillschweigende Schemalockerung verwendet.
- **Bekannter Korrespondent:** Ein eindeutig ermittelter Wert wird unverändert übertragen; ein vorhandenes Enum bestimmt weiterhin nur die Schreibweise. Korrespondenten bleiben ein offenes Vokabular, es gibt keine pauschale Beschränkung auf bestehende Einträge.

Dieselbe Schemaableitung gilt für `document_type` und `language`: Ein fehlender optionaler Dokumenttyp oder eine unbekannte optionale Sprache wird weggelassen; bei Pflichtfeldern werden nur zulässige Leerwerte gesendet. `document_date` behält seine getrennte Prüfung aus V3.2.2 (ausdrücklich `""` bei unbekanntem Datum, sonst `empty_date_not_allowed`). Ein leeres `events`-Array bleibt bei vorhandenem Terminschema die schema-konforme Nichtänderung. Tags, Aktenzeichen und bestehende ACL-Regeln bleiben unverändert.

### Kompatible Paperless-AI-Konfiguration

In Paperless-AI 4.11.0 ist die Funktion **Korrespondent** ohne Einschränkung auf bestehende Korrespondenten die passende offene Konfiguration. Wird die Korrespondentenauswahl eingeschränkt, muss das erzeugte Profil im Pflicht-Enum `''` enthalten (die Standard-Schemaerzeugung von 4.11.0 tut dies) oder `null` ausdrücklich zulassen. Ein manuell erzeugtes oder abweichend konfiguriertes Pflicht-Enum ohne Leerwert ist mit dem Adapter unvereinbar; die Korrektur gehört dann in das Profil bzw. dessen Schemaerzeugung (Leerwert zulassen oder Einschränkung aufheben), nicht in eine Lockerung der Schemaprüfung. Die Anwendung ändert keine produktiven Paperless-AI-Profile, Dokumente, Berechtigungen oder Workflows.

Regressions- und Integrationstests in `test/classifier/issue31.test.ts` decken fehlenden Korrespondenten bei optionalem Feld, nullable Pflichtfeld, zulässigen leeren String, Pflicht-Enum ohne Leerwert und bekannte Korrespondenten ab. Ein realistisches 4.11.0-Schema mit nachgebildetem Applier-Verhalten prüft, dass AGB ohne Aussteller Titel und Aktenzeichen erhalten, ein vorhandener Korrespondent unverändert bleibt und keine unerwünschte Metadatenanlage erfolgt. Fehlermeldung und strukturierte Logs enthalten weiterhin nur feste Feldpfade und Gründe, keine Dokumentinhalte, Werte oder Enum-Listen. Details in [ADR 0022](adr/0022-issue31-unbekannter-korrespondent.md); der Nachtest steht in [Diagnose und Nachtest](betrieb/diagnose-paperless-ai.md).

## V3.3.0 – Best-Effort-Ablage, hierarchische Rückfälle und OCR-Diagnostik (Issue #33)

Der erste vollständige Inbox-Lauf am 19.12.2026 zeigte zahlreiche fachliche HTTP-422-Abbrüche. Fachliche Unsicherheit allein löst im neuen Standardprofil `CLASSIFIER_MODE=best-effort` keinen technischen Fehler und keinen 422-Abbruch mehr aus. Der strenge Modus bleibt für Diagnostik und Vertragstests über `CLASSIFIER_MODE=strict` verfügbar. Details und Alternativen: [ADR 0024](adr/0024-issue33-best-effort-klassifikation.md).

### Ursacheninventar statt Vermutungen

Alle Abbruchpfade der Pipeline und des Paperless-Adapters wurden inventarisiert: unleserlicher Text/fehlender Funktionsbeleg, `facts.ambiguous`, fehlende Kandidaten, Enthaltung/Mehrdeutigkeit/unbegründeter Konflikt, Auswahl außerhalb der Kandidaten, Einzelakte ohne Objektbezug, Titel-/Plausibilitätsprüfung sowie echte Paperless-Profilfehler. Einzelne Pfade sind OCR-/Qualitätsheuristik (etwa kurze oder nummerreiche Texte), andere Suchabdeckung, Extraktion oder überstrenger Entscheidung. Die lokale Reproduktion nutzt ausschließlich synthetische Fixtures und simulierte Modellantworten; produktive Dokumentinhalte, IDs, Titel oder Queue-Exporte wurden nicht übernommen. Die fünf beobachteten 422-Kategorien sind in `test/classifier/issue33.test.ts` als eigene Fälle abgebildet. Ein Vorher/Nachher-Vergleich der produktiven Fehlerqueue bleibt wegen Datenschutz und fehlender Freigabe ein externer Betriebsnachtest; die Anwendung führt keine Queue-Resets oder pauschalen Wiederholungen aus.

### Konfiguration und Modi

- `CLASSIFIER_MODE=best-effort` ist der Standard der Anwendung. Fachliche Unsicherheit erzeugt mit gültigem Aktenzeichen eine Paperless-kompatible Antwort mit Prüf-Tag; technische Fehler (Providerausfall, Kontingent, ungültige Extraktionsantwort), echte Profilfehler und unzulässige Schemas bleiben getrennt.
- `CLASSIFIER_MODE=strict` stellt das bisherige Diagnoseverhalten wieder her: Review-Ergebnisse werden als HTTP 422 `classification_review_required` gemeldet.
- `CLASSIFIER_FALLBACK_CODE` benennt optional eine **im aktiven Snapshot vorhandene, ablagefähige** Auffangposition (Gruppe, Sachgruppe oder Untergruppe). Sie wird nie erfunden und nie automatisch angelegt. Ist der Wert leer oder nicht im Snapshot, bleibt bei fehlenden Treffern bzw. unleserlichem OCR der explizite fachliche Prüfstatus mit `fallbackMissing=true` und maschinenlesbaren Gründen sichtbar; das ist Konfigurations-/Aktenplanbedarf. Einzelakten sind keine generische Auffangposition.

### Auswahl, Normalisierung und Rückfall

Die zweite Modellstufe erhält jetzt ein JSON-Schema mit den stabilen angebotenen Kandidaten-IDs als Enum (plus `null`) für Haupt- und Alternativauswahl. Antworten werden getrimmt, case-insensitiv auf ID oder exakt angebotenen Code normalisiert und gegen das Angebot validiert. Nicht blind übernommen werden fremde IDs, nicht angebotene Codes, erfundene Aktenzeichen oder beliebige Strings.

Im Best-Effort-Profil gilt bei Enthaltung, ungültiger/unparsebarer Auswahl, Auswahl außerhalb der Kandidaten, unbegründetem Konflikt gegen einen stärkeren Stichworttreffer, Mehrdeutigkeit oder nicht mehr zulässiger Einzelakte ein deterministischer Rückfall:

1. eindeutig beste belegte zulässige Position mit `Zuordnung prüfen` und Unsicherheitskennzeichnung;
2. bei gleichwertigen Unterpositionen die nächste gültige ablagefähige Oberposition;
3. sonst die konfigurierte, im Snapshot validierte Auffangposition;
4. ohne zulässige Wahl der explizite fachliche Prüfstatus (kein erfundenes Aktenzeichen, keine willkürliche lexikografische Auswahl).

Ergebnis und Trace tragen `decisionMode`, `uncertain`, `fallback { used, kind, reason, alternatives }`; der Trace zusätzlich `selection.decisionMode`, `selection.fallbackUsed`, `selection.fallbackKind`, `selection.fallbackReason`, `selection.modelCandidateId`, `selection.modelCode`. Der Playground zeigt Modus, Auffangposition, Rückfallgrund, Alternativen und OCR-Qualität und exportiert diese Angaben datensparsam. Der Prüf-Tag `Zuordnung prüfen` ist ausdrücklich kein technischer Fehler; in der Autoarchivierung führt er zur Prüfkennzeichnung, nicht zu einem technischen Abbruch.

### Erweiterte Suche und Sekundärevidenz

- Der Suchindex berücksichtigt Aktenzeichen, Titel, vollständigen hierarchischen Pfad, Beschreibung/`classification_hint`, Stichwörter und Metadatensynonyme des kanonischen Dokumenttyps. Bei fehlendem exaktem Registertreffer folgen ODER-/Einzelbegriffsanfragen; im Best-Effort-Profil zusätzlich Einzeltoken aus den vorhandenen Begriffen.
- Belegte Treffer ergänzen vorhandene ablagefähige Oberpositionen als Rückfallkandidaten. Eine Begrenzung je Zweig liefert Kandidatenvielfalt statt vieler nahezu identischer Treffer.
- Aussagekräftige Bestandteile des Originaldateinamens und eines tatsächlich im Request vorhandenen Titels sind ausschließlich schwache Sekundärevidenz (`secondary`-Gewicht, kein exakter Stichwort-/Typbeleg). Generische Scan- und Rechnungsnamen, reine Nummern und Datumspräfixe werden verworfen; aus Dateinamen werden weder Dokumentart noch Aussteller erfunden. Der optionale Parser akzeptiert eine zusätzliche Zeile `Existing title: …` vor `Document content:`, und die Orchestrierung übergibt ihren vorhandenen Titel als `existingTitle`. Fehlen Metadaten im Request, werden sie nicht vorausgesetzt. Ein vorhandenes Aktenzeichen im Paperless-Bestand ist kein Wahrheitsbeweis und ersetzt keine Validierung; Autoarchivierung schützt bestehende manuelle Werte.

### OCR-Qualität, kurze Texte und unleserliche Dokumente

Die bisherige Qualitätsheuristik verwarf kurze oder zahlreiche Nummern/Daten enthaltende Texte zu leicht. Die neue Bewertung zählt auswertbare Wörter und das Verhältnis von Buchstaben zu Alphanumerik: `Rechnung Nr. 4711 vom 01.02.2025`, `Ticket`, `AGB` und kurze lesbare Belege bleiben lesbar; reine Platzhalter-/Rauschreste (`xxxx #### ???? ###`) oder überwiegend numerisches Rauschen bleiben unleserlich. Die Diagnose enthält `trace.ocr { quality, characters, letters, digits, meaningfulWords, reason, required }` sowie `ocrQuality` am Ergebnis; der Route-Fehler enthält bei Bedarf `reasonCode=ocr_unreadable`, `ocrRequired=true` und `fallbackMissing`.

Bei tatsächlich unleserlichem Inhalt ohne Funktionsbeleg werden keine Personen, Daten, Korrespondenten oder Sachverhalte aus der Modellbehauptung übernommen. Mit gültiger Auffangposition entsteht eine sichere Zuordnung nur auf diese Position mit leerem Datum, leerem Korrespondent, ohne Personen-/Familien-Tag, `ACL-Prüfen` und `Zuordnung prüfen`; die Titelbildung enthält keine erfundenen Namen. Ohne Auffangposition gibt es den expliziten Prüfstatus mit `reasonCode=ocr_unreadable`, nicht einen technischen Fehler. Lesbare Fragmente mit Funktionsbeleg bleiben der bisherigen vorsichtigen Prüfung von Person, Datum, Korrespondent und Dokumentfunktion unterworfen. Die Autoarchivierung unterscheidet OCR-Bedarf (`unleserlich`, dauerhaft) von fachlicher Unsicherheit und erhält bei unleserlichem OCR vorhandene manuelle Titel-, Datums- und Aktenzeichenwerte.

Die tatsächliche OCR-Verkettung (ob vor der Klassifikation ein OCR-Fallback lief, welcher Text übergeben wurde) liegt außerhalb des Klassifikators in Paperless/Paperless-AI. Der Klassifikator protokolliert ausschließlich Qualitätsmerkmale des tatsächlich übergebenen Textes, nicht den Inhalt. Passwortgeschützte PDFs, Paperless-404 (auch bei fehlender Sichtbarkeit), fehlender Text oder Textextraktionsfehler sind vorgelagerte Integrationsfehler: keine Rechteausweitung, kein Passwortumgehen, keine Löschung und keine Endlos-Wiederholung unveränderter Eingaben.

### Kontext, Dokumentfamilien und historische Unterlagen

Extraktion und Auswahl behandeln künftig dokumentübergreifend:

- Sammeldokumente, Anlagen, Rundbriefe, Vorlagen, Programme, Protokolle, Informationsmaterial und Mehrthemen-Dokumente werden nach dem übergeordneten archivischen Zweck eingeordnet, statt allein wegen mehrerer Themen abzubrechen.
- Historische berufliche und ehrenamtliche Unterlagen – Gottesdienstabläufe, Predigt-/theologische Materialien, ökumenische Zusammenarbeit, Gemeindeleitung, Gremienprotokolle und Anlagen, Veranstaltungsplanung, Einladungen, Konzerteinladungen, Newsletter, Pressearbeit, Kinder-/Jugendarbeit, Schutzkonzepte, Vereins-/Verbandsarbeit – sind Archivgut der archivierenden Personen (`privateContext=true`) und keine heutigen dienstlichen Vorgänge oder privaten Auslagenerstattungen. Die Tag-Ableitung vergibt für historische Kontexte nicht pauschal `dienstlich` oder `Dienstlich – prüfen`.
- Dokumentfunktion und persönlicher Bezug werden getrennt beurteilt: Lebensmittelbeleg, Kfz-Steuer-SEPA-Mandat (Sachzweck statt Zahlungsform), medizinische Vorbereitungshinweise (kein Befundbericht), Versicherungsbeitragsanpassung (Mitteilung der Versicherung, keine beliebige Rechnung), Nachruf, Konzerteinladung, Lieferschein, Gutschein, Ticket, Bankmitteilung, Führungszeugnis (Bescheinigung/Zeugnis) gegenüber allgemeiner Rechts-/Schutzinformation (Informationsmaterial).

Fehlende Sachgebiete, Registerbegriffe und Abgrenzungen im privaten Datenrepo werden getrennt und überprüfbar in [Datenrepo-Änderungsvorschläge Issue #33](datenrepo-aenderungsvorschlaege-issue33.md) dokumentiert. Im Anwendungscode stehen keine privaten Aktenzeichen oder Sonderregeln.

### Sicherheit, ACL, Lernzentrum und Aufwandsgrenzen

Fachliche Unsicherheit und Personen-/ACL-Sicherheit bleiben unabhängig: Personen-Tags und ACL-Vorschläge benötigen weiterhin OCR-Beleg, geschützte Identitäten und die bestehende Identitätsprüfung; `ACL-Freigabe` wird nie vorgeschlagen, bei unklarer Identität gilt `ACL-Prüfen`; vorhandene legitime Rechte bleiben unverändert. Ein unsicherer fachlicher Rückfall allein gewährt keine zusätzlichen Rechte. Unsichere Rückfälle und Auffangpositionen sind keine qualifizierten automatischen Lernbelege (`independent=false`); kontrollierte Korrekturen können weiterhin über das Lernzentrum laufen. Es bleiben höchstens zwei reguläre Modellaufrufe pro Dokument (unleserliche Fälle höchstens einer); Sucherweiterung und Rückfall sind deterministisch. Unbekannte optionale Metadaten werden weiterhin weggelassen bzw. schema-konform als unverändert behandelt (Issue #31).

### Wiederverarbeitung, Rollout und Rückfall

Erfolgreiche Dokumente werden nicht pauschal erneut verarbeitet. Die geschützte Autoarchivierungs-Oberfläche bietet für dauerhaft fehlgeschlagene Eingangsaufträge (`pruefung`) die ausdrückliche Aktion **Fehlgeschlagene gezielt erneut vormerken**, die ausschließlich `reklassifizierung`-Aufträge für diese Dokumente anlegt und protokolliert. Automatische Queue-Resets oder Bestandsläufe finden nicht statt.

Rollout: `CLASSIFIER_MODE=best-effort` (Standard) und optional eine geprüfte `CLASSIFIER_FALLBACK_CODE`-Position in `.env`; danach Neustart und Playground-/Testinstanzprüfung. Rückfall auf das strenge Profil: `CLASSIFIER_MODE=strict` setzen, Auffangposition leeren und Aktenplan neu starten; technische Fehler- und Profilfehlerverträge bleiben unverändert. Eine fehlende Auffangposition wird sichtbar als Aktenplan-/Konfigurationsbedarf gemeldet und im Playground sowie in den Logs (`reasonCode`, `fallbackMissing`, `ocrRequired`) ausgewiesen.

## Verbleibende Einschränkungen

1. Lokale simulierte Modellantworten belegen weder einen Live-Modellzugang noch die tatsächliche Klassifikationsgüte.
2. Die hierarchische Vorauswahl und die lexikalische Gewichtung sind heuristisch; die fachliche Entscheidung bleibt bei der zweiten KI-Stufe, kann aber bei Widersprüchen zur manuellen Prüfung führen.
3. Kein automatischer Wiederholungsversuch bei nicht reparierbaren Extraktionsfehlern; der Playground erlaubt manuell bis zu drei Läufe.
4. Die Paperless-AI-Temperatur wird bewusst ignoriert; `CLASSIFIER_TEMPERATURE` ist die einzige steuerbare Einstellung.
5. Paperless-AI kann bei einem Fehler beim Speichern der `custom_fields` Titel und Datum trotzdem speichern. Der Klassifikator kann das nicht atomar verhindern; der Integrationstest muss die gespeicherten Metadaten erneut auslesen.
6. Die Anfrage enthält keine Dokument-ID, keinen Besitzer, keine vorhandenen Tags und kein Aktenzeichen. Der Klassifikator kann alte ACL-Tags daher nicht erkennen; eine spätere Freigabekomponente muss vorhandene ACL-Tags und Rechte prüfen und Konflikte bereinigen, bevor `ACL-Freigabe` gesetzt wird.
7. Die kompakte Übersicht und die Kandidateninformationen sind begrenzt; bei sehr großen Aktenplänen können relevante Positionen außerhalb der Vorauswahl liegen. Die unabhängige lexikalische Suche bleibt als Rückfall erhalten.
8. Der Playground zeigt Diagnosewerte, aber keine dauerhafte Prüfwarteschlange; `classification_review_required` muss im Paperless-AI-Workflow berücksichtigt werden.
9. Der tatsächliche Auslöseweg für neu eingehende Dokumente, echte Kontingente und der produktive Reverse-Proxy bleiben Betriebsprüfungen.

## Kontrollierter Pilot und Rückweg

Ein späterer Pilot soll ausschließlich neu eingehende, eigentümerlose Dokumente mit eigenem Eingangstag verarbeiten. Vor Analyse bei bereits gesetztem Aktenzeichen überspringen, sofern der konkrete Auslöseweg diese Vorprüfung durchläuft. Explizite Prompts und Workflow-Aufträge können diese normale Vorprüfung umgehen. Den tatsächlichen Auslöseweg zuerst in der installierten Paperless-AI-Version prüfen. Die Sichtbarkeit der rund 1.650 Bestandsdokumente für den Dienstbenutzer grenzt den Eingang nicht ein. Dieser Auftrag schaltet Automatik nicht ein und stößt keinen Bestandslauf an.

Rückweg: Automatik ausschalten, vorherige Anbieter- und Promptkonfiguration wiederherstellen, `CLASSIFIER_ENABLED=false` setzen und Aktenplan neu starten, Dienstschlüssel in Paperless-AI widerrufen und nicht mehr benötigte KI-Secrets entfernen. Den temporären Patch zur Erhöhung externer Tokenlimits benötigt diese Integration nicht.

## Lokale Abnahme und offene Live-Prüfungen

Die lokalen Tests verwenden ausschließlich synthetische YAML-Daten und simulierte Modellantworten. Der vollständige Vollcheck `./aktenplan check` umfasst Formatprüfung, Lint, Typprüfung, Unit-Tests und Build; `./aktenplan npm audit --audit-level=high` meldet keine Schwachstellen; das Produktionsimage lässt sich bauen. Die Browserprüfungen umfassen weiterhin axe und mobile Darstellung des Playgrounds im Passkey-Lauf; der kombinierte Passkey-OAuth-Lauf erreicht nach Consent weiterhin nicht den Callback. Die lokalen Prüfungen belegen weder Zugriff auf das KI-Konto noch Modellqualität. Vor echtem Betrieb bleiben offen: HTTPS-/Reverse-Proxy-Prüfung, Live-Verbindungstest einschließlich Kontingent, Paperless-AI-4.11.0-Einstellungstest, repräsentative Playground-Stichprobe, isolierter Paperless-ngx-Speichertest und die tatsächliche Auslöseweg-Prüfung. Es erfolgte in diesem Auftrag keine automatische Bestandsverarbeitung und keine Änderung am produktiven Paperless-Archiv.
