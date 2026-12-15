# ADR 0001: Laufzeit und Datenarchitektur

- Status: angenommen
- Datum: 2026-12-15

## Kontext

Das Portal muss privat bleiben, YAML als einzige fachliche Quelle nutzen, SSR und progressive Verbesserung bieten und Auth-/OAuth-/Betriebsdaten persistent halten.

## Entscheidung

Node.js LTS, TypeScript strict, Fastify mit escaped serverseitigem HTML und Bootstrap 5. Zod validiert Konfiguration und Eingaben; `yaml` parst Daten mit eindeutigen Schlüsseln, Aliasgrenzen und nur Core-Schema. Ein unveränderlicher, validierter Snapshot speist UI, Exporte und MCP. SQLite speichert ausschließlich Konten, WebAuthn-Credentials, Sitzungen, Einladungen, OAuth-Grants/-Tokens und Synchronisationsaufträge. Git-Objekte liegen in einem persistenten Volume und werden ausschließlich gelesen.

## Alternativen

- Nuxt/SPA: verworfen, weil SSR/progressive Verbesserung mit Fastify direkt und Fachinhalte ohne JavaScript verfügbar sind.
- SQL-Kopie der Fachdaten: verworfen, weil sie eine zweite führende Quelle erzeugen würde.
- Polling als Hauptsync: verworfen zugunsten Push-Webhook und manuellem Abgleich.

## Folgen

Ein API-/Indexvertrag muss alle Oberflächen teilen. Snapshotwechsel erfolgt erst nach kompletter Prüfung. Externe MCP-Clienttests hängen von erreichbaren ChatGPT-/Codex-Clients ab.
