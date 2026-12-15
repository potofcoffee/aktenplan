# Implementierungsplan

## 1. Referenz und Datenvertrag
Dienstliche Anwendung pfarr-tools/aktenplan analysieren (Suche, Hierarchie, Druck, Exporte, Bedienung). Tatsächliche YAML-Struktur in potofcoffee/privater-aktenplan prüfen und versionierten Datenvertrag dokumentieren. Keine privaten Daten in dieses öffentliche Repository übernehmen.

## 2. Grundgerüst
Node LTS, TypeScript strict, Fastify, Nunjucks, Bootstrap 5, MiniSearch, Zod, Vitest, Playwright und axe als vorgeschlagener Stack. Abhängigkeiten auf Kompatibilität prüfen. Docker-Multistage-Build, unprivilegierter Nutzer, Healthcheck, persistente Volumes, Reverse-Proxy-Dokumentation. Lockfile und CI anlegen. ./aktenplan mit bootstrap, up, down, status, logs, sync, invite, users, backup, restore, npm, test, lint, check sowie prod install/update/status/logs/down.

## 3. Daten
Repository und Branch per .env. Webhook-basierte Synchronisation als Standard; Polling standardmäßig deaktiviert (Intervall 0). Details siehe [Synchronisation](synchronisation.md). Read-only Deploy Key als Secret, Host-Key-Prüfung. Validierung von eindeutigen Aktenzeichen, Hierarchie, Querverweisen und Stichwörtern. Atomarer Austausch des Index nach erfolgreicher Validierung; letzten gültigen Stand behalten. Git-Commit und Aktualisierungszeit anzeigen. Exakte Aktenzeichen priorisieren, Präfixe, Synonyme, Umlaute und fehlertolerante Suche unterstützen.

## 4. Authentifizierung
SimpleWebAuthn prüfen. Einmalige signierte Einladungen mit Ablauf, atomarem Verbrauch und administrativer Erzeugung. Passkey-only, mehrere Credentials, Wiederherstellung und Widerruf. Persistente Auth-Daten getrennt von Fach-YAML; vorgeschlagen SQLite im Volume, kein Datenbankserver. Sichere Cookies, CSRF, Rate Limits, Challenge-Ablauf, Origin/RP-ID-Prüfung, Sitzungsrotation. Keine öffentliche Registrierung.

## 5. UI
Mobile-first Bootstrap 5, SSR, Suche, Hierarchie, alphabetisches Stichwortverzeichnis, Detailansichten, Querverweise, Kopierfunktion, permanente Links, Druck von Etiketten und Ordnerrücken. Dark Mode und barrierefreie Listenalternative. Geschützte HTML-, JSON- und Markdown-Ausgaben einschließlich Teilbaum und Gesamtexport. Keine öffentliche Sitemap oder KI-Indexierung; no-store für sensible Antworten.

## 6. MCP
Offizielles TypeScript-SDK, Streamable HTTP, OAuth gemäß aktueller MCP-Spezifikation. Authorization Code mit PKCE, Discovery für Authorization Server und Protected Resource, kompatible Client-Registrierung, Audience/Resource-Prüfung, Tokenablauf und Widerruf, Scope aktenplan:read. Etablierte OAuth-Serverbibliothek evaluieren. Passkey-Anmeldung im Autorisierungsflow. Tools: search_aktenplan, get_aktenzeichen, list_children, get_ancestors, search_stichwortverzeichnis, suggest_aktenzeichen, get_aktenplan_info. Alle Ergebnisse aus demselben Index; keine Schreibtools.

## 7. Abnahme
Unit-, Integrations-, E2E-, A11y- und Sicherheitstests. Insbesondere anonyme Zugriffe auf alle Fachendpunkte, Einladungs-Replay, ungültige OAuth-Tokens, falsche Audience, fehlerhafte YAML-Updates, Backup/Restore und mobile Tastaturbedienung. MCP mit realem Client testen. CI und Produktionsdeployment dokumentieren.

## Offene Entscheidungen
SQLite für Auth ist ein Architekturvorschlag; YAML bleibt einzige Fachquelle. Konkrete Bibliotheksversionen, YAML-Schema und Druckformate nach Prüfung festlegen.
