# ADR 0016 – Private Auslagennachweise und verbleibende Pilotfehler (Issue #25)

Status: angenommen (2026-12-18)

## Kontext

Fortführung von [ADR 0015](0015-issue24-klassifikationszuverlaessigkeit.md) und Ausgangspunkt V3.2.5. Im Datenrepository `potofcoffee/privater-aktenplan` existiert seit d93aa95 P64.7 „Berufliche Auslagen und Erstattungen". Der Nachtest zeigte vier kirchliche Ausgabenbelege, die mit HTTP 422 abgelehnt wurden, einen als private Zahlungsangelegenheit abgelegten Fall sowie drei Gehaltsabrechnungen (Januar/September 2025, März 2026), bei denen ein altes Bestandsdatum stehen blieb. Ein praktisch unleserlicher Scan wurde nacheinander als Gehaltsabrechnung und als medizinischer Bericht mit generischem Korrespondenten ausgegeben. Geprüft wurden Aktenordnung, Stichwortregister, `classification_hint`, Dokumenttypen und Datumsregeln des echten Snapshots. Es wurden keine produktiven Dokumente, Rechte oder Workflows verändert.

## Entscheidungen

1. **Erstattung aus Belegfunktion, Rolle und Ablagekonvention.** Ein Buchungsbeleg Ausgabe mit persönlicher Auszahlung an eine eindeutig identifizierte Archivperson gilt als privater Erstattungsnachweis – auch bei kirchlichem Briefkopf, formularartigem Aufbau, handschriftlichem Verwendungszweck und angehängtem Kassenbon. Erkannt wird die Kombination aus Formularbegriff, Ausgaben-/Erstattungsfunktion, belegter Auszahlungsrolle im OCR, `privateContext=true` und einem passenden `classification_hint` im aktiven Snapshot. Aktenzeichen, Personennamen, Organisationen und Dokument-IDs stehen nicht im Anwendungscode. Ein isolierter Name oder eine Kontoverbindung genügt nicht. Fehlt ein Merkmal, bleibt die bisherige Zuordnung und Review-Schwelle unverändert.
2. **Suche, Auswahl und Plausibilität nachvollziehbar.** Bei erkannter Erstattung erhalten Positionen mit passendem Snapshot-Hinweis eigene fachliche Evidenz und einen reservierten Platz im Kandidatenangebot. Der Diagnoseexport weist `refund` mit Erkennungsstatus, Hinweis-Aktenzeichen und datensparsammer Begründung aus; fehlt die Position im Angebot, wird der Grund als Ablehnungsgrund festgehalten (`recordRejection`). Damit sind Fehler in Extraktion, Kandidatenlimit und nachgelagerter Plausibilität unterscheidbar. Alte gespeicherte Titel sind kein Nachweis für eine neue Auswahl.
3. **Typsynonyme aus dem Snapshot.** Für abgewickelte Erstattungen wird der kanonische Typ `Abrechnung` aus dem geladenen Metadatenverzeichnis verwendet, für einen tatsächlichen Antrag `Antrag`. Ein angehängter Kaufbeleg liefert höchstens einen Kaufgegenstand als Betreffzusatz; die auszahlende Stelle bleibt Korrespondent, der Händler nur beim eigenständigen Kauf. Belegdatum und Kaufdatum werden getrennt; ohne Beleg wird kein Zahlungsstatus behauptet.
4. **Kein pauschaler Diensthinweis.** Die belegte private Erstattung erhält weder `dienstlich` noch `Dienstlich – prüfen` allein wegen des kirchlichen Formulars. Institutionelle Originale, Drittzahlungen und reine Privatkäufe behalten ihre bisherige Zuordnung. Personen-Tags und ACL entstehen weiterhin nur aus validierter Betroffenheit und geschützter Konfiguration.
5. **Datumsfälle aus dem OCR-Text entschieden.** Ein neutral im OCR stehendes Altdatum ist kein belegtes Ausstellungsdatum und verdrängt die konfigurierte Archivregel nicht. Eine abweichende Modellperiode ohne OCR-Beleg ist fachfremdes Bestandswert und wird zugunsten des eindeutig belegten Hauptmonats ignoriert. Zwei im OCR belegte Monate, echte Konflikte und ein ausdrücklich belegtes Ausstellungsdatum bleiben Sperrgründe; die Leerwertstrategie aus #18 bleibt erhalten. Datum und Titelpräfix werden gemeinsam gesetzt, der konkrete Regelgrund bleibt im Playground sichtbar.
6. **OCR-Beleg statt Modellbehauptung.** Bei praktisch unleserlichem Text muss die Dokumentfunktion als zusammenhängende Formulierung belegt sein; verstreute Modellwörter oder ein medizinischer Bericht ohne Textbeleg führen zu Review/422 und erzeugen keine erfundenen Metadaten und keine Lernvorschläge. Lesbare kurze Belege bleiben zulässig. Generische Rollen wie „Arztpraxis oder medizinische Einrichtung" und „Mietfahrzeugvermieter" werden als unbelegte Korrespondenten verworfen; bei optionalem Feld bleibt der Korrespondent leer, bei verpflichtendem Feld gibt es den präzisen Profilfehler aus #23. Schadensorte bleiben ausgeschlossen.
7. **Betreffbereinigung.** Vollständige Namen werden in normaler und umgekehrter Reihenfolge aus dem Betreff entfernt; verwaiste Präpositionen werden beseitigt. Namen aus der geschützten Konfiguration dürfen die validierte Personenauflösung nicht umgehen. Fahrschulnachweise werden über das Datenrepository als `Bescheinigung` aufgelöst; Spende, Fahrzeug-Einzelakte, Lohnsteuerbescheinigung, OP-Bericht und Mietwagenvertrag bleiben erfolgreich.

