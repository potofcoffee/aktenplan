# ADR 0023 – Vollautomatische Archivierung mit sicherem Abschluss (Issue #32)

- Status: angenommen
- Datum: 2026-12-18
- Bezug: GitHub-Issue #32, ergänzt [ADR 0006](0006-klassifikator-v31.md), [ADR 0008](0008-ablage-orchestrierung.md), [ADR 0010](0010-dokumentdatum-getrennt-validieren.md), [ADR 0022](0022-issue31-unbekannter-korrespondent.md)

## Kontext

Die vorhandene Klassifikation liefert Vorschläge, besitzt aber keinen Dokumentzugriff, keinen Readback, keine Rechtevergabe und keine Garantie darüber, wann Paperless-AI Steuertags entfernt. Die Ablage-Orchestrierung (Issue #9) verwaltet Aufträge mit Backoff und Idempotenz, hat aber keine Paperless-Quelle, kein Tag-Schreiben und keine ACL-API. `ACL-Freigabe` ist in Klassifikator und Schema bereits hart ausgeschlossen; die sieben bestehenden Paperless-ACL-Workflows liegen außerhalb dieses Repositories und können nicht durch Code geändert werden.

## Entscheidung

1. **Aktivierung als Opt-in.** Ein neuer Abschlussmechanismus entsteht nur bei `AUTOARCHIVE_ENABLED=true`. Standard ist zusätzlich `AUTOARCHIVE_TROCKENLAUF=true` und eine leere `AUTOARCHIVE_ACL_ZUORDNUNG`. Die Produktivkonfiguration und die sieben ACL-Workflows werden durch die Umsetzung nicht verändert.
2. **Eingebaute Verarbeitung bevorzugen.** Der Regelfall liest die von Paperless-AI bereits geschriebenen Metadaten per REST zurück. Ein eigener Klassifikationspfad mit höchstens zwei Modellaufrufen steht für Fälle mit eigenem OCR-Beleg bereit; er teilt den Klassifikationskern mit dem Paperless-AI-Endpunkt und dem Playground.
3. **Best-effort ohne Erfindung.** Bei Unsicherheit wird höchstens ein im aktiven Snapshot vorhandenes Aktenzeichen aus belegten Kandidaten gewählt; bei Gleichstand die nächsthöhere vorhandene Position. Ohne belastbare Zuordnung bleibt das Aktenzeichen leer. Datum, Korrespondent und Dokumenttyp werden nie erfunden; vorhandene Werte und manuelle Korrekturen bleiben erhalten. Unleserliche Scans gehen in die Prüfwarteschlange.
4. **Abschluss nach Verifikation.** Metadaten und Rechte werden per Readback geprüft. Erst danach werden der Trigger-Tag entfernt und der Erfolgsmarker gesetzt. Ein Trockenlauf verändert nichts. Idempotenz ergibt sich aus eindeutiger Quellreferenz plus Zweck; unterbrochene Aufträge werden nach Neustart wiederaufgenommen, ohne Doppelwirkung.
5. **Restriktive ACL-Behandlung.** Rechte werden ausschließlich bei eindeutig belegter Person und expliziter Betreiberzuordnung gesetzt. Ein Modellvorschlag oder HTTP-200 allein genügt nicht. Unsicherheit führt zu `ACL-Prüfen`, unveränderten bestehenden Rechten und einem administrativen Prüfeintrag. Bei Reklassifizierung werden fremde Eigentümer und bestehende Rechte zusammengeführt statt ersetzt. `ACL-Freigabe` wird nie vergeben und nie angelegt. Der KI erhält keine globalen Zusatzrechte; temporärer AI-Test-Zugriff wird vor dem Abschluss entzogen und der Entzug verifiziert.
6. **Gezielte Reklassifizierung.** Nach Snapshotänderungen wird nur die fachlich relevante Signatur betroffener, bereits verarbeiteter Dokumente verglichen. Das gesamte Archiv wird nicht neu verarbeitet; eine erneute Verarbeitung bereits abgeschlossener Dokumente ist nur über `AI-Test` oder Reklassifizierung möglich.
7. **Datensparsamkeit.** SQLite speichert Aufträge, Phasen, Fehlercodes, Protokolle und Prüfeinträge, aber keine OCR-Inhalte, Namen, Anschriften oder Tokens. Logs nennen nur Kennungen, feste Codes und Zahlen.

## Alternativen

- **Paperless-AI die Tag-Entfernung allein überlassen:** verworfen, weil das vorhandene Profil keine Garantie für vollständig persistierte Metadaten und sichere ACL-Behandlung bietet.
- **Die bestehende Ablage-Orchestrierung erweitern:** verworfen, weil dort `defaultDryRun: true` und die Freigabepflicht bewusst human-in-the-loop sind; ein automatischer Abschluss würde diese Garantie aufheben.
- **Automatische ACL-Freigabe aus dem Klassifikationsergebnis:** verworfen, weil ein Modellvorschlag keine belastbare Personen- und Berechtigungsevidenz ist und bestehende legitime Rechte gefährden würde.
- **Bei fachlicher Unsicherheit immer manuelle Prüfung erzwingen:** verworfen, weil fachliche Fehlzuordnungen ausdrücklich akzeptabel und korrigierbar sind; technische und echte Profilfehler bleiben davon getrennt.

## Folgen

- Neue Konfigurationsvariablen, SQLite-Tabellen, Routen, Navigationseintrag, Tests und Dokumentation; alle Funktionen standardmäßig inaktiv.
- `./aktenplan check` muss vor jeder Freigabe erfolgreich sein. Der kontrollierte Pilot erfolgt mit isolierten Testdokumenten; Produktiv-Betrieb und ACL-Zuordnung erst nach ausdrücklicher Betreiberfreigabe.
- Die echte Paperless-AI-Version, die sieben ACL-Workflows und die Paperless-Berechtigungssemantik sind externe Abnahmen des Betreibers.
- Details: [Vollautomatische Archivierung](../autoarchivierung.md), [Konfiguration](../betrieb/konfiguration.md).
