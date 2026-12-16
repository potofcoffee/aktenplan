# Änderungsprotokoll

Alle relevanten Änderungen werden hier auf Deutsch dokumentiert.

## Unveröffentlicht

- Klassifikationspipeline fachlich überarbeitet: dynamische kompakte Aktenplanübersicht, strukturierte Fakten mit abstrakten/konkreten Suchbegriffen und validierter Sachgruppenvorauswahl, drei unabhängige Suchwege mit gewichteter lexikalischer Bewertung, fachliche Auswahl ohne harte Evidence-Ablehnungsregeln, deterministische Normalisierung mit datenschutzgerechten Warnungen, Archivperspektive und Personenauflösung aus geschützter Konfiguration, Datenminimierung, explizite Temperatur 0 in beiden Provider-Anfragen, erweiterter redigierter Diagnoseexport und Playground mit getrennter KI-Auswahl/akzeptiertem Aktenzeichen. 25 neue synthetische Regressionstests; Paperless-AI 4.11.0 bleibt kompatibel. Details in [ADR 0003](docs/adr/0003-klassifikationspipeline-fachlich.md).
- Authentifizierten Klassifikations-Playground ergänzt: gemeinsamer optionaler Pipeline-Trace, Vorverarbeitungs-/Fakten-/Such-/Auswahldiagnose, deterministische Prüfregeln, redigierte JSON-/Markdown-Exporte, maximal drei sequenzielle Wiederholungen sowie synthetische Regressionen; die Klassifikationslogik bleibt unverändert.
- Optionalen OpenAI-kompatiblen Paperless-AI-Klassifikationsdienst mit Mistral, isoliertem Fachkern, Snapshotbindung, eigenem Token, synthetischen Vertrags- und Sicherheitstests sowie deutscher Betriebsanleitung ergänzt; standardmäßig deaktiviert.
- Docker-only Anwendung, TypeScript Strict Mode, Bootstrap-SSR-Oberfläche, CI, Abhängigkeitsaktualisierung und GPL-3.0-or-later-Lizenz eingerichtet.
- YAML-Datenkern mit dynamischen Präfixen, positionsbasierten Untergruppen, Einzelakten, vollständigem Stichwortregister, strikter Validierung und gewichteter fehlertoleranter Suche umgesetzt.
- Read-only Git-Synchronisation, Webhook-Signaturprüfung, persistente zusammengefasste Queue mit Wiederanlauf und Backoff umgesetzt.
- Einmalige Einladungen, Passkey-Anmeldung, mehrere Passkeys pro Konto, Passkey-Widerruf, Sitzungen und individuelle OAuth-Freigaben umgesetzt.
- Geschützte SSR-Suche, Hierarchie, Detailansichten, JSON-/Markdown-Ausgaben, Teilbaum-Exporte und Druckansichten für Etiketten und Ordnerrücken umgesetzt.
- OAuth Authorization Code + PKCE, Discovery, Clientregistrierung, Streamable-HTTP-MCP und sieben schreibgeschützte Werkzeuge umgesetzt.
- Verschlüsselte age-Backups, Restore-Prüfungen, Docker-Produktionsumgebung und Betriebsdokumentation ergänzt.
- Aktuelle lokale Prüfung: `./aktenplan check` (107 Unit-Tests) bestanden. `./aktenplan npm audit --audit-level=high` meldet keine Schwachstellen; `./aktenplan prod build` ist erfolgreich. `./aktenplan e2e`: vier von fünf Browserprüfungen bestanden; axe und mobile Darstellung des Playgrounds sind im Passkey-Browserlauf enthalten. Der bekannte kombinierte Passkey-OAuth-Lauf erreicht weiterhin nicht den Callback.
- Offen: Der virtuelle Passkey-OAuth-Browserlauf erreicht Anmeldung und Consent-Seite. Nach Zustimmung antwortet der Consent-POST mit 303; der Browser bricht die folgende Anfrage an `/oauth/authorize/<uid>` mit `net::ERR_ABORTED` ab. Callback, Tokenaustausch, MCP-Aufruf und Widerruf sind damit noch nicht Ende-zu-Ende bestätigt. Reale ChatGPT-/Codex-Integration, echter GitHub-Push-Webhook und produktiver Reverse-Proxy-/HTTPS-Abnahmelauf sind ebenfalls offen.
