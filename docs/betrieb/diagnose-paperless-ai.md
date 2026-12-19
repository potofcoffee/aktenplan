# Diagnose und Nachtest: Paperless-AI und Paperless-ngx (Issue #24)

Stand: 2026-12-17. Diese Anleitung beschreibt **Prüfschritte**, keine Ursachen. Vier_beobachtete PATCH-Timeouts nach 60 Sekunden und 17 unveränderte Dokumente ohne Fehlerlisteneintrag werden getrennt betrachtet. Solange keine Logs vorliegen, bleiben die Ursachen offen.

## Zuständigkeit abgrenzen

Die Aktenplan-Anwendung antwortet ausschließlich auf den OpenAI-kompatiblen Analyseaufruf von Paperless-AI und liefert Titel, Datum, Tags und das Textfeld `Aktenzeichen` zurück. **Die Anwendung führt selbst keine PATCH-Aufrufe aus**, weder an Paperless-AI noch an Paperless-ngx. Sie steuert weder die Warteschlange noch Workflows, Filter oder den Speicherzeitpunkt. Deshalb werden hier keine Timeouts „repariert" und keine Fremdsysteme geändert.

Vor jeder erneuten Analyse oder Wiederholung: gespeicherten Zustand prüfen. Ein später sichtbarer Wert kann bereits gespeichert worden sein; eine pauschale Wiederholung kann Metadaten überschreiben oder doppelte Einträge erzeugen.

## Fall A: Vier PATCH-Timeouts nach 60 Sekunden

1. **Zeitabgleich:** Uhren von Paperless-AI, Paperless-ngx, Reverse-Proxy und Aktenplan-Server gegeneinander prüfen (gleiche Zeitzone, NTP). Nur mit synchronen Uhren sind Zeitstempel vergleichbar.
2. **Zeitfenster eingrenzen:** Die vier betroffenen Dokumente anhand ihrer Dokument-IDs und der HTTP-Logs des PATCH-Ziels auf einen Zeitraum eingrenzen. Beginn, Ende und Dauer des PATCH-Aufrufs notieren; 60 Sekunden sind ein Auffälligkeitswert, kein Beleg für eine Ursache.
3. **Queue prüfen:** In Paperless-AI den Zustand der Warteschlange zum selben Zeitpunkt prüfen: liefen weitere Aufträge, wurde ein Auftrag pausiert, gab es eine Statusänderung? Keine Annahme, dass der Analyseaufruf die PATCH-Antwort verursacht hat.
4. **Verlauf prüfen:** Dokumentenverlauf in Paperless-ngx und Aufgabenverlauf in Paperless-AI getrennt auslesen. Relevante Ereignisse sind PATCH-Status, Antwortzeit, Retry und ggf. Fehlerklasse – nicht der Klassifikationsinhalt.
5. **Filter und Workflows prüfen:** Die Filter, die auf diese Dokumente wirken, sowie Workflow-Regeln und deren Reihenfolge dokumentieren. Keine Regel ändern; nur feststellen, welche Regeln zum Zeitpunkt des PATCH aktiv waren.
6. **Serverlogs korrelieren:** Logs von Paperless-AI, Paperless-ngx, Proxy und Aktenplan anhand von Dokument-ID und Zeitstempel zusammenlegen. Im Aktenplan-Log stehen strukturiert `requestId`, `snapshotCommit`, `errorCode`, `field`, `reason`, `status` und `durationMs`; bei HTTP 503 oder abgebrochenem Analyseaufruf endet der Aktenplan-Lauf nach spätestens 60 Sekunden. Daraus folgt nicht, dass der PATCH-Aufruf dieselbe Ursache hat.
7. **Gespeicherten Zustand prüfen:** Titel, Dokumentdatum, Textfeld `Aktenzeichen`, Tags und Workflow-Ergebnisse der vier Dokumente **vor** einer Wiederholung auslesen. Wenn die Metadaten später sichtbar sind, zuerst klären, ob sie zwischenzeitlich durch einen anderen Schritt gespeichert wurden.
8. **Erst dann entscheiden:** Eine erneute Analyse nur mit neuem, eigentümerlosem synthetischem Dokument in einer isolierten Testinstanz. Keine pauschale Wiederholung der vier Dokumente, kein Eingriff in Queue, Filter oder Workflows und keine Annahme einer Ursache ohne Logbeleg.

