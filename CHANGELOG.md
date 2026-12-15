# Änderungsprotokoll

Alle relevanten Änderungen werden hier auf Deutsch dokumentiert.

## Unveröffentlicht

- Docker-only Anwendung, TypeScript Strict Mode, Bootstrap-SSR-Oberfläche, CI, Abhängigkeitsaktualisierung und GPL-3.0-or-later-Lizenz eingerichtet.
- YAML-Datenkern mit dynamischen Präfixen, positionsbasierten Untergruppen, Einzelakten, vollständigem Stichwortregister, strikter Validierung und gewichteter fehlertoleranter Suche umgesetzt.
- Read-only Git-Synchronisation, Webhook-Signaturprüfung, persistente zusammengefasste Queue mit Wiederanlauf und Backoff umgesetzt.
- Einmalige Einladungen, Passkey-Anmeldung, mehrere Passkeys pro Konto, Passkey-Widerruf, Sitzungen und individuelle OAuth-Freigaben umgesetzt.
- Geschützte SSR-Suche, Hierarchie, Detailansichten, JSON-/Markdown-Ausgaben, Teilbaum-Exporte und Druckansichten für Etiketten und Ordnerrücken umgesetzt.
- OAuth Authorization Code + PKCE, Discovery, Clientregistrierung, Streamable-HTTP-MCP und sieben schreibgeschützte Werkzeuge umgesetzt.
- Verschlüsselte age-Backups, Restore-Prüfungen, Docker-Produktionsumgebung und Betriebsdokumentation ergänzt.
- Lokale Prüfung: `./aktenplan check` (31 Unit-Tests), vier Accessibility-/Sicherheits-Browserprüfungen einschließlich axe, `npm audit` ohne Schwachstellen und Produktionsimage-Build bestanden.
- Offen: Der virtuelle Passkey-OAuth-Browserlauf erreicht Anmeldung und Consent-Seite. Nach Zustimmung antwortet der Consent-POST mit 303; der Browser bricht die folgende Anfrage an `/oauth/authorize/<uid>` mit `net::ERR_ABORTED` ab. Callback, Tokenaustausch, MCP-Aufruf und Widerruf sind damit noch nicht Ende-zu-Ende bestätigt. Reale ChatGPT-/Codex-Integration, echter GitHub-Push-Webhook und produktiver Reverse-Proxy-/HTTPS-Abnahmelauf sind ebenfalls offen.
