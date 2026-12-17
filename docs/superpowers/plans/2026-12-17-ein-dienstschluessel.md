# Ein Dienstschlüssel Implementation Plan

> **For agentic workers:** Umsetzung erfolgt nativ in dieser Sitzung. Schritte sind in Checkbox-Syntax nachverfolgbar.

**Goal:** Paperless AI nutzt `CLASSIFIER_TOKEN` an `/v1/chat/completions`; bei aktiviertem Lernzentrum sammelt diese Route Vorschläge ohne zweiten Pfad oder Schlüssel.

**Architecture:** Der normale Klassifikationsendpunkt authentifiziert ausschließlich mit `CLASSIFIER_TOKEN`. Bei `CLASSIFIER_LEARNING_ENABLED=true` klassifiziert die Route wie bisher und speichert erfolgreiche, fachlich abgeleitete Beobachtungen als produktiv. Verbindungstests und der interne Playground bleiben ohne Beobachtungen.

**Tech Stack:** TypeScript strict, Fastify, Vitest, Docker über `./aktenplan`.

**Spec:** Nutzeranweisung vom 2026-12-17 zur Paperless-AI-Basis-URL und zum Lernen auf der normalen Route.

## Global Constraints

- Benutzeroberfläche, fachliche Fehlermeldungen, Dokumentation und Commit auf Deutsch.
- Lernfunktion standardmäßig deaktiviert; automatische Git-Übernahme bleibt deaktiviert.
- Paperless-AI-Vertrag und Modellaufruflimit unverändert.
- Alle Entwicklungs-, Test- und Produktionsbefehle über `./aktenplan`.

## Review Focus

- Altes Lernrouten-Token darf an keinem Endpoint mehr authentifizieren: Test erwartet 404 für den Sonderpfad.
- Normales Dienst-Token muss weiterhin klassifizieren und bei aktivem Lernen den Sammler auslösen: Route-Test prüft beide Wirkungen.
- Verbindungstest und interne Playground-Vorschau dürfen keine produktive Beobachtung speichern: vorhandene Probe- und Playground-Tests bleiben bestehen.
- Lernflag aus darf keine Sammlung starten: Collector bleibt durch Konfiguration abgeschaltet.
- Produktions-`.env` darf das überflüssige Quell-Token nicht weiter führen; Verifikation gibt nur Status, nie Geheimniswerte aus.

---

### Task 1: Einheitliche Klassifikationsroute

**Files:** `src/classifier/routes.ts`, `src/learning/collector.ts`, `src/config/env.ts`, `test/classifier/routes.test.ts`

- [x] **Step 1: Fehlenden Route-Test schreiben** — normale Route mit `CLASSIFIER_TOKEN` muss bei aktivem Lernflag den Sammler aufrufen; `/v1/learning/chat/completions` muss 404 liefern.
- [x] **Step 2: Rotlauf beobachten** — der neue Test schlägt am noch registrierten Sonderpfad fehl.
- [ ] **Step 3: Minimal implementieren** — Sonderroute und Quell-Token-Validierung entfernen; Lernquelle bei aktivem Flag als produktiv einstufen.
- [ ] **Step 4: Testlauf** — `TMPDIR=/var/tmp ./aktenplan npm test -- test/classifier/routes.test.ts`.

### Task 2: Betrieb und Veröffentlichung

**Files:** `.env.example`, `compose.e2e.yaml`, `docs/betrieb/konfiguration.md`, `docs/paperless-ai-klassifikation.md`, `docs/adr/0007-lernzentrum.md`, `CHANGELOG.md`, Produktions-`.env`.

- [ ] **Step 1: Konfiguration und Dokumentation** — `CLASSIFIER_LEARNING_SOURCE_TOKEN` entfernen; Basis-URL bleibt `/v1`, und alle strukturierten Aufrufe über den Standardpfad sammeln bei aktivem Flag.
- [ ] **Step 2: Vollprüfung** — `TMPDIR=/var/tmp ./aktenplan check`.
- [ ] **Step 3: Commit und Push** — ausschließlich die Änderung des einheitlichen Tokens einchecken und nach `main` pushen.
- [ ] **Step 4: Produktion** — vor Änderung Backup, Quell-Token aus Produktions-`.env` entfernen, automatische Übernahme aus lassen, `./aktenplan prod update peregrinus@toph.de` und Gesundheitsstatus prüfen.
