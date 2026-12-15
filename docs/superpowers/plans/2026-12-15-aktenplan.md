# Aktenplan Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Ein privates, produktionsfähiges Aktenplanportal mit YAML-Datenquelle, Passkeys, Webhook-Synchronisation und MCP/OAuth bereitstellen.

**Architecture:** Fastify/Nunjucks SSR und Bootstrap 5; validierter unveränderlicher YAML-Snapshot als gemeinsame Datenbasis. SQLite enthält nur Authentifizierungs-, OAuth- und Betriebszustand; Docker stellt alle Laufzeitbefehle bereit.

**Tech Stack:** Node.js LTS, TypeScript strict, Fastify, Nunjucks, Bootstrap 5, Zod, yaml, MiniSearch, SQLite, SimpleWebAuthn, offizielles MCP TypeScript SDK, Playwright, axe.

**Spec:** `docs/implementierung.md`

## Global Constraints

- Dokumentation, Commits, UI und fachliche Fehlermeldungen auf Deutsch.
- GPL-3.0-or-later.
- Docker-only; Entwicklungs-, Test- und Produktionsbefehle über `./aktenplan`.
- Aktenplandaten ausschließlich aus YAML im konfigurierten Git-Repository.
- Keine privaten Daten oder Geheimnisse in Logs, Fixtures oder Git.
- Kein anonymer Fachzugriff einschließlich Export, Druck und MCP.
- Polling standardmäßig deaktiviert.

## Review Focus

- Bösartige/mehrdeutige YAML-Strukturen dürfen nicht ausgeführt oder stillschweigend akzeptiert werden.
- Fehlgeschlagene Synchronisation darf den letzten gültigen Snapshot nicht ersetzen.
- Anonyme, widerrufene und abgelaufene Zugriffe müssen für alle Fachendpunkte scheitern.
- OAuth Resource/Audience/Scope-Verwechslung darf keinen Zugriff gewähren.
- Ausgabe muss Sonderzeichen sicher kodieren und auf 320px bedienbar bleiben.

---

Arbeitspakete stehen in `docs/implementierung.md`. Jedes Paket muss über `./aktenplan` geprüft und unabhängig reviewbar gemacht werden.
