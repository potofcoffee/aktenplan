# ADR 0006: Klassifikator V3.1 – Metadaten, Personen, ACL und Qualität

- Status: angenommen
- Datum: 2026-12-16
- Bezug: GitHub-Issue #6

## Kontext

Die V3-Pipeline klassifiziert fachlich zuverlässig, kann aber kanonische Dokumenttypen und Tags nicht aus dem Datenrepository beziehen, Personen nicht anhand geschützter Identitäten auflösen und keine ACL-Vorschläge ableiten. Außerdem wurden bei monatlichen Abrechnungen mit nur bekanntem Monat/Jahr Datumstage erfunden.

Die fachlichen Vorgaben liegen im Datenrepository `potofcoffee/privater-aktenplan` ab Commit `c41b94019070dbbca621458959aa99446204f1f5` in `metadaten/dokumenttypen.yaml`, `metadaten/tags.yaml` und `docs/metadaten.md`. Sie wurden vor der Implementierung tatsächlich gelesen.

## Entscheidung

1. Beide Metadatenverzeichnisse werden zusätzlich zu Aktenplan, Einzelakten und Stichwörtern geladen und mit Zod strikt validiert. Nur `schema_version: 1` wird akzeptiert; doppelte kanonische Namen werden abgelehnt, mehrdeutige Synonyme kontextabhängig behandelt und nicht automatisch einem Typ zugeordnet. Bei einem Fehler bleibt der letzte gültige Snapshot aktiv; Fehlermeldungen enthalten keine vertraulichen Inhalte. Die Dateien sind Teil des atomaren Snapshots und damit aller bestehenden Exporte.
2. Die erste Modellstufe liefert zusätzlich einen internen, differenzierten Typ (`preciseDocumentType`), einen ausdrücklichen gemeinsamen Bezug (`jointContext`), konkrete Steuer-/Handlungsbelege sowie weitere Datumsarten. Die Anwendung bildet daraus ausschließlich einen der 32 kanonischen Typen; unbekannte Fälle erhalten den konfigurierten Auffangtyp `Sonstiges` und das Tag `Zuordnung prüfen`. Synonyme wie `Arztbrief`, `Besoldungsmitteilung`, `Leasing`, `Merkblatt`, `Kassenbon` und `Rentenbescheid` werden kontextabhängig auf ihre kanonischen Typen abgebildet.
3. Tags werden deterministisch aus den sechs fachübergreifenden Tags des Verzeichnisses, den geschützten Personen-Tags und den erlaubten ACL-Tags abgeleitet. Sachklassifikation erfolgt weiterhin über das Aktenzeichen. System- und manuelle Tags werden nicht vergeben. `ACL-Freigabe` wird technisch ausgeschlossen – auch in der Paperless-AI-Ausgabe.
4. Personenidentitäten stammen ausschließlich aus der geschützten Anwendungskonfiguration (`CLASSIFIER_PERSONS`, `CLASSIFIER_FAMILY_TAG`). Nur tatsächlich betroffene Personen ergeben Personen-Tags; Aussteller, Empfänger, Ansprechpartner und bloß erwähnte Personen nicht. Namensvarianten, fehlende Akzente, Doppelnamen und OCR-Abweichungen werden tolerate; der bloße Nachname `Fischer` genügt nicht. `Person-Familie` ist kein Auffangwert.
5. Genau ein ACL-Vorschlag wird aus dem gemeinsamen Bezug und den aufgelösten Identitäten abgeleitet: ausdrückliches Ehepaar → `ACL-Ehepaar`, ausdrückliche Familie → `ACL-Familie`, eindeutige Einzelperson → deren ACL-Tag, sonst `ACL-Prüfen`. Die KI entscheidet nicht über Benutzerrechte; ACL-Freigabe und Workflow-Änderungen bleiben gesonderten Freigaben vorbehalten. Da Paperless-AI vorhandene Tags nicht übermittelt, kann der Klassifikator alte ACL-Tags nicht erkennen; eine spätere Freigabekomponente muss sie vor der Freigabe prüfen und bereinigen.
6. Als Dokumentdatum gilt nur ein belegtes Ausstellungsdatum oder ein tatsächlich genannter Kalendertag des Abrechnungszeitraums. Bei nur bekanntem Monat/Jahr wird kein Tag erfunden, sondern die fachliche Prüfung zurückgegeben. Geburts-, Druck-, Import-, Stammdaten- und Fristdaten werden getrennt ausgewiesen und nie als Ausstellungsdatum übernommen. Die spätere [ADR 0010](0010-dokumentdatum-getrennt-validieren.md) ersetzt die Ablehnung bei Datumsunsicherheit durch eine erfolgreiche Klassifikation mit leerem Datum und Prüfhinweis.
7. Der Titel wird weiterhin deterministisch aus validiertem Aktenzeichen, Datum, Identität und personenfreiem Betreff zusammengesetzt; kanonischer Typ, Tags und ACL erscheinen in der erweiterten Playground-Diagnose, nicht in der Paperless-AI-Antwort, solange das Schema sie nicht anfordert.

## Alternativen

Eine harte codierte Typ-/Tag-Liste wurde verworfen, weil die Metadatenverzeichnisse die führende Quelle sind. Eine KI-Entscheidung über ACL-Tags oder eine automatische ACL-Freigabe wurde aus Sicherheitsgründen verworfen. Ein erfundenes Datum aus Monat/Jahr wurde verworfen, um die Kompatibilität zum realen Paperless-AI-Schema ohne scheinbare Präzision zu wahren.

## Folgen

Der Snapshot enthält nun zusätzliche Metadaten; alle Ladepfade müssen die beiden Dateien bereitstellen. Die Klassifikationsantwort enthält kanonische Typen und geprüfte Tags. Die Paperless-AI-Anfrageform, `CLASSIFIER_TOKEN`, die Fehlersemantik (422/429/503) und die maximal zwei Modellaufrufe bleiben unverändert. Konkrete Identitäten und ACL-Zuordnungen gehören in die geschützte `.env`, nicht ins Datenrepository.

## Verifikation

Synthetische Regressionen prüfen beide Verzeichnisse, unbekannte Versionen, doppelte Namen, mehrdeutige Synonyme, alle fünf Einzelpersonen, Elternteil als Empfänger, Ehepaar, Familie, zwei Kinder, erwähnte Personen, Namensvarianten, ACL-Freigabe-Ausschluss, kanonische Typen, Datumswidersprüche, Tag-Vergabe, Paperless-AI-Kompatibilität und die erweiterte Diagnose. `./aktenplan check` bleibt die verbindliche Qualitätsprüfung.
