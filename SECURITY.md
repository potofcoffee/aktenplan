# Sicherheitsrichtlinie

## Meldung

Sicherheitsprobleme vertraulich an die Maintainer des Repositories melden, nicht mit privaten YAML-Daten oder echten Zugangsdaten belegen. Bis ein privater Meldekanal veröffentlicht ist, keine Details öffentlich einstellen.

## Sicherheitsgrenzen

Fachinhalte sind ausschließlich authentifizierten Konten zugänglich. Das gilt auch für Suche, JSON/Markdown, Druck, vollständige Exporte und MCP. OAuth-Ressourcen, Audience und Scopes werden pro Anfrage geprüft. Deploy Keys sind read-only. Secrets werden nicht protokolliert.

## Unterstützte Version

Es gibt derzeit noch keine produktionsfähige Veröffentlichung. Vor dem ersten Betrieb müssen Einladungs- und Passkey-Flow, negative Zugriffstests, OAuth, Backup/Restore und Abhängigkeitsscans vollständig implementiert und geprüft sein.
