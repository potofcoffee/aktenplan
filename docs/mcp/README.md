# MCP und OAuth

## Endpunkte

Der MCP-Server nutzt das offizielle TypeScript-SDK und Streamable HTTP. Die gemeinsame Connector-URL für alle Fachbereiche ist `${APP_URL}/mcp`:

| Endpunkt                          | RFC-8707-Ressource           | Scope                   | Zweck                                                                  |
| --------------------------------- | ---------------------------- | ----------------------- | ---------------------------------------------------------------------- |
| `POST ${APP_URL}/mcp`             | `${APP_URL}/mcp`             | `aktenplan.read`        | Aktenplan- und Auftragslese-Werkzeuge                                  |
| `POST ${APP_URL}/mcp`             | `${APP_URL}/mcp`             | `aktenplan.verwalten`   | Ablageverwaltung (nur mit `ABLAGE_ENABLED` und `ABLAGE_MCP_SCHREIBEN`) |
| `POST ${APP_URL}/mcp`             | `${APP_URL}/mcp`             | `aktenplan.lernzentrum` | Lernzentrum bearbeiten (mit Bearbeiter- oder Adminrolle)               |
| `POST ${APP_URL}/mcp/verwaltung`  | `${APP_URL}/mcp`             | `aktenplan.verwalten`   | Übergangsadapter für bestehende Clients                                |
| `POST ${APP_URL}/mcp/lernzentrum` | `${APP_URL}/mcp/lernzentrum` | `aktenplan.lernzentrum` | Übergangsadapter für bestehende Lernzentrum-Freigaben                  |

`/.well-known/oauth-protected-resource/mcp` veröffentlicht die kanonische Ressource und alle drei möglichen Fachscopes. Die alten Metadatenpfade für Lernzentrum und Verwaltung bleiben für bereits installierte Clients verfügbar. OAuth-Metadaten liegen unter `/.well-known/oauth-authorization-server`; Authorization-, Token- und Dynamic-Client-Registration-Endpunkte liegen unter `/oauth/authorize`, `/oauth/token` und `/oauth/register`.

Die 401-Challenge des kanonischen `/mcp` schlägt zentral aus den aktivierten Funktionsbereichen alle dort sinnvollen Scopes vor: `aktenplan.read` immer, `aktenplan.verwalten` bei `ABLAGE_ENABLED` und `ABLAGE_MCP_SCHREIBEN`, `aktenplan.lernzentrum` bei `CLASSIFIER_LEARNING_ENABLED`. Sowohl die Challenge bei fehlendem als auch die bei ungültigem Token verwendet diesen Wert, damit Clients alle gewünschten Fachbereiche in einer Autorisierungsanfrage anfordern können. Die beiden Legacy-Adapter behalten ihre enge, unveränderte Scope-Anfrage. Der Vorschlag ist keine Mindestanforderung und erteilt keine Rechte: Teilfreigaben, Consent, Rollen und Feature-Flags bleiben maßgeblich.

OAuth verwendet Authorization Code mit PKCE (`S256`). Der Authorization Server nimmt bei RFC-7591 Dynamic Client Registration alle drei bekannten Fachscopes als Client-Metadaten an und weist unbekannte Scopes zurück. Registrierung erteilt keine Berechtigung. Für `/mcp` dürfen beliebige explizite Kombinationen aus `aktenplan.read`, `aktenplan.verwalten` und `aktenplan.lernzentrum` angefordert werden; keine Berechtigung wird aus einer anderen abgeleitet. Mehrfachressourcen, unbekannte Scopes und Scope-Ressourcen-Kreuzungen werden abgelehnt. Die lokal gespeicherte Freigabe hält Scopes pro Ressource getrennt. Alte Lernzentrum-Freigaben mit Audience `${APP_URL}/mcp/lernzentrum` bleiben auf den Übergangsadapter begrenzt und erhalten dadurch keine Rechte auf `/mcp`.

Der Authorization Server unterstützt Authorization Code und Refresh-Token für Public Clients (`token_endpoint_auth_method: none`). Die DCR darf `scope` auslassen; das erteilt keine Berechtigung. Ein Refresh-Token wird erst nach erfolgreichem Authorization-Code-Austausch ausgegeben, wenn der Client den `refresh_token`-Grant registriert hat und die erteilte Autorisierung mindestens einen Scope für genau eine bekannte MCP-Ressource enthält. `offline_access` ist dafür weder in den Client-Metadaten noch im Autorisierungs-Scope erforderlich. Es werden keine Fachscopes ergänzt.

