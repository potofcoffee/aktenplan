# Mitwirken

## Sprache und Schutz der Daten

Dokumentation, Benutzeroberfläche, Fehlermeldungen und Commit-Messages sind Deutsch. Aktenplandaten bleiben ausschließlich im konfigurierten Datenrepository. Verwende nur synthetische Fixtures. Committe weder `.env`, private Schlüssel noch Datenbankdateien.

## Entwicklung

Docker und Compose sind erforderlich; auf dem Host wird kein Node.js benötigt.

```sh
./aktenplan bootstrap
./aktenplan npm install
./aktenplan check
```

Änderungen an Fachlogik erhalten positive und negative Tests. Barrierefreiheitsänderungen werden zusätzlich mit Playwright/axe geprüft. Formatierung über `./aktenplan npm exec prettier -- --write .`; Prüfungen und Tests stets via `./aktenplan`.

## Änderungen einreichen

Beschreibe Zweck, Auswirkungen auf Sicherheit und Datenvertrag sowie ausgeführte Prüfungen. Kleine deutsche Commit-Messages verwenden. Sicherheitslücken bitte nicht öffentlich als Issue melden; siehe [SECURITY.md](SECURITY.md).
