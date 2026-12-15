# Verbindliche Entwicklungsrichtlinien

- Dokumentation, Commits, UI und fachliche Fehlermeldungen auf Deutsch; technische Bezeichner konsistent.
- GPL-3.0-or-later; vollständigen GPL-3.0-Lizenztext vor Veröffentlichung ergänzen.
- Docker-only; sämtliche Entwicklungs-, Test- und Produktionsbefehle über ./aktenplan.
- Node.js LTS, TypeScript strict, keine impliziten any, ESLint, Prettier, reproduzierbare Builds mit Lockfile.
- Bootstrap 5, Mobile-first, progressive Verbesserung, semantisches HTML, WCAG 2.2 AA. Tastatur, Fokus, Kontraste, Screenreader, Reflow und axe-Tests.
- Aktenplan ausschließlich aus YAML im konfigurierten Git-Repository; keine erfundenen Aktenzeichen. Stichwortverzeichnis vollständig berücksichtigen.
- Kein anonymer Fachzugriff, auch nicht über Exporte, Druck oder MCP. Keine Geheimnisse oder privaten Daten in Logs, Fixtures oder Git.
- Passkeys und einmalige signierte Einladungen; OAuth für MCP verpflichtend. Keine selbst entworfene Kryptografie.
- Tests für jede fachliche Änderung, insbesondere negative Sicherheitstests. CI muss Typprüfung, Lint, Tests, Build und Sicherheitsscans ausführen.
- Vor Implementierung Referenzanwendung und tatsächliches YAML-Schema prüfen. Abweichungen dokumentieren.

- Datensynchronisation primär über authentifizierten GitHub-Push-Webhook; Polling standardmäßig deaktiviert. Details in docs/synchronisation.md.