## Fall B: 17 unveränderte Dokumente ohne Fehlerlisteneintrag

1. **Abgrenzung:** Die 17 Dokumente anhand ihrer IDs und des Eingangstags auflisten. Prüfen, ob sie überhaupt einen Analyseaufruf ausgelöst haben oder nur im Bestand lagen. Der Aktenplan sieht nur eingehende Analyseanfragen, keine unbearbeiteten Bestandsdokumente.
2. **Zeitabgleich und Queue:** Wie in Fall A. Zusätzlich prüfen, ob die Dokumente in einer Pause, hinter einer Rate-Limit-Grenze oder außerhalb eines aktiven Eingangsbereichs lagen.
3. **Verlauf und Filter:** Dokumentenverlauf und Paperless-AI-Filter prüfen. Fehlt ein Fehlerlisteneintrag, ist zunächst unklar, ob kein Fehler auftrat, ein Fehler nicht protokolliert wurde oder die Dokumente nie in die Verarbeitung gelangten.
4. **Serverlogs suchen:** Nach den Dokument-IDs in allen beteiligten Logs suchen. Ein Aktenplan-Logeintrag bedeutet: Die Analyse wurde angenommen und mit 200, 422 oder 503 beendet. Fehlt er, lag der Aufruf außerhalb der Anwendung.
5. **Gespeicherten Zustand vergleichen:** Vorhandene Titel, Daten und Tags mit dem Zustand vor dem Pilot vergleichen. Unverändert heißt nicht zwingend „nicht verarbeitet"; ein Profil kann Werte unverändert gelassen haben.
6. **Keine pauschalen Maßnahmen:** Keine Massenanalyse, kein Zurücksetzen der 17 Dokumente und keine Änderung an Fremdsystemen. Erst mit Logbeleg entscheiden, ob ein erneuter, gezielter Test mit synthetischem Dokument sinnvoll ist.

## Datenschutz bei der Diagnose

- Nur Dokument-IDs, Zeitstempel, HTTP-Status, feste Fehlercodes und Snapshot-Commit auswerten. Keine OCR-Texte, keine Namen, keine Beträge, keine Anschriften und keine Zugangsdaten in Tickets, Logs oder Fixtures kopieren.
- Der Aktenplan protokolliert keine Dokumentinhalte und keine Feldwerte; `param` und `reason` stammen aus festen Mengen.
- Der erweiterte Diagnoseexport im Playground muss ausdrücklich bestätigt werden und maskiert Identifikatoren weiterhin; Datumswerte erscheinen auch dort nicht im Klartext.

## Reproduzierbarer Nachtest nach dieser Änderung

1. `./aktenplan check` ausführen (Format, Lint, Typprüfung, Unit-Tests, Build). Die synthetischen Fälle aus `test/classifier/issue24.test.ts` laufen ohne echten Modellzugang.
2. Im authentifizierten Playground denselben synthetischen Text mehrfach analysieren: `Gehaltsmitteilung 123 456 000 für Juni 2025` mit `Gilt-ab 27.04.2025`, ohne Modellperiode. Erwartung: Datum `2025-06-01`, Titel mit `P64.4_20250601`, Regelstatus „Angewendet", Snapshot-Commit sichtbar, konkrete Begründung der Regel. Ohne gesicherten Monat bleibt das Ergebnis datumsfrei mit Prüfbedarf.
3. Den Diagnoseexport prüfen: `ruleId`, `ruleApplied`, `ruleReason`, `billingMonth`, `dateOrigin` und `snapshotCommit` vorhanden; keine Datumswerte oder Namen im Klartext.
4. Paperless-AI-Vertrag prüfen: höchstens zwei Modellaufrufe je Lauf, unveränderte Statuscodes (200, 400, 422, 429, 503), kein `ACL-Freigabe`, keine Änderung an bestehenden Tags oder Workflows.
5. In der isolierten Testinstanz nur neue, eigentümerlose synthetische Dokumente verwenden. Nach dem Speichern Titel, Datum, Textfeld `Aktenzeichen` und Tags erneut auslesen; Bestandsdokumente und Produktivarchiv bleiben unberührt.
6. Die Beobachtungen aus Fall A und Fall B getrennt dokumentieren. Ohne Logbeleg bleibt die Rubrik „Ursache" leer; diese Anleitung behauptet keine Ursache und fordert keine pauschale Wiederholung.

## Ergänzender Nachtest nach Issue #25

