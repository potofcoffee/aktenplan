# MCP und OAuth

## Endpunkte

Der MCP-Server nutzt das offizielle TypeScript-SDK und Streamable HTTP unter `POST /mcp`. Die geschützte Resource ist `${APP_URL}/mcp`; das Resource Metadata Document liegt unter `/.well-known/oauth-protected-resource/mcp`. OAuth-Metadaten werden unter `/.well-known/oauth-authorization-server` veröffentlicht. Die Authorization-, Token- und Dynamic-Client-Registration-Endpunkte liegen unter `/oauth/authorize`, `/oauth/token` und `/oauth/register`.

OAuth verwendet Authorization Code mit PKCE (`S256`) und den Scope `aktenplan.read`. Der Browserprozess führt über den MCP-Client zur Passkey-Anmeldung und zu einer ausdrücklichen Freigabe. Tokens werden gegen Gültigkeit, Resource/Audience, Freigabe und Benutzerstatus geprüft. Widerrufene Benutzer und Freigaben erhalten keinen MCP-Zugriff. Fachliche Tools sind ausschließlich lesend.

## Verfügbare Tools

- `search_aktenplan`: fehlertolerante Volltext- und Aktenzeichensuche.
- `get_aktenzeichen`: Detailinformationen zu einem vorhandenen Aktenzeichen.
- `list_children`: unmittelbar untergeordnete Einträge.
- `get_ancestors`: übergeordnete Einträge.
- `search_stichwortverzeichnis`: Treffer im vollständigen Stichwortregister.
- `suggest_aktenzeichen`: Vorschläge ausschließlich aus dem aktiven Datenbestand.
- `get_aktenplan_info`: Datenstand, Commit und Umfang.

Bei aktivierter Ablage-Orchestrierung (`ABLAGE_ENABLED=true`) kommen drei ebenfalls lesende Werkzeuge hinzu: `liste_auftraege` (Statusübersicht), `auftrag_details` (Auftrag, Fortschritt, Kosten und geplante Aktionen) und `auftrag_protokoll` (Audit-Log). Sie geben keine Inhalte, Namen oder Zugangsdaten zurück.

Bei zusätzlicher Aktivierung von `ABLAGE_MCP_SCHREIBEN=true` steht der zweite Endpunkt `/mcp/verwaltung` mit dem eigenen Scope `aktenplan.verwalten` bereit. Er bietet `auftrag_anlegen`, `auftrag_pausieren`, `auftrag_fortsetzen` und `auftrag_abbrechen`. Der Scope muss ausdrücklich erteilt werden; ein Token mit nur `aktenplan.read` erhält keinen Zugriff auf den Schreibendpunkt. Auch dort ist der Trockenlauf voreingestellt und eine Freigabe für Zielsystemänderungen setzt Administratorrecht voraus. Die Identität stammt aus dem OAuth-Token, nicht aus Werkzeugparametern.

Die Werkzeuge lesen denselben atomar aktivierten Snapshot wie die Weboberfläche und Exporte. Es gibt keinen anonymen MCP-Zugriff.

## Clientregistrierung und Verwendung

MCP-Clients sollen den Streamable-HTTP-Endpunkt `${APP_URL}/mcp` als Resource verwenden und OAuth-Metadaten automatisch entdecken. Dynamic Client Registration ist aktiviert. Für die Verwendung wird eine erreichbare HTTPS-Instanz mit gültigem Zertifikat benötigt; `localhost` ist nur für lokale Entwicklung vorgesehen. Client ID Metadata Documents (CIMD) sind deaktiviert: Eine synchrone Hostnamenprüfung kann DNS-Rebinding und Ziele auf privaten IP-Adressen nicht zuverlässig ausschließen. Der Dynamic-Client-Registration-Endpunkt bleibt verfügbar.

Beim ersten Zugriff meldet sich die Person mit einem registrierten Passkey an und bestätigt die angefragte Leseberechtigung. Erteilte Freigaben lassen sich unter `/konto` einzeln widerrufen. Administration kann mit `./aktenplan users --revoke USER-ID` alle Freigaben und Sitzungen eines Kontos sperren. OAuth-Freigaben werden persistent in der Betriebsdatenbank gespeichert; der MCP-Zugriff prüft den Widerruf bei jedem Aufruf.

## Verifikation und externe Tests

`./aktenplan e2e` baut eine isolierte HTTPS-Testumgebung mit synthetischen Konten, YAML-Fixtures und Chromium-Virtual-Authenticator. Die Browserprüfungen decken Passkey-Einladung und Anmeldung, mehrere Credentials, Discovery, Resource Metadata, Registrierung, Consent, PKCE, MCP-Aufruf und Widerruf ab. Der zusammenhängende Passkey-OAuth-Lauf erreicht derzeit die Consent-Seite, aber nach der Freigabe nicht den registrierten Callback. Deshalb sind Tokenaustausch, MCP-Aufruf und Widerruf in diesem vollständigen Browserlauf noch nicht bestätigt. Der Fehler ist in `test/e2e/passkey-oauth.spec.ts` reproduzierbar.

Die Interoperabilität mit gehosteten ChatGPT- und Codex-Clients wurde nicht extern verifiziert. Diese Integrationstests bleiben bis zu einem erreichbaren bereitgestellten HTTPS-Endpunkt offen.
