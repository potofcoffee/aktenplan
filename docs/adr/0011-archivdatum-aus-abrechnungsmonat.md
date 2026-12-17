# ADR 0011: Konfiguriertes Archivdatum aus dem Abrechnungsmonat

- Status: angenommen
- Datum: 2026-12-17
- Bezug: GitHub-Issue #20, Folge zu Issue #18 und ADR 0010

## Kontext

Monatliche ELKW-Gehaltsmitteilungen nennen häufig nur den Abrechnungsmonat und kein Ausstellungsdatum. ADR 0010 verhindert zu Recht, dass aus Monat und Jahr ein erfundener Kalendertag wird, und lehnt technische ELStAM-Lieferdaten ab. Für diese klar eingegrenzte Dokumentgruppe soll der erste Kalendertag des Abrechnungsmonats als einheitliches Archivdatum gelten. Eine globale Lockerung würde andere Monatsangaben und die Datumsunsicherheit aus V3.2.2 betreffen.

## Entscheidung

1. Das Datenrepository kann eine optionale Datei `metadaten/datumsregeln.yaml` mit `schema_version: 1` und einer Liste typisierter Regeln liefern. Jede Regel hat eine eindeutige `id`, einen kanonischen `dokumenttyp`, ein `aktenzeichen`, mindestens einen `korrespondenten` und die einzige bekannte Strategie `bei_fehlendem_ausstellungsdatum: erster_tag_abrechnungsmonat`. Fehlt die Datei, gibt es keine Sonderregeln. Ist sie vorhanden, aber ungültig, bleibt der letzte gültige Snapshot aktiv; es gibt keine stillschweigende Korrektur.
2. Die Regel wird erst nach Auflösung von Aktenzeichen, kanonischem Dokumenttyp und Aussteller und vor Tag-Ableitung und Titelbildung angewendet. Alle Kriterien müssen zutreffen. Der Aussteller wird über normierte vollständige Namen oder konfigurierte Aliase abgeglichen; eine bloße Erwähnung im Text genügt nicht. Mehrere passierende Regeln führen nicht zur Ableitung.
3. Abgeleitet wird nur bei fehlendem Ausstellungsdatum und genau einem eindeutig belegten Abrechnungsmonat mit Jahr. Der Monat muss im OCR-Text in Abrechnungskontext vorkommen; ELStAM-, Gültigkeits-, Geburts- und technische Lieferdaten sowie ein nur vom Modell behaupteter Zeitraum zählen nicht. Ein belegtes Ausstellungsdatum, ein Datumskonflikt oder eine mehrdeutige Periode behält das Verhalten aus ADR 0010.
4. Derselbe Wert wird für `document_date` und den Titelpräfix `<Aktenzeichen>_YYYYMMDD` verwendet. Das explizite Ausstellungsdatum in der Diagnose bleibt leer. Der Playground weist Regel-ID, Abrechnungsmonat und die Herkunft „Archivdatum aus Abrechnungsmonat“ aus. Eine erfolgreiche Ableitung allein führt nicht zu `Zuordnung prüfen`; alle anderen Prüfgründe und ACL-Regeln bleiben unverändert.
5. Es gibt keine zusätzlichen Modellaufrufe, keine globale Änderung für Monatsangaben und keine Ableitung aus fremden Dokumenten oder echten Personendaten. Alle Fixtures sind synthetisch.

## Alternativen

Eine globale Ableitung aus Monat/Jahr wurde verworfen, weil sie ADR 0010 aufheben und fremde Datumswerte erfinden würde. Eine Festlegung auf einen festen Ausstellername im Code wurde verworfen, weil die Regel fachlich im privaten Datenrepository gepflegt werden muss. Eine Extra-KI-Stufe wurde verworfen, weil die Ableitung deterministisch aus belegten Fakten erfolgt.

## Folgen

Der Snapshot führt `metadata.dateRules`; bestehende Snapshots ohne die optionale Datei sind unverändert gültig. Die Diagnose enthält `ruleId`, `billingMonth` und `dateOrigin`; Datumswerte werden im Export weiterhin maskiert. Nur synthetische ELKW-Regeln und -Dokumente dürfen in Tests verwendet werden.

## Verifikation

Synthetische Abnahmetests decken Oktober 2024 mit ELStAM-Lieferdatum 2023, Juni/Juli 2026 ohne Ausstellungsdatum, ein ausdrückliches Ausstellungsdatum, abweichenden Typ/Aussteller/Aktenzeichen, zwei unklare Monate, fehlendes Jahr, fehlende Regeldatei sowie die gemeinsame Paperless-AI- und Playground-Ausgabe ab. `./aktenplan check` bleibt die verbindliche Qualitätsprüfung.
