# Paperless-AI-Klassifikationsdienst Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Einen optionalen OpenAI-kompatiblen, sicheren Klassifikationsadapter für Paperless-AI mit wiederverwendbarer Fachlogik liefern.

**Architecture:** Separater Klassifikationskern mit injizierten Abhängigkeiten, Mistral-HTTP-Client und aktiviertem Fastify-Adapter. Der aktive validierte Snapshot wird einmal pro Anfrage festgehalten.

**Tech Stack:** Node.js 24 LTS, TypeScript strict, Fastify, Zod, Node fetch/crypto, Vitest, Docker-Kontrollskript.

**Spec:** `docs/superpowers/specs/2026-12-16-paperless-classifier-design.md` und Nutzerauftrag vom 2026-12-16.

## Global Constraints

- Alle Entwicklungs-, Test- und Buildbefehle laufen über `./aktenplan`.
- Keine Änderung an Paperless-AI, Produktionsarchiv, privatem Datenrepository oder Deploy-Key.
- Keine Speicherung von OCR, Dateinamen, Prompts oder Antworten.
- Deutsch in Dokumentation und fachlichen Fehlern; YAML-Snapshot ist alleinige Planquelle.
- Feature bleibt standardmäßig deaktiviert und wird nur mit eigener Authentisierung verfügbar.

## Review Focus

- Prompt-Injection in OCR und Dateiname hat keine Autorität; Test mit eingebetteter Netzwerkanweisung.
- Ein gültiger, aber fachlich falscher Kandidat wird abgelehnt; Test mit IT-Kandidat für Entgeltmitteilung.
- Snapshotwechsel im Request bleibt konsistent; Wechsel zwischen Folgerequests wird sichtbar.
- Doppelte/abgeschnittene Paperless-Rahmen und Kalender-Fehler werden nicht still interpretiert.
- Request-Schema, Rate-Limit, Timeout und Abbruch liefern begrenzte, bereinigte Fehler.

---

### Task 1: Fachkern und Mistral-Client

**Files:** `src/classifier/types.ts`, `src/classifier/prompt.ts`, `src/classifier/pipeline.ts`, `src/classifier/mistral.ts`; `test/classifier/pipeline.test.ts`.

- [x] Tests für Rahmenparser, Faktenvalidierung, Mehrfachsuche, Trefferqualität, exakte IDs/Codes, Datums- und Titelbildung schreiben.
- [x] `classifyDocument(input, plan, modelClient, options)` mit injizierten Typen und typisiertem Erfolg/Prüfbedarf/Fehler implementieren.
- [x] Mistral-Client mit fester URL, AbortSignal, Timeout und bereinigten Fehlern implementieren.
- [x] Tests im Docker-Container ausführen.

### Task 2: Paperless-Vertrag und Fastify-Routen

**Files:** `src/classifier/paperless.ts`, `src/classifier/routes.ts`, `src/http/routes.ts`, `src/server.ts`; `test/classifier/routes.test.ts`.

- [x] Tests für Models, Verbindungstest, Schemas/Feldlisten/Termine, Auth, Fehlerstatus, unbekannte Optionen und deaktivierte Routen schreiben.
- [x] Größen-/Komplexitätsgrenzen, strikte `document_analysis`-Form und Bearer-Vergleich implementieren.
- [x] Snapshot nur einmal pro Anfrage erfassen; begrenzte Parallelität und eigenes Rate-Limit anwenden.
- [x] Fastify-Routen nur bei `CLASSIFIER_ENABLED` registrieren.

### Task 3: Konfiguration, Betrieb und Abschlussprüfung

**Files:** `src/config/env.ts`, `.env.example`, `aktenplan`, `README.md`, `CHANGELOG.md`, `docs/paperless-ai-klassifikation.md`, `docs/entwicklung-und-tests.md`.

- [x] Konfigurationsvalidierung und Kontrollskript-Prüfbefehle ergänzen.
- [x] Deutsche Betriebsanleitung mit Schlüsselrotation, Paperless-Konfiguration, Testmatrix, Grenzen, Pilot- und Rückweg sowie späterer Freigabestufe verfassen.
- [x] `./aktenplan check`, Browser-/Sicherheitsprüfungen und Produktionsimage-Build nur über Kontrollskript ausführen; Ergebnisse/Open-Live-Prüfungen getrennt dokumentieren.