`oidc-provider` begrenzt Refresh-Tokens auf 14 Tage. Die Token-Kette behält ihre ursprüngliche Ablaufzeit; jeder Refresh rotiert das Token. Wiederverwendung eines verbrauchten Tokens widerruft die gesamte Kette. Scopes und Ressource eines Refresh bleiben an die ursprüngliche Autorisierung gebunden; zusätzliche Scopes oder eine andere Ressource werden abgelehnt. Die Kontoprüfung läuft bei jedem Refresh erneut. Ein gesperrtes Konto oder eine widerrufene Freigabe kann keine neuen Tokens erhalten. Freigabewiderruf, Cliententfernung und Benutzerdeaktivierung löschen Provider-Grant sowie zugehörige Access- und Refresh-Tokens.

DCR-Ablehnungen erfassen einen festen Fehlergrund und das betroffene Metadatenfeld; zulässige Grant-, Response-, Authentifizierungs- und Scope-Werte werden ausschließlich über festgelegte OAuth-Wertelisten klassifiziert. Redirect-URIs werden nur nach Anzahl und Schema-/Localhost-Klasse gezählt. Unbekannte Werte erscheinen nur als Zähler. Clientnamen, vollständige URLs, Request-Bodies, Freitext, Cookies und Tokens werden nicht protokolliert.

Tokens werden bei **jedem** Aufruf gegen Gültigkeit, Ablauf, Audience, Ressource, aktive Freigabe und Benutzerstatus geprüft. Zusätzlich wird dieselbe Admin-/Bearbeiterberechtigung wie in der Weboberfläche (`CLASSIFIER_LEARNING_EDITORS` oder Adminrolle) erneut geprüft. Widerrufene Benutzer und Freigaben, falsche Audience und deaktiviertes Lernen (`CLASSIFIER_LEARNING_ENABLED=false`) scheitern sicher. Am kanonischen `/mcp` blendet ein Lernzentrum-Scope ohne passende Rolle nur die Lernwerkzeuge aus; die übrigen freigegebenen Fachbereiche bleiben nutzbar. Der Legacy-Adapter `/mcp/lernzentrum` verweigert weiterhin mit HTTP 403, wenn die Bearbeiter- oder Adminrolle fehlt. Es gibt keinen anonymen MCP-Zugriff.

## Transport, Werkzeugmetadaten und Diagnose

Die drei HTTP-Routen verwenden einen gemeinsamen Antwortadapter. Er führt Fastifys bereits gesetzte Header (einschließlich Security-Header) mit den MCP-Response-Headern zusammen, übernimmt mehrfache `Set-Cookie`-Header und schreibt Status und Header gemeinsam über die rohe Node-Response. Streaming beachtet Backpressure und Client-Abbruch; `202`/`204`/`304` werden ohne Body und bei `204`/`304` ohne Content-Type/Content-Length gesendet. Das offizielle Paket `@modelcontextprotocol/fastify` 2.0.1 bietet dafür keinen Response-Adapter; der gemeinsame Adapter folgt dem offiziellen `toNodeHandler()` aus `@modelcontextprotocol/node`. Vor der Korrektur gingen bei `reply.hijack()` Content-Type und Security-Header verloren, obwohl HTTP 200/202 und SSE-Body ankamen. Nach der Korrektur liefern die Routen `text/event-stream` bzw. `application/json`, `X-Content-Type-Options: nosniff` und die übrigen Fastify-/Helmet-Header.

Jedes Werkzeug deklariert in seinem tatsächlichen `tools/list`-Eintrag den exakt erforderlichen Scope:

```json
{
  "_meta": {
    "securitySchemes": [{ "type": "oauth2", "scopes": ["aktenplan.read"] }]
  }
}
```

Lesende Werkzeuge tragen `aktenplan.read`, Verwaltungswerkzeuge `aktenplan.verwalten`, Lernzentrumswerkzeuge `aktenplan.lernzentrum`. Diese Angabe ist eine Client-Metadatenhilfe; die Serverprüfung von Token, Audience, Scope, Grant, Rolle, Feature-Flags und Widerruf bleibt unverändert verpflichtend.

