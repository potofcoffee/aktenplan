# ADR 0019: Datensparsame DCR-Fehlerdiagnose

- Status: Diagnoseentscheidung angenommen; Refresh-Token-Teil durch ADR 0020 abgelöst
- Datum: 2026-12-18
- Bezug: GitHub-Issue #29, ADR 0002

## Kontext

Der OAuth-Provider `oidc-provider` 9.16.1 lehnt einige DCR-Metadatenkombinationen ab. Die bisherige Produktionsdiagnose enthielt nur den OAuth-Fehlercode. Daraus ließ sich das abgelehnte Feld nicht bestimmen. Eine Protokollierung kompletter Client-Metadaten wäre wegen Clientnamen, Redirect-URLs und möglicher vertraulicher Inhalte nicht vertretbar.

Die echte DCR-Anfrage aus der ChatGPT-Oberfläche stand bei dieser Entscheidung noch nicht zur Verfügung. Nach Deployment der Diagnose wurde in Issue #29 der echte Request mit `grant_types` `authorization_code` und `refresh_token`, `token_endpoint_auth_method` `none` sowie ohne DCR-Scope bestätigt. Die daraus folgende Refresh-Policy ist in ADR 0020 festgelegt.

## Entscheidung

Bei DCR-Ablehnungen werden der Providerfehler auf eine feste Fehlerklasse und ein allowlist-basiertes Metadatenfeld abgebildet. Für Grant-Typen, Response-Typen, Token-Endpunkt-Authentifizierung und Scopes werden nur bekannte Standard- oder Aktenplanwerte ausgegeben; unbekannte Werte werden gezählt. Redirect-URIs werden ausschließlich als Anzahl je Schema-/Localhost-Klasse erfasst. Der Providerfehlertext selbst sowie Clientname, URLs, Body, Cookies, Tokens und sonstiger Freitext gelangen nicht in Logs.

Die Diagnose bleibt aktiv und unverändert. Die anfängliche Ablehnung von Refresh-Tokens wurde nach dem Live-Nachweis durch die in ADR 0020 beschriebene begrenzte Provider-Policy ersetzt.

## Folgen

- Nach einem echten erneuten Installationsversuch zeigen Produktionslogs das abgelehnte Feld und die bekannten angeforderten OAuth-Werte ohne Client-Rohdaten.
- Ein synthetischer DCR-Test ersetzt keine erfolgreiche Installation über die ChatGPT-Oberfläche.
- Issue #29 bleibt offen, bis die konkrete ChatGPT-DCR-Anfrage eingeordnet und die Installation einschließlich MCP-Werkzeugaufrufen bestätigt ist.
