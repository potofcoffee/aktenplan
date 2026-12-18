# ADR 0017: Bearbeitung des Lernzentrums über MCP

- Status: durch ADR 0018 abgelöst; Übergangspfad bleibt befristet unterstützt
- Datum: 2026-12-18
- Bezug: GitHub-Issue #26, ADR 0007, ADR 0008

## Kontext

ADR 0007 beschreibt das Lernzentrum als YAML-gestützte, redaktionell geprüfte Lernschleife mit Git-Übernahme. ADR 0008 führt schreibende MCP-Werkzeuge für die Ablageverwaltung mit einem eigenen Scope ein. Ein OAuth-autorisierter Assistent soll den Auftrag „Arbeite das Lernzentrum durch" vollständig über MCP erledigen, eindeutige Fälle selbst entscheiden und schwierige Fälle mit konkreter Rückfrage offen lassen. Eine bloße Anzeige oder ein Link zur Weboberfläche genügt nicht; Zielkonflikte müssen fachlich entschieden und anschließend regulär veröffentlicht werden können.

## Entscheidung

Es gibt einen dritten Streamable-HTTP-Endpunkt `${APP_URL}/mcp/lernzentrum` mit eigener Ressource `${APP_URL}/mcp/lernzentrum`, eigener Protected-Resource-Metadata und dem ausschließlich dafür erteilbaren Scope `aktenplan.lernzentrum`. Lesefreigaben und Ablageverwaltung allein gewähren keinen Zugriff; der Endpunkt ist unabhängig von `ABLAGE_ENABLED` nutzbar. Audience, Ressource, aktive Freigabe, Benutzerstatus und die Admin-/Bearbeiterberechtigung werden bei jedem Aufruf erneut geprüft. Deaktiviertes Lernen führt zu HTTP 404, fehlende Rechte zu HTTP 401/403.

Die Fachlogik liegt zentral in `src/learning/service.ts` und wird von Weboberfläche und MCP gemeinsam genutzt: Freigaberegeln, Konfliktzielprüfung, Versionsstände, Belegaggregation und Audit. Es gibt keine zweite Implementierung der Freigaberegeln und keinen direkten YAML-Schreibzugriff durch den Client. Die Werkzeuge sind auf sieben Funktionen begrenzt: Auflisten, Details, Bearbeiten, Entscheiden, Konfliktauflösen, Vorschau und Übernehmen. Mutationen erfordern eine erwartete Version; Abweichungen werden als `VERALTET` mit aktueller Version zurückgewiesen und erzwingen erneutes Lesen.

Konfliktauflösung prüft serverseitig, dass das gewählte Ziel zum aktuellen Konflikt gehört und im aktiven Snapshot existiert. Eine Auflösung wird mit Aktenzeichen, Begründung, Bearbeiter und Zeitpunkt in `learning_conflict_resolutions` festgehalten; ältere, konkurrierende Belege zählen danach nicht mehr als offener Konflikt, neue Belege jedoch schon. Bereits veröffentlichte Zuordnungen und zulässige Mehrfachzuordnungen bleiben erhalten. Bei unzureichenden qualifizierten unabhängigen Belegen bleibt der Konflikt offen und die Antwort enthält eine konkrete Rückfrage; eine Wahl allein nach Häufigkeit findet nicht statt. Die Auflösung selbst erzeugt keinen Commit. Erst `lernvorschlaege_uebernehmen` veröffentlicht explizit ausgewählte, freigabefähige Stichwörter in genau einem Commit über den bestehenden Publisher. Wiederholungen sind idempotent.

Antworten enthalten nur bereinigte, erforderliche Beleginformationen: Zählungen, validierte Dokumentreferenzen, Titel und YAML-Pfade aus dem aktiven Snapshot. Keine OCR-Volltexte, HMAC-Werte, Geheimnisse oder personenbezogenen Inhalte in Antworten, Git oder Logs. Jede Änderung ist mit OAuth-Konto oder UI-Sitzung, Zeitpunkt, Begründung, Vorher/Nachher und gegebenenfalls Commit in `learning_audit` nachvollziehbar. Der Git-Commit wird bewusst vom aktivierten Snapshot und vom Synchronisationsstand unterschieden.

## Betrachtete Ansätze