Die MCP-HTTP-Diagnose protokolliert zusätzlich zum bisherigen Request-/Statusrahmen ausschließlich allowlist-basierte strukturelle Felder: `jsonRpcMethod` (`initialize`, `notifications/initialized`, `tools/list`, `tools/call` oder `unknown`), `negotiatedProtocolVersion`, `allowedScopes`, `toolCount`, `responseContentType`, `jsonRpcResult` (`result`, `error`, `none`) und `jsonRpcErrorCode` (standardisierter numerischer Code). Die Beobachtung der Antwortstruktur erfolgt beim Ausliefern, ohne den Stream zusätzlich zu konsumieren. Bodies, Toolargumente und -resultate, Namen privater Akten, Tokens, Cookies, Querstrings, Account-IDs und Fehlermeldungstexte werden nicht protokolliert.

## OAuth-Einrichtung

1. Den MCP-Client auf `${APP_URL}/mcp` konfigurieren; er entdeckt Authorization Server und Protected Resource automatisch. Der Client registriert die benötigten Fachscopes über Dynamic Client Registration; `openid` muss im registrierten Client-Scope nicht angegeben werden. Client ID Metadata Documents bleiben gemäß ADR 0002 deaktiviert.
2. Beim ersten Zugriff meldet sich die Person mit einem registrierten Passkey an. Der Consent-Dialog nennt jede angeforderte Fachberechtigung ausdrücklich und erklärt ihre Wirkung.
3. Die Freigabe wird persistent in der Betriebsdatenbank gespeichert. Sie lässt sich unter `/konto` einzeln widerrufen; Administration kann mit `./aktenplan users --revoke USER-ID` alle Freigaben und Sitzungen eines Kontos sperren.
4. Der Client kann alle gewünschten Scopes in einer Autorisierungsanfrage für `${APP_URL}/mcp` kombinieren; die Challenge schlägt alle aktivierten Fachscopes vor. Werkzeuggruppen erscheinen nur für ausdrücklich freigegebene Scopes; das Lernzentrum erfordert zusätzlich die Bearbeiter- oder Adminrolle, ohne die übrigen freigegebenen Fachbereiche zu blockieren. Soll eine bestehende Verbindung nachträglich weitere Fachbereiche erhalten, ist eine neue Autorisierung mit den gewünschten Scopes erforderlich.

## Werkzeuge des Lernzentrums

Alle Werkzeuge arbeiten auf demselben atomar aktivierten YAML-Snapshot wie die Weboberfläche. Antworten sind JSON-Textblöcke mit `ok: true` bzw. `ok: false` und einem strukturierten `fehler`-Objekt (`code`, `nachricht`, Zusatzdetails). Fachfehler enthalten keine Stacktraces, Belegtexte oder Geheimnisse.

- `lernvorschlaege_auflisten` – stabile Pagination (`offset`, `limit`), `gesamt`, Filter für `status`, `art`, `ziel` und `konflikt`. Jeder Eintrag enthält ID, Bearbeitungsstand, Konfliktflag, Belegzahlen, Snapshot-Commit und `version`.
- `lernvorschlag_details` – Begriff, Ziel mit Titel und YAML-Pfad, vollständige Alternativen, bestehende Stichwortzuordnungen, fachliche Hinweise, qualifizierte unabhängige Belege je Ziel, Konfliktgrund, erlaubte Aktionen, Freigabehindernisse, Snapshot und `version`. Fehlende oder unzureichende Belege werden ausdrücklich gekennzeichnet. Es werden nur validierte Dokumentreferenzen und Zählungen ausgegeben; keine OCR-Volltexte, HMAC-Werte oder personenbezogenen Inhalte.
- `lernvorschlag_bearbeiten` – zulässige Korrektur von `begriff` und/oder `ziel` mit Begründung und `erwarteteVersion`. Begriff und Ziel werden erneut geprüft; eine Zielkorrektur innerhalb eines Konflikts durchläuft dieselbe Konfliktprüfung wie `lernkonflikt_aufloesen`.
- `lernvorschlaege_entscheiden` – `ablehnen`, `ignorieren` oder `wiedereroeffnen` mit Begründung, einzeln oder atomar für explizite IDs. Nur der lokale Bearbeitungsstand ändert sich; kein Git-Commit.
- `lernkonflikt_aufloesen` – `id`, `ziel`, `begruendung`, `erwarteteVersion`. Antwort enthält gewähltes Ziel, betroffene IDs, neuen Status, verbleibende Alternativen, bereits veröffentlichte Zuordnungen, Freigabefähigkeit und nächsten Schritt. **Die Entscheidung erzeugt keinen Commit.** Bei fehlenden Belegen bleibt der Konflikt offen und die Antwort enthält eine konkrete Rückfrage an den Nutzer. Es wird keine Wahl allein nach Häufigkeit getroffen; Ablehnen und dauerhaftes Ignorieren bleiben explizite Alternativen.
- `lernvorschlaege_vorschau` – konkrete Änderungen und Blocker für explizit ausgewählte IDs, ohne jede Schreibwirkung.
- `lernvorschlaege_uebernehmen` – veröffentlicht freigabefähige Stichwörter explizit ausgewählter IDs über den bestehenden Publisher in genau einem Commit. Antwort enthält Commit-SHA, Status je ID, lokale Entscheidungen, Git-Veröffentlichung, aktiven Snapshot und Synchronisationsstand. Wiederholungen erzeugen keinen zweiten Commit.

