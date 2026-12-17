# ADR 0007: Lernzentrum mit kontrollierter Git-Übernahme

- Status: angenommen
- Datum: 2026-12-17
- Bezug: GitHub-Issue #8

## Kontext

Vor der Klassifikation des Altbestands sollen sichere, fachlich belegte Verbesserungen aus künftigen Klassifikationen gesammelt werden. Paperless AI konfiguriert nur eine Basis-URL und ergänzt `/chat/completions` selbst. YAML im konfigurierten Datenrepository bleibt die alleinige Fachquelle. Der laufende Klassifikationsablauf darf höchstens zwei Modellaufrufe und denselben Paperless-Vertrag behalten.

## Entscheidung

Der Lernsammler läuft nach erfolgreicher Klassifikation nebenläufigkeits- und restartfest in SQLite. Er speichert keine OCR-Texte oder Modellantworten. Die normale, mit `CLASSIFIER_TOKEN` authentifizierte Route sammelt bei `CLASSIFIER_LEARNING_ENABLED=true`; ein zweiter API-Schlüssel und Sonderpfad sind nicht erforderlich. Der interne Playground und reine Verbindungsproben zählen nicht. Gültige externe Dokumentklassifikationen, auch aus einem Paperless-AI-Test oder Playground, werden bei aktivem Flag gesammelt. Ein serverseitiger HMAC über normalisierten Dokumenttext dedupliziert Wiederholungen und Importe; eine syntaktisch geprüfte Dokument-ID wird ergänzend gespeichert, wenn Paperless sie liefert.

Das Lernzentrum ist serverseitig durch Passkey-Sitzung, Admin- oder explizite Bearbeiterfreigabe sowie Same-Origin-Prüfung geschützt. Es zeigt Filter, unabhängige qualifizierte Belegzahl, Konflikte, Zielpfad, Freigabekriterien, Commitstatus und Vorschau. Vorschläge lassen sich bearbeiten, öffnen, ablehnen, dauerhaft ignorieren, Konflikte auflösen sowie einzeln oder gesammelt freigeben. Automatische Einzelstichwörter können durch einen prüfenden Gegencommit zurückgenommen werden; dieser erhält fremde Änderungen und sperrt die erneute automatische Aufnahme.

Git-Änderungen werden auf einem frischen Klon des konfigurierten Branches angewandt. Nur explizit erlaubte YAML-Pfade werden beschrieben; Automatik darf ausschließlich neue Stichwörter in `register/stichwoerter.yaml` ergänzen. Manuelle Strukturänderungen bleiben Fachredaktion vorbehalten. Der vollständige Snapshot wird vor jedem Push mit dem vorhandenen Loader validiert. Der Push ist nicht erzwungen; ein konkurrierender Commit hinterlässt die Vorschläge offen und wird erneut geprüft. Commits bündeln automatische Änderungen im konfigurierten Intervall. Der signierte Push-Webhook aktualisiert den Dienst; das Lernzentrum unterscheidet den Git-Commit vom aktivierten Snapshot.

Automatik ist separat konfiguriert und standardmäßig aus. Zulässig sind nur neue, spezifische und unbedenkliche Stichwörter bei mindestens drei verschiedenen produktiv markierten Dokumenten, tatsächlichem Dokumentbeleg, unabhängiger fachlicher Stütze für das Ziel-Aktenzeichen, bestehendem Ziel und ohne Gegenbeleg oder bisherigen Eintrag. Hints, Mehrfachverweise und Strukturvorschläge bleiben manuell.

## Betrachtete Ansätze

1. Einen frei konfigurierbaren Herkunftsheader am bestehenden Endpunkt verwenden. Paperless AI setzt keinen solchen Header zuverlässig.
2. Herkunft aus Nachrichtentext oder Modellantwort ableiten. Das vermischt nicht vertrauenswürdige Dokumentdaten mit Betriebsrichtlinien und ist manipulierbar.
3. Die bestehende authentifizierte Route bei gesetztem Lernflag sammeln lassen. Das passt zur Basis-URL-Konfiguration und wurde gewählt; externe Dokumenttests können dabei ebenfalls Vorschläge erzeugen.

## Stapelaktionen (Issue #16)

Alle Vorschläge sind für Stapelaktionen markierbar. Ablehnen, Ignorieren und Wieder öffnen wirken atomar auf die markierten oder – bei entsprechender Auswahl – auf alle offenen Vorschläge und ändern ausschließlich den lokalen Bearbeitungsstand. Die Sammelübernahme veröffentlicht weiterhin einen Git-Commit und bleibt bewusst auf markierte, offene, konfliktfreie Stichwörter mit vorhandenem Ziel und zulässigem Begriff beschränkt. Herkunfts-, CSRF- und Admin-/Bearbeiterprüfung gelten unverändert für alle Stapelaktionen.

## Folgen und Grenzen

- Die Lernfunktion und Git-Automatik bleiben standardmäßig aus; Einführung erfordert bewusste Konfiguration des HMAC- und optionalen Schreibzugangs. Der bestehende `CLASSIFIER_TOKEN` bleibt der einzige Dienstschlüssel.
- Dokumentlinks werden nicht angeboten, solange keine Paperless-Dokumentberechtigung durchsetzbar ist.
- Der HMAC-Schlüssel ist dauerhaft zu sichern. Rotation kann die Deduplizierung bereits erfasster Dokumente unterbrechen.
- Die Erkennung persönlicher und generischer Begriffe ist deterministisch und vorsichtig, ersetzt aber keine redaktionelle Prüfung.
- SQLite-/Git-Fehler dürfen die Paperless-Antwort nicht verhindern. Vollständige GitHub-Snapshotvalidierung und Fast-Forward-Push sind Voraussetzung jeder Übernahme.
- Dieses Release aktiviert keine produktive Lern- oder Schreibkonfiguration.

## Prüfkriterien

`./aktenplan check` prüft Format, Lint, Typen, Tests und Build. Synthetische Tests decken Deduplizierung, Sammlung am normalen Endpunkt mit dem bestehenden Dienstschlüssel, Konflikte, Ausschluss ungeeigneter Begriffe, YAML-Erhalt, geschützte Aktionen und Sammelfreigabe ab. Der Betriebscheck verifiziert den bestehenden Dienstschlüssel, das Lernflag, den GitHub-Webhook und die aktive Snapshotanzeige.
