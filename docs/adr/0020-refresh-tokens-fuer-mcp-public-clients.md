# ADR 0020: Begrenzte Refresh-Tokens für MCP-Public-Clients

- Status: angenommen
- Datum: 2026-12-18
- Bezug: GitHub-Issue #29, ADR 0002, ADR 0019

## Kontext

Der echte ChatGPT-Installationsversuch nach Deployment der DCR-Diagnose zeigte diese registrierten Werte: `authorization_code` und `refresh_token`, `token_endpoint_auth_method: none`, `response_types: [code]`, ein HTTPS-Callback und kein DCR-`scope`. Damit ist belegt, dass ChatGPT einen Refresh-Grant verlangt. Der `oidc-provider` 9.16.1 lehnt den Grant standardmäßig ab, wenn nicht zusätzlich `offline_access` beantragt wurde.

Eine Clientregistrierung ist keine Zustimmung zu Fachberechtigungen. Die tatsächlichen MCP-Scopes und die Ressource entstehen erst im Authorization Code Flow mit Passkey und ausdrücklichem Consent.

## Entscheidung

- Discovery bewirbt `authorization_code` und `refresh_token`; unterstützt wird ausschließlich Token-Endpunkt-Authentifizierung `none`. PKCE `S256` bleibt für jede Autorisierung erforderlich.
- Die Provider-Policy stellt ein Refresh-Token nur für einen registrierten Refresh-Grant, einen Public Client mit Authentifizierungsmethode `none` sowie nach erfolgreichem Consent für mindestens einen Scope der tatsächlich angeforderten bekannten MCP-Ressource aus. Client-Metadaten ohne `scope` bleiben zulässig und gewähren keine Scope-Rechte.
- Die Provider-Prüfung bei jedem Refresh lädt das Konto erneut und weist gesperrte Benutzer zurück. Refresh-Scopes dürfen nur Teilmenge des ursprünglichen Tokens sein. Die Resource-Indicator-Prüfung bindet das neue Access-Token an die ursprüngliche Ressource.
- Es wird weder `offline_access` ergänzt noch ein Fachscope implizit erteilt. Refresh-Tokens laufen nach 14 Tagen ab. Provider-Rotation ist erzwungen; Wiederverwendung eines verbrauchten Tokens widerruft die gesamte Token-Kette.
- Ein Widerruf in `/konto`, die administrative Benutzerdeaktivierung und die Cliententfernung entfernen neben dem lokalen Berechtigungsdatensatz auch den Provider-Grant und alle zugehörigen Tokens. Eine erneute Freigabe erfordert einen neuen Authorization Code Flow und erneuten Consent.
- DCR bleibt auf bekannte Scopes, Ressourcen und HTTPS-Redirect-URIs beschränkt. CIMD und implizite sowie Client-Credentials-Grants bleiben deaktiviert.

## Folgen

- Die echte ChatGPT-DCR-Kombination ohne DCR-`scope` wird akzeptiert; das eigentliche Authorization- und Consent-Verfahren bleibt unverändert maßgeblich.
- Tests prüfen DCR ohne Scope, Token-Ausgabe nur nach Consent, Rotation, Replay-Widerruf, Scope-/Ressourcen-Eskalation, MCP-`tools/list` und `tools/call`, Grant-Widerruf und Kontosperre.
- Eine erfolgreiche Neuinstallation über die echte ChatGPT-Oberfläche bleibt nach Deployment zu bestätigen; Issue #29 bleibt bis dahin offen.