Freigaberegeln, Konfliktprüfung und Berechtigung werden mit der Weboberfläche geteilt (`src/learning/service.ts`); es gibt keine zweite Implementierung und keinen direkten YAML-Schreibzugriff durch den Client. Die Weboberfläche zeigt dieselben Entscheidungen und Commits.

## Beispielablauf mit Konfliktentscheidung

Angenommen, ein Stichwort wurde für `A11` und `A11.1` beobachtet. Der Assistent arbeitet den Auftrag „Arbeite das Lernzentrum durch" vollständig über MCP ab:

1. `lernvorschlaege_auflisten` mit `{"konflikt": true}` – offene Konflikte finden und `version` merken.
2. `lernvorschlag_details` – Alternativen samt Titel/Pfad, Belege je Ziel und Freigabehindernisse lesen.
3. `lernkonflikt_aufloesen` mit `{"id": "<ID>", "ziel": "A11.1", "begruendung": "...", "erwarteteVersion": "<Version>"}` – das alternative Ziel fachlich bestätigen. Bei unzureichenden Belegen stattdessen die Rückfrage an den Nutzer weitergeben und den Konflikt offen lassen.
4. `lernvorschlag_details` erneut aufrufen – neuer Status, neue Version, Freigabefähigkeit prüfen.
5. `lernvorschlaege_vorschau` mit dem entschiedenen und einem zweiten freigabefähigen Stichwort – Änderungen und Blocker prüfen.
6. `lernvorschlaege_uebernehmen` mit denselben IDs – genau ein Commit, Status je ID und Synchronisationsstand auslesen.
7. In der Weboberfläche `/lernzentrum` prüfen; nach dem signierten Push-Webhook erscheint der Commit auch im aktiven Snapshot. Der Commit-SHA und der Snapshot-Commit sind bewusst verschiedene Werte.

Parallele Änderungen in der UI, ein neuer Konflikt oder ein Snapshotwechsel ändern die `version`. Mutationen mit veralteter `erwarteteVersion` werden mit `code: "VERALTET"` und der aktuellen Version zurückgewiesen; der Client muss erneut lesen. Jede Änderung ist mit OAuth-Konto, Zeitpunkt, Begründung, Vorher/Nachher und gegebenenfalls Commit in `learning_audit` nachvollziehbar.

## Fehlerbehandlung

| Situation                                  | Antwort                                                                                                                       |
| ------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------- |
| Authorization-Header fehlt                 | HTTP 401 mit passender `resource_metadata`- und `scope`-Challenge (alle aktivierten Fachscopes), ohne OAuth-Fehlercode        |
| Token ungültig, falsche Audience/Ressource | HTTP 401 (`invalid_token`), Challenge nennt ebenfalls alle aktivierten Fachscopes                                             |
| Scope fehlt oder passt nicht zur Ressource | HTTP 403 (`insufficient_scope`) bzw. HTTP 401 bei falsch ausgestelltem Ressourcentoken                                        |
| Widerrufene Freigabe / gesperrter Benutzer | HTTP 401 (`invalid_token`)                                                                                                    |
| Keine Admin-/Bearbeiterrolle               | Kanonisches `/mcp`: Lernwerkzeuge ausgeblendet, übrige Werkzeuge nutzbar; Legacy-`/mcp/lernzentrum`: HTTP 403                 |
| Lernen deaktiviert                         | HTTP 404                                                                                                                      |
| Kein geladener Snapshot                    | HTTP 503                                                                                                                      |
| Fachlicher Fehler                          | `ok: false`, `fehler.code` (z. B. `VERALTET`, `ZIEL_UNBEKANNT`, `UNZUREICHENDE_BELEGE`, `NICHT_FREIGABEFAEHIG`, `GIT_FEHLER`) |
| Git-Fehler / paralleler Push               | Vorschläge bleiben offen; kein Datenverlust, erneuter Versuch nach dem Lesen                                                  |