1. `./aktenplan check` ausführen. Die 51 synthetischen Fälle aus `test/classifier/issue25.test.ts` laufen ohne echten Modellzugang; insgesamt sind 434 Tests grün.
2. Im authentifizierten Playground vier Varianten desselben synthetischen Vorgangs analysieren: kurzer Buchungsbeleg mit schwer lesbarem Verwendungszweck sowie Belege mit Lebensmittel-, Möbelhaus- und Baumarktbon, jeweils mit Auszahlung an eine konfigurierte Archivperson und privatem Kontext. Erwartung: HTTP 200, `P64.7`, kanonischer Typ `Abrechnung`, korrespondierende auszahlende Stelle, kein `dienstlich` und kein `Dienstlich – prüfen` allein wegen des Formulars.
3. Negativfälle im selben Playground: identischer Bon ohne Buchungsbeleg, Zahlung an eine fremde Person und rein institutioneller Beleg. Erwartung: keine private Erstattung, unveränderte Review-Schwelle, kein ACL-Freigabe-Tag.
4. Datumsfälle mit den Synthetiktexten „Gehaltsmitteilung 123 456 000 für Januar 2025", „… für September 2025" und „Gehaltsmitteilung für März 2026" prüfen – jeweils mit einem neutralen Bestandsdatum im OCR. Erwartung: `2025-01-01`, `2025-09-01`, `2026-03-01`, Titelpräfix `P64.4_…`, Regelstatus „Angewendet". Ein ausdrücklich belegtes Ausstellungsdatum behält Vorrang; zwei belegte Monate bleiben datumsfrei.
5. Diagnoseexport prüfen: `refund.detected`, `refund.settled`, `refund.hintCodes` und eine datensparsame Begründung vorhanden; ohne Faktenfreigabe ist die Begründung `[redigiert]`. Datumswerte und Namen erscheinen auch hier nicht im Klartext.
6. Paperless-AI-Vertrag erneut prüfen: höchstens zwei Modellaufrufe, unveränderte Statuscodes (200, 400, 422, 429, 503), keine Änderung an Rechten, Besitzern, Freigaben oder Workflows und keine Verarbeitung produktiver Bestandsdokumente. Alte gespeicherte Titel eines fehlgeschlagenen Versuchs sind kein Nachweis für eine neue Auswahl.

Die automatisierten Tests ersetzen keine Live-Prüfung. Ohne echten Modellzugang und echte PATCH-Logs bleiben die Schritte 4 bis 6 des ursprünglichen Nachtests sowie die Punkte 2 bis 6 dieses Abschnitts manuelle Betriebsprüfungen.

## Ergänzender Nachtest nach Issue #31

1. `./aktenplan check` ausführen. Die synthetischen Regressionen und der Integrationstest in `test/classifier/issue31.test.ts` decken fehlenden Korrespondenten bei optionalem Feld, nullable Pflichtfeld, zulässigen leeren String, Pflicht-Enum ohne Leerwert sowie bekannte Korrespondenten ab.
2. In einer isolierten Testinstanz mit Paperless-AI 4.11.0 ein neues, eigentümerloses synthetisches AGB-Dokument ohne eindeutig erkennbaren Aussteller analysieren. Profil: Titel, Korrespondent (nicht eingeschränkt), Dokumentdatum, Sprache und Textfeld `Aktenzeichen` aktiviert. Erwartung: HTTP 200 im Aktenplan-Log; Titel und `Aktenzeichen` werden gebildet, `correspondent` ist als schema-konformer leerer String `""` enthalten (bei ausdrücklich nullable Profil `null`). Ein bereits gesetzter Korrespondent des Dokuments bleibt unverändert; es wird kein Korrespondent und keine sonstige Metadatenanlage durch den leeren Wert ausgelöst.
3. Negativprofil mit verpflichtendem Korrespondenten-Enum ohne `''` und ohne `null` analysieren. Erwartung: HTTP 422 mit `classification_profile_mismatch`, `param: correspondent`, `reason: empty_value_not_allowed`; Meldung und Aktenplan-Log enthalten weder OCR-Inhalt noch Titel, Korrespondentenwert oder Enum-Liste. Das Profil wird nicht gelockert; die Korrektur erfolgt im Paperless-AI-Profil (Leerwert zulassen oder Einschränkung aufheben).
4. Einen bekannten Korrespondenten mit demselben offenen Profil analysieren. Erwartung: Der ermittelte Wert wird unverändert übertragen; vorhandene Korrespondenten werden weder gelöscht noch überschrieben noch durch Platzhalter ersetzt. Keine produktiven Bestandsdokumente, Berechtigungen oder Workflows ändern.

