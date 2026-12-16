# ADR 0003: Fachliche Überarbeitung der KI-Klassifikationspipeline

- Status: angenommen
- Datum: 2026-12-16

## Kontext

Die produktiv getestete Pipeline zeigte systematische Fehler: Die Faktenextraktion lieferte überwiegend konkrete Krankheits-, Medikamenten- und Vertragsdetails statt abstrakter Fachkategorien; die lexikalische Evidenz schloss semantisch passende Kandidaten aus und verwarf richtige KI-Entscheidungen bei Gleichständen; Personenfelder enthielten Sachbegriffe oder Dritte; Identifikationsnummern und Anschriften wurden weitergegeben; die Vergleichstabelle des Playgrounds zeigte verworfene Vorschläge als Erfolg.

## Entscheidung

1. Zwei KI-Aufrufe pro erfolgreicher Klassifikation bleiben erhalten: Extraktion mit fachlicher Orientierung und anschließend fachliche Auswahl aus einer deterministisch erzeugten, begrenzten Kandidatenliste.
2. Die kompakte Aktenplanübersicht wird dynamisch aus dem fixierten Snapshot erzeugt und enthält nur Hauptgruppen und Sachgruppen mit Aktenzeichen, Bezeichnung und Hierarchie. Keine fest codierten P- oder I-Kategorien.
3. Kandidaten entstehen in drei unabhängigen Zweigen (hierarchisch aus validierten Sachgruppen, lexikalisch aus Hauptanliegen/Dokumentart/Begriffen, gezielt nach Einzelakten bei Objektbezug). Die Gewichtung ist mehrdimensional, wortgrenzenbasiert und verhindert Teilzeichenketten-Treffer wie `Krankenversicherung` → `Kraftfahrzeugversicherung`.
4. Optionale Extraktionsangaben werden deterministisch normalisiert (Priorisierung abstrakter Begriffe, Kürzungen, Verwerfen ungültiger Termine); kritische Fehler bleiben Ablehnungsgründe. Die Normalisierung ist datenschutzgerecht protokolliert.
5. Die abschließende Validierung ersetzt die zwingenden Evidence-Regeln durch eine Plausibilitätsprüfung. Lexikalischer Gleichstand und niedrigere Scores sind keine Ablehnungsgründe. Erfundene Codes, nicht angebotene Auswahlen, unbelegte Einzelakten, echte Mehrdeutigkeit und ungültige Metadaten bleiben Ausschlussgründe.
6. Personen werden ausschließlich anhand der geschützten Mitglieder-/Alias-Konfiguration deterministisch aufgelöst; die Extraktionsstufe erhält eine datensparsame Namensliste. Die Archivperspektive ist Bestandteil des Prompts.
7. Die Temperatur beider Stufen ist explizit konfiguriert (Standard 0) und wird im tatsächlichen Provider-Request gesetzt. Die Paperless-AI-Anfrage-Temperatur wird nicht übernommen.
8. Der Diagnoseexport redigiert im Standard alle Freitexte, Suchbegriffe und KI-Begründungen; der Playground trennt KI-Auswahl und akzeptiertes Aktenzeichen.

## Alternativen

Ein vollständiger Ersatz der lexikalischen Suche durch reine KI-Auswahl wurde verworfen, weil damit Snapshot-Gültigkeit, Kandidatenbegrenzung und Nachvollziehbarkeit verloren gehen. Ein Beibehalten der harten Evidence-Regeln wurde verworfen, weil es die nachgewiesenen fachlich richtigen Entscheidungen zuverlässig ablehnt.

## Folgen

Die fachliche Entscheidung liegt bei der KI, die formale Gültigkeit beim Programmcode. Die Gewichtung bleibt heuristisch und muss anhand freigegebener Stichproben beobachtet werden. Der Playground zeigt zusätzliche Diagnosewerte; die Standardexporte sind datenschutzfreundlicher. Es gibt weiterhin genau zwei reguläre KI-Aufrufe; die kompakte Übersicht und die Kandidateninformationen sind grob begrenzt. Live-Modellgüte, Kontingente und der Paperless-AI-4.11.0-Workflow bleiben Betriebsprüfungen.

## Verifikation

Synthetische Regressionen mit simulierten Modellantworten decken Befundbericht, Mietvertrag, Gehaltsabrechnung mit Gleichstand, Normalisierungsfälle, Personenauflösung, Einzelakten, Mehrdeutigkeit, erfundene Codes, Identifikationsnummern, ausgehende Temperatur und die Paperless-AI-Vertragskompatibilität ab. `./aktenplan check` umfasst Formatprüfung, Lint, Typprüfung, Tests und Build.