## Weitere Werkzeuge und Verifikation

Die sieben lesenden Basiswerkzeuge (`search_aktenplan`, `get_aktenzeichen`, `list_children`, `get_ancestors`, `search_stichwortverzeichnis`, `suggest_aktenzeichen`, `get_aktenplan_info`) erscheinen mit `aktenplan.read`. Bei aktivierter Ablage-Orchestrierung kommen dann `liste_auftraege`, `auftrag_details` und `auftrag_protokoll` hinzu. `aktenplan.verwalten` blendet `auftrag_anlegen`, `auftrag_pausieren`, `auftrag_fortsetzen` und `auftrag_abbrechen` ein; Trockenlauf ist voreingestellt, Freigaben setzen Administratorrecht voraus. `aktenplan.lernzentrum` blendet die sieben Lernzentrum-Werkzeuge ein, wenn zusätzlich die Bearbeiter- oder Adminrolle vorliegt. Die Identität stammt immer aus dem OAuth-Token, nie aus Werkzeugparametern. Die alten Pfade `/mcp/verwaltung` und `/mcp/lernzentrum` bleiben zeitlich begrenzte Adapter mit ihrer bisherigen Audience- und Scope-Prüfung.

`./aktenplan check` prüft Format, Lint, Typen, alle Tests und den Build. Die Integrationstests unter `test/mcp/learning-http.test.ts` rufen den Lernzentrum-Endpunkt mit echten JSON-RPC-/MCP-Nachrichten auf und decken vollständigen Ablauf, Scope-, Rollen-, Widerruf-, Audience-, Deaktivierungs- und Datenschutzfälle ab. Insbesondere prüfen sie die kanonische Scope-Anfrage bei fehlendem und ungültigem Token für alle aktivierten bzw. deaktivierten Fachbereiche sowie dass ein Lernzentrum-Scope ohne Rolle die lesenden Werkzeuge nicht blockiert. `test/mcp/http-transport.test.ts` nutzt echte HTTP-Sockets und den offiziellen `@modelcontextprotocol/client` für den vollständigen `initialize`-/`notifications/initialized`-/`tools/list`-/`tools/call`-Lebenszyklus, prüft Netzwerk-Header und Security-Header, ausgehandelte Protokollversionen (2025-03-26, 2025-06-18, 2025-11-25), vollständige Werkzeugstruktur samt `_meta.securitySchemes`, Scope-/Rollen-/Flag-Matrix, alle drei Werkzeuggruppen, Teilmengen, Widerruf und fehlende Authentifizierung, Legacy-Adapter, datensparsame Diagnosen sowie 202/204-Antworten ohne Body. `./aktenplan e2e` prüft DCR-Scope-Validierung, ChatGPTs Public-Client-Metadaten ohne `scope`, Authorization Code, PKCE, Passkey, Consent, Refresh-Rotation, Scope-/Ressourcen-Eskalation, Token-Wiederverwendung, Widerruf und echte MCP-Client-Aufrufe (`tools/list`, `tools/call` für Lesen, Verwaltung und Lernzentrum) in einer isolierten HTTPS-Testumgebung mit Virtual Authenticator. Die exakte ChatGPT-Installation eines externen Kontos kann nur im ChatGPT-Client selbst bestätigt werden.

Für eine administrative Bereinigung dynamisch registrierter Clients kann `./aktenplan prod oauth-client-remove SSH-Ziel CLIENT-ID` verwendet werden. Die Clientkennung wird nur als Argument übertragen und nicht ausgegeben; vorhandene Freigaben werden widerrufen. Für den fest benannten Testlauf von Issue #27 entfernt `./aktenplan prod oauth-diagnostics-cleanup SSH-Ziel` alle Clients mit dem Namen `Issue 27 Live Diagnostic`, ohne Kennungen auszugeben. Die Live-Matrix nach dem Deployment bestätigte HTTP 201 ohne Scope und mit jedem der drei Fachscopes sowie HTTP 400 für einen unbekannten Scope; alle vier erfolgreich erstellten Diagnoseclients wurden entfernt.
