# ADR 0019: Datensparsame DCR-Fehlerdiagnose

- Status: angenommen
- Datum: 2026-12-18
- Bezug: GitHub-Issue #29, ADR 0002

## Kontext

Der OAuth-Provider `oidc-provider` 9.16.1 lehnt einige DCR-Metadatenkombinationen ab. Die bisherige Produktionsdiagnose enthielt nur den OAuth-Fehlercode. Daraus ließ sich das abgelehnte Feld nicht bestimmen. Eine Protokollierung kompletter Client-Metadaten wäre wegen Clientnamen, Redirect-URLs und möglicher vertraulicher Inhalte nicht vertretbar.

Die echte DCR-Anfrage aus der ChatGPT-Oberfläche steht für die bisherige Diagnose nicht zur Verfügung. Ein synthetischer Test belegt zwar, dass `refresh_token` derzeit wegen der Provider-Konfiguration abgewiesen wird, aber nicht, dass ChatGPT diesen Grant anfordert.

## Entscheidung

Bei DCR-Ablehnungen werden der Providerfehler auf eine feste Fehlerklasse und ein allowlist-basiertes Metadatenfeld abgebildet. Für Grant-Typen, Response-Typen, Token-Endpunkt-Authentifizierung und Scopes werden nur bekannte Standard- oder Aktenplanwerte ausgegeben; unbekannte Werte werden gezählt. Redirect-URIs werden ausschließlich als Anzahl je Schema-/Localhost-Klasse erfasst. Der Providerfehlertext selbst sowie Clientname, URLs, Body, Cookies, Tokens und sonstiger Freitext gelangen nicht in Logs.

Refresh-Tokens bleiben deaktiviert. Die Konfiguration wird erst geändert, wenn eine echte ChatGPT-DCR-Anfrage einen Refresh-Grant nachweist. Eine Aktivierung erfordert außerdem den getesteten vollständigen Ablauf einschließlich PKCE, Rotation, Wiederverwendungserkennung, Ablauf, Widerruf, gesperrtem Benutzer und unveränderter Ressourcengrenze.

## Folgen

- Nach einem echten erneuten Installationsversuch zeigen Produktionslogs das abgelehnte Feld und die bekannten angeforderten OAuth-Werte ohne Client-Rohdaten.
- Ein synthetischer DCR-Test ersetzt keine erfolgreiche Installation über die ChatGPT-Oberfläche.
- Issue #29 bleibt offen, bis die konkrete ChatGPT-DCR-Anfrage eingeordnet und die Installation einschließlich MCP-Werkzeugaufrufen bestätigt ist.
