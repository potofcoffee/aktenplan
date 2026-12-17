# ADR 0010: Dokumentdatum getrennt validieren und bei Unsicherheit die Klassifikation erhalten

- Status: angenommen
- Datum: 2026-12-17
- Bezug: GitHub-Issue #18, Nachtest zu #15 und ADR 0006/0009; ergänzt durch [ADR 0011](0011-archivdatum-aus-abrechnungsmonat.md) (Issue #20)

## Kontext

Im Nachtest zu V3.2.1 wurden von 30 Testdokumenten 17 gespeichert. Elf der dreizehn Ablehnungen betrafen das Datum (acht Konflikte, zwei fehlende Daten, ein ungültiges Datum); 26 von 30 HTTP-422-Antworten hatten eine Datumsursache. Gleichzeitig übernahm eine Gehaltsabrechnung ein fachfremdes technisches ELStAM-Lieferdatum. Eine fachlich eindeutige Zuordnung blieb dadurch ungenutzt, obwohl Aktenzeichen, Typ, Korrespondent und Personen-/ACL-Regeln belastbar waren.

## Entscheidung

1. Datumsangaben werden in Extraktion, Normalisierung und Validierung nach Rolle und OCR-Beleg bewertet. Unterschiedliche Rollen allein begründen keinen Konflikt; ein im OCR-Text mit Ausstellungsrolle belegtes Datum hat Vorrang vor neutralen und anderen Rollen. Ein tatsächlich genannter Kalendertag des Abrechnungszeitraums bleibt als zulässige Ableitung erhalten und wird in Diagnose und Warnungen kenntlich gemacht.
2. Datumswerte werden kalendarisch geprüft. Ungültige Einzelwerte werden verworfen und weitere Belege geprüft; aus Monat und Jahr wird kein Tag erfunden. Die einzige Ausnahme ist eine ausdrücklich konfigurierte, fachlich eng begrenzte Datumsregel nach ADR 0011. Geburts-, Druck-, Import-, Stammdaten-, Gültigkeits-, Frist-, Leistungs-, Vertrags- und technische Lieferdaten werden nie als Ausstellungsdatum übernommen. Zwei gleichrangige, ungeklärte Ausstellungsdaten bleiben ungelöst.
3. Ein fehlendes, ungültiges oder ungelöst widersprüchliches Datum beendet den Lauf nicht mehr. Kandidatensuche, zweite Modellstufe und alle übrigen Prüfungen laufen weiter. Bei sonst erfolgreicher Klassifikation antwortet der Dienst mit HTTP 200, intern unbekanntem Datum und im Paperless-AI-Profil ausdrücklich `document_date: ""`. Bei angeforderten Tags wird `Zuordnung prüfen` vergeben. Aktenzeichen, kanonischer Typ, Korrespondent, Personen-Tags und ACL-Regeln bleiben erhalten; `ACL-Freigabe` wird weiterhin nie erteilt. Ein vorhandenes Paperless-Datum (`created`) bleibt unverändert, weil der Adapter kein Datum erfindet und kein `created`-Feld sendet.
4. Bei gesichertem Datum gilt weiterhin `<Aktenzeichen>_YYYYMMDD <optionale Personen> <Betreff>`. Ohne gesichertes Datum gilt `<Aktenzeichen> <optionale Personen> <Betreff>` ohne Unterstrich, Platzhalter oder erfundenes Datum. Beide Varianten werden auf Präfix, Längenlimit von 128 Zeichen und Übereinstimmung mit dem Aktenzeichenfeld geprüft.
5. Das Paperless-AI-4.11.0-Profil erlaubt einen leeren `document_date`-Wert. Die Serialisierung schreibt ihn ausdrücklich als `""`, beachtet ein vorhandenes Enum und meldet ein Profil ohne zulässigen Leerwert. Die damals gewählte Meldung `classification_profile_date_unavailable` (HTTP 503) wurde durch [ADR 0014](0014-dokumentbezogene-profilfehler.md) ersetzt: seit V3.2.4 folgt `classification_profile_mismatch` (HTTP 422) mit `param: document_date`. Es gibt keine globale Lockerung der Schemavalidierung.
6. Ein unklares Hauptanliegen oder eine fachlich uneindeutige Zuordnung bleibt auch ohne Datum ein Review-Fall mit HTTP 422; technische Fehler bleiben HTTP 503. Der Playground weist Datumsrolle, Auswahlgrund, verworfene Kandidaten und Prüfbedarf datensparsam aus; Datumswerte werden im Standardexport maskiert. Datumsunsicherheit gilt im Lernzentrum nicht als bestätigtes Datum, weil das Ergebnis intern `issueDate: null` führt.

## Alternativen

Ein hartes Ablehnen bei Datumsproblemen wurde verworfen, weil es belastbare Sachzuordnungen unnötig verwirft. Ein erfundenes Datum aus Monat/Jahr oder ein technisches Lieferdatum wurde verworfen, weil es vorhandene Paperless-Daten überschreiben würde. Eine globale Abschaltung der Schema- oder Enum-Prüfung wurde verworfen; inkompatible Profile werden stattdessen klar gemeldet. Ein dritter Modellaufruf wurde nicht eingeführt; es bleiben höchstens zwei Aufrufe.

## Folgen

Das Klassifikationsergebnis enthält `dateUncertain` und `dateReviewReason`; nachgelagerte Verbraucher (Paperless-AI-Adapter, Ablage-Orchestrierung, Lernzentrum, Diagnoseexport) können die Unsicherheit berücksichtigen, ohne die Klassifikation zu verwerfen. Integrationsprofile müssen den leeren `document_date`-Wert zulassen; das mit Paperless-AI 4.11.0 geprüfte Profil tut dies bereits. Die manuelle Freigabe bleibt bei `ACL-Freigabe` und bei fachlicher Mehrdeutigkeit erforderlich.

## Verifikation

Synthetische Regressionen decken Domainrechnung mit abweichendem Leistungsende, „Date of issue“/„Valid through“, Rundschreiben mit Einführungstermin und Frist, Bescheid mit späterem Versicherungsbeginn, Gehaltsabrechnung mit historischem ELStAM-Lieferdatum, Monat/Jahr, fehlendes Datum, ungültigen Kalendertag, zwei gleichrangige Ausstellungsdaten, fehlendes Datum mit unklarem Hauptanliegen, beide Titelvarianten, den leeren `document_date`-Wert samt Enum-Prüfung und die HTTP-Codes 200/422/503 ab. Alle Fixtures und Modellantworten sind synthetisch; echte Dokumente und Produktiv-Archive bleiben unberührt. `./aktenplan check` bleibt die verbindliche Qualitätsprüfung.