1. Die Lernzentrum-Werkzeuge am bestehenden `/mcp`-Endpunkt mit `aktenplan.read` zu registrieren. Verworfen wurde er, weil Schreibzugriff dann nicht explizit und nicht von Lesefreigaben trennbar wäre.
2. Die Werkzeuge in `/mcp/verwaltung` mit `aktenplan.verwalten` aufzunehmen. Verworfen wurde er, weil die Ablage-Orchestrierung dann Voraussetzung wäre und Fachberechtigungen vermischt würden.
3. Einen eigenen Endpunkt mit eigenem Scope und eigener Ressource einzuführen. Gewählt: explizite Freigabe, saubere Discovery, getrennte Rollen und keine Abhängigkeit von der Ablage.

## Folgen und Grenzen

- Clients benötigen eine zusätzliche Freigabe mit `aktenplan.lernzentrum`; bestehende Freigaben bleiben unverändert gültig.
- Die Mindestbelegzahl ist serverseitig hart; eine redaktionelle Entscheidung ohne ausreichende Belege bleibt der Weboberfläche vorbehalten oder erfordert eine Rückfrage.
- Der Scope wird nur für `${APP_URL}/mcp/lernzentrum` erteilt; mehrere Ressourcen in einer Autorisierungsanfrage werden abgewiesen. Getrennte Anfragen sind erforderlich.
- Paperless-Berechtigungen, ACL und Workflows bleiben unberührt; neue Aktenplanpositionen werden nicht außerhalb der bestehenden Freigaberegeln veröffentlicht.

## Prüfkriterien

`./aktenplan check` prüft Format, Lint, Typen, Tests und Build. Die Integrationstests rufen den Endpunkt mit echten MCP-Nachrichten auf: Konflikte auflisten, Details lesen, alternatives Ziel wählen, neu lesen, Vorschau, Sammelübernahme mit zweitem Stichwort, genau ein Commit, Ergebnis in UI und Synchronisationsstand. Negative Tests decken Scope, Rolle, Widerruf, Audience, deaktiviertes Lernen, unzureichende Belege, Dubletten, parallele Änderungen, Git-Fehler und Datenschutz ab.

## Ergänzung zu GitHub-Issue #27 (2026-12-18)

Die Fachscopes werden zusätzlich zur RFC-8707-Ressourcenkonfiguration in der `oidc-provider`-Scope-Liste geführt, damit die RFC-7591-Clientregistrierung bekannte Scopes annimmt. Diese Liste allein erteilt keine Berechtigung: Authorization Code, Consent und Access Tokens bleiben an genau eine Ressource gebunden. Unbekannte Scopes, Ressourcen außerhalb der konfigurierten Zuordnung, mehrfach angeforderte Ressourcen und Scope-Ressourcen-Kreuzungen werden abgelehnt. PKCE S256, Passkey-Login und deaktiviertes CIMD bleiben unverändert.

Die lokale Freigabetabelle `oauth_grant_resources` speichert die erteilten Scopes getrennt pro Ressource. Beim Upgrade werden bestehende Einträge nur migriert, wenn jede Ressource und jeder gespeicherte Scope eindeutig zusammenpassen; inkonsistente Altfreigaben erhalten keine neue Ressourcenzuordnung und scheitern geschlossen. Dadurch kann die Aggregation der bisherigen Übersichtsspalten `scopes` und `resource` keine Cross-Resource-Autorisierung mehr begründen.

Die kanonischen Lernzentrum-Metadaten liegen unter `/.well-known/oauth-protected-resource/mcp/lernzentrum`; der bisherige hyphenisierte Pfad bleibt als identisches Kompatibilitätsalias bestehen. Der Verwaltungsendpunkt teilt die Ressource `${APP_URL}/mcp` mit dem Leseendpunkt und bewirbt keine vom Authorization Server nicht unterstützte Audience. Bei fehlendem Bearer-Header gibt die Challenge die passende Resource-Metadata-URL und den benötigten Scope ohne `invalid_token`-Fehlerangaben zurück; vorgelegte ungültige Tokens bleiben `401 invalid_token`, gültige Tokens ohne ausreichenden Scope `403 insufficient_scope`.

## Ablösung durch ADR 0018

Issue #28 ersetzt die getrennte Lernzentrum-Ressource für neue Freigaben durch die gemeinsame Ressource `${APP_URL}/mcp`. Die alte Audience und Route bleiben ausschließlich für bestehende Freigaben und Clients erhalten. Sie werden bei keiner Migration in Berechtigungen für die kanonische Ressource umgewandelt.
