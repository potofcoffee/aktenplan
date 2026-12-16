# ADR 0007: Lernzentrum mit kontrollierter Git-Übernahme

- Status: angenommen
- Datum: 2026-12-16
- Bezug: GitHub-Issue #8

## Kontext

Vor der Klassifikation des Altbestands sollen sichere, fachlich belegte Verbesserungen aus künftigen Klassifikationen gesammelt werden. Das bestehende Paperless-AI-4.11-Vertragsformat enthält keine belastbare Herkunftsangabe, mit der ein externer Playgroundlauf von einer Produktivverarbeitung unterschieden werden kann. YAML im konfigurierten Datenrepository bleibt die alleinige Fachquelle. Der laufende Klassifikationsablauf darf höchstens zwei Modellaufrufe und denselben Paperless-Vertrag behalten.

## Entscheidung

Der Lernsammler läuft nach erfolgreicher Klassifikation nebenläufigkeits- und restartfest in SQLite. Er speichert keine OCR-Texte oder Modellantworten. Eine getrennte, authentifizierte Route `/v1/learning/chat/completions` verwendet ein eigenes starkes Bearer-Token; der bestehende Endpunkt und der interne Playground zählen nie als produktive Belege. Ein serverseitiger HMAC über normalisierten Dokumenttext dedupliziert Wiederholungen und Importe; eine syntaktisch geprüfte Dokument-ID wird ergänzend gespeichert, wenn Paperless sie liefert. Herkunft ohne separates Quell-Token zählt nicht zur Automatik.

Das Lernzentrum ist serverseitig durch Passkey-Sitzung, Admin- oder explizite Bearbeiterfreigabe sowie Same-Origin-Prüfung geschützt. Es zeigt Filter, unabhängige qualifizierte Belegzahl, Konflikte, Zielpfad, Freigabekriterien, Commitstatus und Vorschau. Vorschläge lassen sich bearbeiten, öffnen, ablehnen, dauerhaft ignorieren, Konflikte auflösen sowie einzeln oder gesammelt freigeben. Automatische Einzelstichwörter können durch einen prüfenden Gegencommit zurückgenommen werden; dieser erhält fremde Änderungen und sperrt die erneute automatische Aufnahme.

Git-Änderungen werden auf einem frischen Klon des konfigurierten Branches angewandt. Nur explizit erlaubte YAML-Pfade werden beschrieben; Automatik darf ausschließlich neue Stichwörter in `register/stichwoerter.yaml` ergänzen. Manuelle Strukturänderungen bleiben Fachredaktion vorbehalten. Der vollständige Snapshot wird vor jedem Push mit dem vorhandenen Loader validiert. Der Push ist nicht erzwungen; ein konkurrierender Commit hinterlässt die Vorschläge offen und wird erneut geprüft. Commits bündeln automatische Änderungen im konfigurierten Intervall. Der signierte Push-Webhook aktualisiert den Dienst; das Lernzentrum unterscheidet den Git-Commit vom aktivierten Snapshot.

Automatik ist separat konfiguriert und standardmäßig aus. Zulässig sind nur neue, spezifische und unbedenkliche Stichwörter bei mindestens drei verschiedenen produktiv markierten Dokumenten, tatsächlichem Dokumentbeleg, unabhängiger fachlicher Stütze für das Ziel-Aktenzeichen, bestehendem Ziel und ohne Gegenbeleg oder bisherigen Eintrag. Hints, Mehrfachverweise und Strukturvorschläge bleiben manuell.

## Betrachtete Ansätze

1. Einen frei konfigurierbaren Herkunftsheader am bestehenden Endpunkt verwenden. Das wäre einfach, ist aber für externe Paperless-AI-Clients nicht verlässlich und könnte Testläufe als produktiv markieren.
2. Herkunft aus Nachrichtentext oder Modellantwort ableiten. Das vermischt nicht vertrauenswürdige Dokumentdaten mit Betriebsrichtlinien und ist manipulierbar.
3. Einen getrennten authentifizierten Produktivendpunkt mit eigenem Token verwenden. Dieser Weg bleibt kompatibel zum bestehenden Vertrag und ist deterministisch; er wurde gewählt.

## Folgen und Grenzen

- Die Lernfunktion und Git-Automatik bleiben im Bestand aus; Einführung erfordert bewusste Konfiguration von HMAC-, Quell- und optionalen Schreibzugangsdaten.
- Dokumentlinks werden nicht angeboten, solange keine Paperless-Dokumentberechtigung durchsetzbar ist.
- Der HMAC-Schlüssel ist dauerhaft zu sichern. Rotation kann die Deduplizierung bereits erfasster Dokumente unterbrechen.
- Die Erkennung persönlicher und generischer Begriffe ist deterministisch und vorsichtig, ersetzt aber keine redaktionelle Prüfung.
- SQLite-/Git-Fehler dürfen die Paperless-Antwort nicht verhindern. Vollständige GitHub-Snapshotvalidierung und Fast-Forward-Push sind Voraussetzung jeder Übernahme.
- Dieses Release aktiviert keine produktive Lern- oder Schreibkonfiguration.

## Prüfkriterien

`./aktenplan check` prüft Format, Lint, Typen, Tests und Build. Synthetische Tests decken Deduplizierung, Quellenklassifikation, Konflikte, Ausschluss ungeeigneter Begriffe, YAML-Erhalt, geschützte Aktionen und Sammelfreigabe ab. Der Betriebscheck muss vor Pilotbeginn die getrennten Paperless-AI-Konfigurationen, den GitHub-Webhook und die aktive Snapshotanzeige verifizieren.