## Ergänzender Nachtest nach Issue #33

1. `./aktenplan check` ausführen. Die synthetischen Regressionen in `test/classifier/issue33.test.ts` decken die fünf beobachteten 422-Kategorien, sämtliche genannten Dokumentfamilien, generische Dateinamen, kurze lesbare Texte, echte OCR-Ausfälle, mehrdeutige Kandidaten, ungültige Modellauswahl, fehlende Auffangposition, vorhandene manuelle Werte und unklare ACL ab. Die übrigen Tests bleiben grün.
2. Im Playground mit dem synthetischen Fall `Lebensmittelbeleg` und mehrdeutigem Hauptanliegen laufen lassen. Erwartung: Ergebnis `Klassifiziert` mit `Entscheidungsmodus best-effort`, Rückfallkennzeichnung samt Grund/Alternativen, `Zuordnung prüfen`, gültigem Aktenzeichen aus dem Snapshot und ohne `ACL-Freigabe`. Mit `CLASSIFIER_MODE=strict` und Neustart erscheint derselbe Fall wieder als manuelle Prüfung (HTTP 422 am Endpunkt).
3. Einen kurzen nummerreichen Text (`Rechnung Nr. 4711 vom 01.02.2025`) sowie `xxxx #### ???? ###` prüfen. Erwartung: Ersterer ist lesbar; letzterer enthält `ocrQuality=unreadable`, `reasonCode=ocr_unreadable`/`ocrRequired=true`. Mit gültiger `CLASSIFIER_FALLBACK_CODE`-Position entsteht ausschließlich diese sichere Zuordnung mit leerem Datum, leerem Korrespondent, `ACL-Prüfen` und `Zuordnung prüfen`; ohne gültige Auffangposition bleibt der Prüfstatus mit `fallbackMissing=true` sichtbar. Es werden keine Namen, Daten oder Sachverhalte erfunden.
4. Einen Fall mit gleichwertigen Unterpositionen ohne Modellauswahl prüfen. Erwartung: deterministische Zuordnung zur nächsten gültigen Oberposition, `fallback.kind=parent`, Alternativen der Unterpositionen; keine willkürliche alphabetische Wahl. Eine fremde Kandidaten-ID darf nicht blind übernommen werden.
5. Eine isolierte Paperless-AI-4.11.0-Testinstanz mit `CLASSIFIER_MODE=best-effort` und offenem Profil (Titel, Dokumentdatum, Sprache, Korrespondent, Tags, Textfeld `Aktenzeichen`) nutzen. Bei einem fachlich unsicheren synthetischen Dokument muss HTTP 200 mit gültigem Aktenzeichen, Titel und `Zuordnung prüfen` erscheinen; bestehende Korrespondenten, manuelle Metadaten und Rechte bleiben unverändert. Ein Providerausfall bleibt HTTP 503, ein Kontingent HTTP 429 und ein Pflicht-Enum ohne Leerwert bleibt der präzise Profilfehler.
6. Einen dauerhaft fehlgeschlagenen synthetischen Auftrag in `/autoarchivierung` prüfen und nach Freigabe gezielt über **Fehlgeschlagene gezielt erneut vormerken** behandeln. Erwartung: Nur fehlgeschlagene Eingangsaufträge erhalten einen neuen `reklassifizierung`-Auftrag; erfolgreiche Dokumente und vorhandene manuelle Werte bleiben unberührt. Keine produktiven Queue-Resets oder Bestandsläufe ohne Freigabe.
7. Für einen lokalen Vorher/Nachher-Vergleich einer freigegebenen Fehlerqueue ausschließlich anonymisierte Metriken erfassen: Erfolgsquote, fachlich richtige/vertretbare Zuordnung, Auffangquote getrennt von richtiger Klassifikation, verbleibende echte Fehler, OCR-/Paperless-404-Fehler, Laufzeit und Tokenverbrauch. Produktive Dokumentinhalte, IDs, Titel und Queue-Exporte dürfen nicht ins Repository oder in Logs übernommen werden; der Vergleich bleibt ein freizugebender Betriebsnachtest.
