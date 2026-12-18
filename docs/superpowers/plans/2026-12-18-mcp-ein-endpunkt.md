# Umsetzungsplan: GitHub-Issue #28

## Ziel

Eine OAuth-geschützte `/mcp`-Verbindung stellt alle drei Funktionsbereiche über dieselbe Ressource bereit, zeigt ausschließlich scope-/rollenberechtigte Werkzeuge und beantwortet unauthentifizierte Parser-Probes mit einer passenden Challenge.

## Schritte

1. Regressionstests für kanonische Ressource, alle erlaubten Scopekombinationen, Legacy-Audience, falsche Scopes und fehlenden Bearer-Header ergänzen.
2. OAuth-Ressourcen- und Consent-Prüfung auf `/mcp` mit unabhängigen Fachscopes umstellen; bestehende Lernzentrum-Grants eng auf dem Legacy-Adapter halten.
3. Die Werkzeugregistrierung am gemeinsamen Endpunkt nach Token-Scope, Featureflag und Benutzerrolle filtern.
4. Vor dem Body-Parser eine 401-Challenge für MCP-Anfragen ohne Authorization-Header liefern und begrenzte, datensparsame Diagnosen ergänzen.
5. OAuth-Code-/PKCE- und MCP-Werkzeugmatrix sowie Dokumentation und ADR aktualisieren; `./aktenplan check` und `./aktenplan e2e` ausführen.
6. Commit und Push, Produktionsbackup, Deployment an `peregrinus@toph.de`, Discovery-/Health-Prüfung und ChatGPT-UI-Installation verifizieren.

## Sicherheitsgrenzen

- Scopes implizieren einander nicht; mehrere RFC-8707-Ressourcen bleiben unzulässig.
- Lernzentrum-Werkzeuge verlangen die bestehende Bearbeiter-/Adminrolle. Ablagefreigaben behalten bestehende Administratorprüfungen.
- Legacy-Audiences werden nicht in kanonische Freigaben migriert.
- Keine Bodies, Querywerte, Personenangaben, Zugangsdaten, Cookies oder OAuth-Artefakte in Logs.
- CIMD bleibt gemäß ADR 0002 deaktiviert. RFC 9207 wird nur nach erfolgreichem Nachweis für Erfolgs- und Fehlerantworten beworben.