## Abweichungen von bisherigem Verhalten

- Ein neutraler Bestandswert im OCR blockiert die Datumsregel nicht mehr; nur ein ausdrücklich als Ausstellungsdatum bezeichneter Wert hat Vorrang.
- Eine abweichende Modellperiode ohne OCR-Beleg verhindert die Ableitung nicht mehr; bei zwei OCR-belegten Monaten wird weiterhin nicht abgeleitet.
- Der bloße Hinweis „unleserlich" entwertet sonst lesbaren kurzen Text nicht mehr; die Funktion muss bei praktisch unleserlichem Scan zusammenhängend belegt sein.
- Generische Rollenbezeichnungen gelten als Platzhalter und werden nicht als Korrespondent gespeichert.

## Verbleibende Grenzen

- Die Erkennung setzt eine im OCR belegte Auszahlungsrolle und eine im Snapshot vorhandene Fachkonvention voraus. Fehlt einer der Belege, bleibt die bisherige Zuordnung aktiv; ein solcher Fall wird nicht automatisch als Erstattung erraten.
- Der Betreffzusatz nennt nur einen ausdrücklich als Kaufgegenstand dokumentierten Gegenstand. Ein Händlername allein wird nicht als Kaufgegenstand erfunden.
- Ein uneindeutiger oder unbekannter Dokumenttyp behält seinen Prüfbedarf; die Erstattungskonvention senkt die Review-Schwelle nicht.
- Die Modellauswahl bleibt als zweite KI-Stufe bestehen. Der Diagnoseexport unterscheidet fehlende Suche von Verlust im Kandidatenlimit, ersetzt aber keine fachliche Prüfung widersprüchlicher Angaben.
- Zwei im OCR belegte Abrechnungsmonate über die gesamte Textlänge hinweg sperren die Ableitung; die Monatserkennung selbst bleibt auf die Überschrift angewiesen und erkennt keine Monatsangabe ohne Abrechnungskontext.

## Folgen

Synthetische Fixtures unter `test/fixtures/classifier-issue25` und Tests unter `test/classifier/issue25.test.ts`. Es sind keine neuen YAML-Felder nötig: die Konvention wird über den bestehenden `classification_hint` und `register/stichwoerter.yaml` abgebildet; Beispiele stehen in [YAML-Datenvertrag](../yaml-schema.md) und [Paperless-AI-Klassifikation](../paperless-ai-klassifikation.md). Maximal zwei Modellaufrufe, ACL-Schutzregeln und der Paperless-AI-Vertrag bleiben unverändert. Der Nachtest ist in [Diagnose und Nachtest](../betrieb/diagnose-paperless-ai.md) ergänzt.
