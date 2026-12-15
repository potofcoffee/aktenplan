# Implementierungsplan Aktenplan

## Ziel und Referenzbefund

Das Portal stellt den konfigurierten YAML-Aktenplan ausschließlich angemeldeten Personen bereit. Die dienstliche Referenz bestätigt als nützliche Funktionen: GET-Suche ohne JavaScript, gewichtete Aktenzeichen- und Textsuche, Hierarchie und kanonische Details, JSON/Markdown, Datei-Benennungswerkzeug und druckbare Etiketten. Die private Quelle enthält dynamische YAML-Präfixbereiche, ein Einzelaktenregister und ein vollständiges Stichwortregister. Deren Inhalte bleiben außerhalb dieses Anwendungsrepositories.

## Arbeitspakete und Abnahmekriterien

1. **Datenkern:** strikter Konfigurationsparser, YAML-Sicherheitslimits, schema- und dateiübergreifende Prüfung, positionsbasierte Untergruppen, unveränderlicher Snapshot, Suche/Index und synthetische Fixtures. Abnahme: positiver Mehrpräfixfall und negative Tests für Duplikate, verwaiste Akten, falsche Ebenen sowie ungültige Stichwortziele.
2. **Laufzeit und Synchronisation:** Docker-only Fastify SSR, persistenter Git-Klon, read-only SSH-Transport, Webhook HMAC/Repo/Branch/Delivery-Prüfung, persistente Jobs, serielle fetch/validieren/atomar aktivieren, letzter gültiger Snapshot, manueller sync. Abnahme: ungültige Updates verändern aktiven Stand nie.
3. **Zugangsschutz:** SQLite, einmalige ablaufende Einladungen, Passkeys (WebAuthn), mehrere Credentials, Sitzungsrotation und Admin-Wiederherstellung. Abnahme: anonymer Zugriff auf alle Fachdarstellungen verweigert; Einladungs-Replay und widerrufene Sitzung scheitern.
4. **Fachoberfläche:** serverseitige Suche, Detail/Hierarchie, Stichwortregister, Suche nach Teil-Aktenzeichen und tolerant, Export/Druck, Dark Mode, Status/Commit, Bootstrap 5, WCAG 2.2 AA. Abnahme mit Tastatur, kleinen Viewports und axe.
5. **MCP/OAuth:** offizielles MCP-TypeScript-SDK, Streamable HTTP, OAuth Authorization Code + PKCE, Discovery, dynamische Clientregistrierung, Passkey-Interaktion, Resource-/Scope-Prüfung, Widerruf und sieben schreibgeschützte Tools. Discovery, Clientregistrierung, geschützte Anfrage, fehlende und ungültige Tokens sind lokal geprüft. Vollständiger Passkey-Token-Flow und externe Clients bleiben offen.
6. **Betrieb und Lieferkette:** Docker-Kontrollskript, Produktions- und Entwicklungscontainer, Healthchecks, verschlüsselte Backup-/Restore-Funktion, Reverse-Proxy-/HTTPS-Dokumentation, CI, Lockfile, Dependency- und Container-Scans, GPL-3.0-or-later. Lokale Compose-, Backup-, Wiederherstellungs- und Scanläufe sind Teil der Abnahme.
7. **Dokumentation und Abnahme:** Installations-, Betriebs-, Konfigurations-, Sicherheits-, Benutzer-, Backup-, Webhook-, MCP/OAuth- und Entwicklungsanleitungen; Abschlussreview und offene externe Tests transparent ausweisen.

## Gewählte technische Entscheidungen

Fastify mit serverseitig erzeugtem HTML, Bootstrap 5, Zod, `yaml` mit sicheren Limits, MiniSearch, `better-sqlite3`, SimpleWebAuthn, `oidc-provider` und offiziellem MCP SDK. Es wird kein Template-Framework und kein ORM benötigt. Details und Alternativen: ADRs unter `docs/adr/`.

## Aktueller Abnahmestand

Implementiert sind der YAML-Datenkern samt Git-Abgleich, die passwortlose Einladung und Anmeldung, die Verwaltung mehrerer Passkeys und individueller OAuth-Freigaben, geschützte SSR-Ansichten und Exporte, Synchronisationswebhook, OAuth-/MCP-Endpunkte und Tools, Docker-Entwicklung/-Betrieb, verschlüsselte Backups, Dokumentation und CI-Konfiguration. `./aktenplan check` besteht mit 31 Unit-Tests; die vier Accessibility-/Sicherheits-Browserprüfungen bestehen. Der HTTPS-E2E-Lauf führt Registrierung und Passkey-Anmeldung bis zur Consent-Seite aus. Nach Zustimmung antwortet der Consent-POST mit 303, danach bricht Chromium die folgende `/oauth/authorize/<uid>`-Anfrage mit `net::ERR_ABORTED` ab. Der Authorization-Code-Callback und damit Tokenaustausch, MCP-Aufruf und Widerruf sind noch nicht Ende-zu-Ende bestätigt. Reale ChatGPT-/Codex-Tests, ein echter GitHub-Push-Webhook und der produktive Reverse-Proxy-/HTTPS-Abnahmelauf bleiben ebenfalls offen. Diese Prüflücken sind keine bestätigte Produktionsfreigabe.
