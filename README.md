# Aktenplan

Privates Suchportal für Aktenpläne aus konfigurierbaren YAML-Git-Repositories. Aktenplandaten werden ausschließlich aus dem validierten Repository-Snapshot bereitgestellt. Benutzer-, Sitzungs-, OAuth- und Synchronisationsdaten liegen getrennt in SQLite.

## Voraussetzungen

Docker Engine mit Compose Plugin und GitHub-Deploy-Key für das Datenrepository. Node.js muss auf dem Host nicht installiert sein.

## Lokal starten

1. `./aktenplan bootstrap`
2. `.env` mit URL, App-Geheimnis, Datenrepository, Branch und WebAuthn-Origin konfigurieren.
3. Den read-only Deploy Key als `secrets/git_deploy_key` ablegen und GitHub Host-Key-Pinning einrichten. Details: [Installation](docs/betrieb/installation.md).
4. `./aktenplan up`
5. `./aktenplan invite` und die einmalige URL an die einzuladende Person übermitteln.

Die lokale Standardadresse ist `http://localhost:8080`; `HOST_PORT` kann in `.env` auf einen freien Port gesetzt werden. Das Kontrollskript installiert und verwendet Node.js ausschließlich im Docker-Container. Befehlsübersicht: `./aktenplan help`.

Das Portal bleibt bis zur Einrichtung eines initialen Administrationskontos und Einladungszugangs gesperrt. Fachansichten benötigen einen Passkey. Die beiden KI-Kompaktexporte sind als ausdrücklich freizugebende, dauerhaft signierte Links ohne weitere Anmeldung abrufbar; wer einen solchen Link besitzt, kann den aktuellen Export lesen.

## Status und Dokumentation

Etiketten (63,5 × 38,1 mm) und Ordnerrücken (60 × 297 mm) lassen sich aus einer geschützten Detailansicht öffnen und direkt über den Browser drucken. Vor dem Druck den Dialog auf 100 % Skalierung stellen; die tatsächliche Ausgabe hängt vom Druckertreiber und Papier ab.

Der aktuelle Prüfstand: `./aktenplan check` besteht mit 31 Unit-Tests; vier Browserprüfungen einschließlich axe, anonymer Zugriffssperren, Druckschutz und OAuth-Discovery bestehen. Die vollständige Passkey-OAuth-Browserstrecke bleibt offen: Passkey-Anmeldung und Consent-Seite funktionieren, danach erreicht der Browser den registrierten OAuth-Callback noch nicht. Externe ChatGPT-/Codex-Tests, ein echter GitHub-Push-Webhook und die produktive Reverse-Proxy-/HTTPS-Abnahme stehen ebenfalls aus. Details stehen in [CHANGELOG.md](CHANGELOG.md), [Implementierungsplan](docs/implementierung.md) und [Benutzung](docs/benutzung.md).

## Lizenz

GPL-3.0-or-later; vollständiger Text in [LICENSE](LICENSE).
