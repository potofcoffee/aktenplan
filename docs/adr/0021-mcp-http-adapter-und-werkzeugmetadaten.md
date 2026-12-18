# ADR 0021: Gemeinsamer MCP-HTTP-Antwortadapter, Werkzeugmetadaten und Transportdiagnose

- Status: angenommen
- Datum: 2026-12-18
- Bezug: GitHub-Issue #30, ADR 0018, ADR 0019, ADR 0020

## Kontext

Die nach #28/#29 eingerichtete ChatGPT-Verbindung hatte alle drei Fachscopes, zeigte aber keine MCP-Werkzeuge. Die HTTP-Routen `/mcp`, `/mcp/verwaltung` und `/mcp/lernzentrum` setzten die Header der SDK-Antwort vor `reply.hijack()` mit `reply.header()` und riefen danach `reply.raw.writeHead(response.status)` ohne Header-Argument auf. Fastify 5.12.9 speichert `reply.header()` in einem internen Objekt und übergibt es erst im regulären Sendepfad an `writeHead()`. Beim manuellen Streaming gingen dadurch `Content-Type`, Cache-/Streaming-Header und bereits gesetzte Security-Header verloren.

Eine Repro mit echtem HTTP-Socket und autorisiertem Client bestätigte den Befund: `initialize`, `tools/list` und `tools/call` lieferten HTTP 200 mit SSE-Nutzdaten, aber ohne `Content-Type` und ohne Security-Header; `notifications/initialized` lieferte HTTP 202 ohne Body. Die Antworten waren dadurch für einen MCP-Client nicht als SSE/JSON erkennbar. Das offizielle Paket `@modelcontextprotocol/fastify` 2.0.1 stellt nur App-, Host- und Origin-Middleware bereit; sein HTTP-Antwortpfad liegt im offiziellen Node-Adapter `toNodeHandler()` aus `@modelcontextprotocol/node`.

## Entscheidung

Die drei MCP-Routen verwenden den gemeinsamen Adapter `sendeMcpAntwort()` in `src/mcp/http-adapter.ts`. Er führt die von Fastify gesetzten Header (insbesondere Helmet-Sicherheitsheader) mit den SDK-Response-Headern zusammen, übernimmt `Set-Cookie` mehrfach, verwirft Hop-by-Hop-Header und schreibt Status und zusammengeführte Header mit `raw.writeHead(status, headers)`. Streaming nutzt Backpressure (`drain`), bricht bei Client-Schließung ab und beendet `202`/`204`/`304` ohne Body; bei `204`/`304` werden Content-Type und Content-Length entfernt. Das Verhalten folgt dem offiziellen `toNodeHandler()`.

Alle registrierten Werkzeuge der drei Routen erhalten unabhängig von der Token-Kombination eine exakte per-Tool-Deklaration:

```json
{
  "_meta": {
    "securitySchemes": [{ "type": "oauth2", "scopes": ["aktenplan.read"] }]
  }
}
```

Lesende Aktenplan- und Auftragswerkzeuge tragen `aktenplan.read`, Verwaltungswerkzeuge `aktenplan.verwalten`, Lernzentrumswerkzeuge `aktenplan.lernzentrum`. Das SDK 2.5.0 und das MCP-Tool-Schema unterstützen diese Metadaten über `_meta`; die Tests prüfen den tatsächlichen `tools/list`-Output einschließlich Typ, Scopes und vollständiger Struktur. Die Serverautorisierung, Rollen-, Flag-, Scope-, Grant- und Widerrufsprüfung bleibt unverändert maßgeblich; Metadaten ersetzen keine Serverprüfung.

Die datensparsame MCP-HTTP-Diagnose wird auf Allowlist-Felder erweitert:

- `jsonRpcMethod`: ausschließlich `initialize`, `notifications/initialized`, `tools/list`, `tools/call` oder `unknown`.
- `negotiatedProtocolVersion`: tatsächlich ausgehandelte bekannte Protokollversion aus der `initialize`-Antwort; für Folgeanfragen der begrenzte bekannte `mcp-protocol-version`-Header.
- `allowedScopes` und `toolCount`: tatsächlich wirksame Fachbereiche und Anzahl registrierter Werkzeuge nach Scope-, Rollen- und Feature-Filter.
- `status`, `responseContentType`, `jsonRpcResult` (`result`, `error`, `none`) und `jsonRpcErrorCode` (standardisierter numerischer JSON-RPC-Code, soweit vorhanden).

Die Antwortstruktur wird beim Streamen nur aus den ohnehin an den Client weitergereichten Bytes beobachtet; der Adapter konsumiert den Stream nicht zusätzlich und puffert höchstens einen begrenzten Ausschnitt. Bodies, Toolargumente, Toolresultate, Aktenzeichen, Tokens, Cookies, Querstrings und Account-IDs werden weder gespeichert noch protokolliert.

## Folgen

- MCP-Clients sehen am realen Netzwerk den korrekten `Content-Type` (`text/event-stream` oder `application/json`), Security-Header und sessionbezogene Header auf allen drei Routen.
- Die Werkzeugliste ist je Tool mit dem exakt erforderlichen OAuth-Scope deklarierbar, ohne Consent, Rollen oder Feature-Flags zu lockern.
- Produktionsdiagnosen erlauben die Unterscheidung von Transportfehlern, Protokollverhandlung, Werkzeugfiltern und JSON-RPC-Fehlern, ohne Fach- oder Zugangsdaten zu protokollieren.
- Die echte ChatGPT-Oberfläche bleibt eine externe Abnahme: Nach dem Deployment muss die App-Detailseite die Werkzeuge aktualisieren und ein neuer Chat mindestens ein Lese- und ein Lernzentrum-Listentool ausführen. Ein erfolgreicher Standard-MCP-Client und korrekte Header ersetzen diesen Nachweis nicht.
