# ADR 0018: Ein MCP-Endpunkt mit expliziten Fachscopes

- Status: angenommen
- Datum: 2026-12-18
- Bezug: GitHub-Issue #28 und #29 (Scope-Korrektur), ADR 0002, ADR 0008, ADR 0017, ADR 0020

## Kontext

Die getrennten MCP-Ressourcen verhinderten, dass ChatGPT alle Funktionsbereiche über eine Installation erreichen konnte. Gleichzeitig traf Fastifys Content-Type-Parser bei Anfragen ohne Bearer-Header vor dem MCP-Handler die Entscheidung und konnte dadurch eine 415-Antwort statt der erforderlichen OAuth-Challenge erzeugen.

## Entscheidung

Neue MCP-Verbindungen verwenden ausschließlich `${APP_URL}/mcp` als Endpunkt und RFC-8707-Ressource. Die Scopes `aktenplan.read`, `aktenplan.verwalten` und `aktenplan.lernzentrum` sind unabhängig und dürfen explizit einzeln oder kombiniert angefordert werden. Consent, lokale Ressourcenzuordnung und Access-Token prüfen die erteilten Scopes; keiner der Scopes impliziert einen anderen.

Die kanonische `/mcp`-Werkzeugliste wird je Anfrage anhand der Token-Scopes, aktivierter Funktionen und Rolle zusammengestellt. Lernzentrum-Aufrufe erfordern zusätzlich eine aktive Bearbeiter- oder Adminberechtigung. Ablage-Freigaben verlangen weiterhin Administratorrecht. Die Berechtigungen werden bei jedem Aufruf geprüft.

Die Pfade `/mcp/verwaltung` und `/mcp/lernzentrum` bleiben befristete Übergangsadapter. Der Verwaltungsadapter behält die Ressource `${APP_URL}/mcp`; der Lernzentrumadapter akzeptiert nur die bisherige Ressource `${APP_URL}/mcp/lernzentrum` und die dazugehörige bestehende Freigabe. Alte Grants werden nicht in kanonische `/mcp`-Grants umgeschrieben. Neue Discovery bewirbt nur die gemeinsame Ressource.

Ein Fastify-`onRequest`-Hook beantwortet Anfragen an bekannte MCP-Pfade ohne Authorization-Header mit einer 401-Challenge vor dem Body-Parser. Requests mit Token durchlaufen weiterhin den strikten JSON-Parser. Der globale Parser und der rohe GitHub-Webhook-Body bleiben unverändert.

MCP-HTTP-Diagnosen protokollieren nur serverseitige Request-ID, Methode, Pfad ohne Query, begrenzte Werte für Content-Type, Accept und MCP-Protokollversion, Status, Fehlercode und Phase. Autorisierungsdaten, Cookies, Querywerte und Bodies werden ausgeschlossen. Issue #30 ergänzt gemäß ADR 0021 allowlist-basierte JSON-RPC-Methoden, ausgehandelten Protokollstand, wirksame Fachbereiche, Werkzeuganzahl, Antwort-Content-Type sowie strukturelles JSON-RPC-Ergebnis und Fehlercode. CIMD bleibt gemäß ADR 0002 deaktiviert. RFC 9207 wird nur beworben, wenn Integrationstests `iss` in erfolgreichen und fehlerhaften Autorisierungsantworten belegen.

## Änderung vom 18.12.2026 (Issue #29, Scope-Korrektur)

Die reale ChatGPT-Installation nach dem Refresh-Fix war zwar erfolgreich, fragte aber nur `aktenplan.read` an. Ursache war die kanonische 401-Challenge, die ausschließlich diesen Wert bewarb; der Client priorisiert den Challenge-Scope vor der Resource-Metadata. Die Challenge von `/mcp` nennt jetzt zentral aus den aktivierten Funktionsbereichen abgeleitet alle dort sinnvollen Scopes: `aktenplan.read` immer, `aktenplan.verwalten` bei `ABLAGE_ENABLED` und `ABLAGE_MCP_SCHREIBEN`, `aktenplan.lernzentrum` bei `CLASSIFIER_LEARNING_ENABLED`. Beide kanonischen Challenge-Pfade (fehlender und ungültiger Token) verwenden denselben Wert. Die Legacy-Adapter `/mcp/verwaltung` und `/mcp/lernzentrum` behalten ihre enge, unveränderte Scope-Anfrage.

Die angefragten Scopes sind ausdrücklich **keine erforderlichen Mindestscopes und keine automatisch erteilten Rechte**. Teilfreigaben, expliziter Consent, Feature-Flags, getrennte Rollen, Refresh ohne Scope-Eskalation (ADR 0020), Audience und Widerruf bleiben unverändert maßgeblich. Der Consent zeigt alle tatsächlich angeforderten Fachbereiche; die Werkzeugliste wird weiterhin nur aus den tatsächlich erteilten Token-Scopes gebildet.

Ein Token, der zusätzlich `aktenplan.lernzentrum` enthält, sperrt am kanonischen `/mcp` nicht mehr die übrigen zulässigen Fachbereiche, wenn die Person keine Lernzentrumrolle hat. Stattdessen werden nur die Lernwerkzeuge ausgeblendet; lesende und verwaltende Werkzeuge bleiben nutzbar. Der strikte Rollencheck des Legacy-Adapters `/mcp/lernzentrum` (HTTP 403 ohne Bearbeiter- oder Adminrolle) bleibt bestehen.

## Folgen

- Eine Installation unter `${APP_URL}/mcp` kann alle explizit freigegebenen und für die Rolle verfügbaren Werkzeuge zeigen.
- Clients müssen bestehende Lernzentrum-Verbindungen schrittweise auf die gemeinsame Ressource umstellen; bestehende Tokens behalten bis zum Widerruf ihre bisherige enge Audience.
- Scope-Kombinationen und Negativfälle müssen durch OAuth-/PKCE-Integrationstests abgedeckt sein.
- Die exakte ChatGPT-Installation muss zusätzlich über die ChatGPT-Oberfläche geprüft werden; automatisierte OAuth- und MCP-Tests ersetzen diese Anbieterprüfung nicht.
