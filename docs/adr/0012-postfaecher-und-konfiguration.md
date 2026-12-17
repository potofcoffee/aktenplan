# ADR 0012: Beliebig viele Postfächer und anbieterunabhängige KI-Konfiguration

- Status: angenommen
- Datum: 2026-12-17
- Bezug: GitHub-Issue #19, ergänzt ADR 0008

## Kontext

Die Ablage-Orchestrierung konnte bisher genau ein Gmail- und ein IMAP-Postfach ausschließlich über Umgebungsvariablen konfigurieren. Die Registries waren nach Quellart statt nach Quellkennung indiziert, sodass ein zweites Postfach derselben Art das erste überschrieben hätte. OAuth-State und `revoke()` galten global. Außerdem war der KI-Upstream mit einer festen Mistral-URL und dem Namen `MISTRAL_API_KEY` im Code verankert.

## Entscheidung

1. Postfachkonfigurationen liegen in der Betriebsdatenbank (`orchestration_mailboxes`), nicht in `.env`. Eine strikte Oberfläche unter `/postfaecher` erlaubt nur Administratoren, beliebig viele Gmail- und IMAP-Postfächer anzulegen, zu bearbeiten, zu deaktivieren und zu löschen. Geheimnisse werden verschlüsselt in `orchestration_credentials` gespeichert und nie im Klartext ausgelesen. Änderungen wirken ohne Neustart über Resolver in den Registries.
2. `SourceRegistry` und `TargetRegistry` adressieren Adapter nach `kind:sourceId` mit Rückfall auf die Quellart. `GmailOAuth` ninmt die Quellkennung in den OAuth-State auf und `revoke()` löscht nur das Token dieses Postfachs; die vorhandenen Umgebungsvariablen bleiben als Rückfall erhalten.
3. Der Google-OAuth-Client ist installationsweit und bleibt in `.env` (`ABLAGE_GMAIL_CLIENT_ID`, `ABLAGE_GMAIL_CLIENT_SECRET`, `ABLAGE_GMAIL_REDIRECT_URI`); er wird nicht pro Postfach in der Datenbank dupliziert. Prüfintervall in Minuten (`0` = aus) und Batch-Größe sind dagegen kontobezogen und werden über die Oberfläche gepflegt. Ein Testnachricht-Button legt die erste ausstehende Nachricht eines Postfachs als Trockenlauf-Auftrag an.
4. Die KI-Anbindung nutzt `KI_BASE_URL` und `KI_API_KEY`. Die URL muss HTTPS oder `http://localhost` sein; `/chat/completions` wird deterministisch angehängt. `MISTRAL_API_KEY` bleibt als veralteter Fallback bestehen, damit bestehende Installationen beim Update nicht abbrechen. Der Provider-Client heißt `KiClient`; die Klassifikationslogik bleibt unverändert.
5. Die E-Mail-Klassifizierung wird funktionsweise dokumentiert (Normierung, Klassifikation, Aktenzeichenprüfung, Planung, Worker, Adapter, Persistenz) einschließlich der Sicherheitsinvarianten: keine anonymen Fachzugriffe, keine dauerhafte Speicherung von Nachrichteninhalten, keine Löschung von E-Mails, keine automatischen Freigaben, höchstens zwei Modellaufrufe.

## Alternativen

Ein Erweitern der Umgebungsvariablen um indizierte Postfächer wurde verworfen, weil Geheimnisse in `.env` und ein Neustart pro Änderung nötig wären. Ein globaler OAuth-State wurde verworfen, weil er nur ein gleichzeitiges Postfach sicher unterstützt. Ein hartes Entfernen des alten Mistral-Schlüsselnamens wurde verworfen, weil es bestehende Deployments ohne Änderung der Umgebung lahmlegen würde.

## Folgen

Aufträge, Nachrichtenstatus und Diagnose tragen eine eindeutige `sourceId`; zwei Postfächer mit gleicher Message-ID können sich nicht gegenseitig überschreiben. Die Oberfläche enthält einen neuen administrativen Bereich; nicht administrative Benutzer sehen ihn nicht und erhalten bei direktem Aufruf HTTP 403. Die KI-Tests prüfen die tatsächlich verwendete URL statt nur einen konfigurierten Wert.

## Verifikation

Synthetische Tests decken das Speichern und Entschlüsseln mehrerer Postfächer, das Löschen ohne Fremdeinwirkung, Registry-Auflösung je `sourceId`, zielgenaue `apply`-Auswahl, Sitzungs-/Admin-/CSRF-Prüfung, OAuth-State-Präfix und die konfigurierbare KI-Basis-URL ab. Es werden keine echten Postfächer oder Modelle kontaktiert. `./aktenplan check` bleibt die verbindliche Qualitätsprüfung.
