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

[Issue #9](https://github.com/potofcoffee/aktenplan/issues/9) ist umgesetzt: eine quellenübergreifende Klassifikations- und Auftragsverwaltung mit Trockenlauf, Freigabe, Audit-Log, Kostenlimits und Scheduler sowie Adapter für Gmail, IMAP, Paperless und Dateiablagen. Die Funktion ist standardmäßig deaktiviert (`ABLAGE_ENABLED=false`); Einrichtung, Grenzen und Sicherheitshinweise stehen in [Ablage-Orchestrierung](docs/ablage-orchestrierung.md).

Etiketten (63,5 × 38,1 mm) und Ordnerrücken (60 × 297 mm) lassen sich aus einer geschützten Detailansicht öffnen und direkt über den Browser drucken. Vor dem Druck den Dialog auf 100 % Skalierung stellen; die tatsächliche Ausgabe hängt vom Druckertreiber und Papier ab.

Für Papieroriginale steht zusätzlich der geschützte **ASN-Etikettengenerator** bereit: Erzeugt werden druckfertige A4-PDFs mit fortlaufenden `ASN000001`-QR-Codes für Avery L4731REV-25, inklusive Vorschau- und Kalibrierungsbogen sowie unabhängiger X/Y-Druckkorrektur. Paperless vergibt und reserviert dabei keine ASN. Bedienung, Geometrie und Kalibrierung stehen in [ASN-Etiketten](docs/asn-etiketten.md).

Der zuletzt lokal ausgeführte Vollcheck besteht mit 582 Unit-Tests; `./aktenplan e2e` besteht fünf von fünf Browserprüfungen einschließlich Passkey, Consent, PKCE, Refresh, Widerruf und MCP-Aufrufen mit dem offiziellen MCP-Client. Der MCP-HTTP-Transport aus Issue #30 wurde mit echtem Socket reproduziert und korrigiert: Die drei Routen liefern nun zusammengeführte Antwort-Header einschließlich Content-Type und Security-Headern, per-Tool-`_meta.securitySchemes` mit exaktem Fachscope und erweiterte datensparsame Diagnosen; Details stehen in [CHANGELOG.md](CHANGELOG.md), [ADR 0021](docs/adr/0021-mcp-http-adapter-und-werkzeugmetadaten.md) und [MCP und OAuth](docs/mcp/README.md). Der Klassifikator V3.2.7 (Issue #31) bricht bei unbekanntem Korrespondenten nicht mehr ab: Der Adapter leitet schema-konforme Leerwerte aus dem Paperless-AI-4.11.0-Profil ab, lässt optionale Felder weg und erhält vorhandene Korrespondenten; Details in [CHANGELOG.md](CHANGELOG.md), [ADR 0022](docs/adr/0022-issue31-unbekannter-korrespondent.md) und [Paperless-AI-Klassifikation](docs/paperless-ai-klassifikation.md). Eine Installation im tatsächlichen ChatGPT-/Codex-Connector-Dialog mit Werkzeugimport, ein echter GitHub-Push-Webhook und die Live-Abnahme der ChatGPT-Werkzeugliste bleiben externe Abnahmen.

Der Klassifikator V3.3.0 (Issue #33) vermeidet fachliche HTTP-422-Abbrüche durch ein konfigurierbares Best-Effort-Profil (`CLASSIFIER_MODE=best-effort`, Standard; `strict` bleibt für Diagnostik verfügbar), deterministische Rückfälle auf belegte Positionen, gültige Oberpositionen oder eine optional im Snapshot validierte Auffangposition (`CLASSIFIER_FALLBACK_CODE`), erweiterte Suche mit Kandidatenvielfalt und sekundärer Dateinamen-/Titel-Evidenz sowie trennscharfe OCR-Qualitätsdiagnostik. Historische berufliche und ehrenamtliche Unterlagen werden von heutigen dienstlichen Vorgängen und Auslagenerstattungen unterschieden; Zugriffsrechte, `ACL-Freigabe`, technische Fehler und qualifizierte Lernbelege bleiben unverändert geschützt. Details in [Paperless-AI-Klassifikation](docs/paperless-ai-klassifikation.md#v330--best-effort-ablage-hierarchische-rückfälle-und-ocr-diagnostik-issue-33) und [ADR 0024](docs/adr/0024-issue33-best-effort-klassifikation.md).

Für die vollautomatische Archivierung (Issue #32) steht ein standardmäßig deaktivierter, idempotenter Abschlussmechanismus bereit: Er prüft Metadaten und Rechte per Readback, bevor `Inbox` entfernt und `AI-Verarbeitet` gesetzt wird, vergibt `ACL-Freigabe` nie und führt unsichere Fälle in eine administrative Prüfwarteschlange. Die geschützte Oberfläche `/autoarchivierung`, exakte Einstellungen, Rollout und Rückfallplan stehen in [Vollautomatische Archivierung](docs/autoarchivierung.md), die Entscheidung in [ADR 0023](docs/adr/0023-autoarchivierung.md). Die Produktivkonfiguration und die sieben bestehenden ACL-Workflows werden durch die Umsetzung nicht verändert.

Optional kann die App als eng begrenzter Paperless-AI-Klassifikationsanbieter laufen. Die Funktion ist standardmäßig deaktiviert. Die Pipeline nutzt zwei KI-Aufrufe: faktenbasierte Orientierung an einer dynamischen Aktenplanübersicht und fachliche Auswahl aus deterministisch ermittelten Kandidaten; die Validierung verhindert erfundene Aktenzeichen und erzwingt keine Klassifikation bei Mehrdeutigkeit. Einrichtung, Temperatur, Datenschutzgrenzen, Tests und kontrollierter Praxistest stehen in [Paperless-AI-Klassifikation](docs/paperless-ai-klassifikation.md).

Bei aktiviertem Klassifikationsdienst steht angemeldeten Benutzerinnen und Benutzern außerdem der **Klassifikations-Playground** zur Verfügung. Er zeigt denselben Verarbeitungspfad wie der Paperless-AI-Endpunkt, wiederholt Tests sequenziell und erstellt redigierte Diagnoseexporte. Der OCR-Text wird für den Lauf an den konfigurierten KI-Anbieter übertragen; Details zu Export und Datenschutz stehen in der [Klassifikationsdokumentation](docs/paperless-ai-klassifikation.md).

Die geschützte Exportübersicht bietet eine generierte hierarchische Paperless-Dateinamenvorlage aus dem aktiven Aktenplan. Optionaler separater Lesezugang, Kandidatendownload, lesende Vorschau und kontrollierte Migration: [Paperless-Dateinamenvorlage](docs/paperless-dateinamenvorlage.md). Die Funktion verändert keine Paperless-Dokumente oder Serverkonfiguration.

## Lizenz

GPL-3.0-or-later; vollständiger Text in [LICENSE](LICENSE).
