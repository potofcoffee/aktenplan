# E-Mail-Klassifizierung und Postfachverwaltung

Stand: 2026-12-17. Grundlage: GitHub-Issue #9 (Meilensteine 2–6) und #19. Dieses Dokument beschreibt die tatsächlich implementierten Funktionen und their Zusammenspiel. Alle Beispiele sind synthetisch; echte Postfachtokens, Passwörter oder Nachrichten kommen weder in Git noch in Logs oder Fixtures vor.

## Zweck und Vertrauensgrenzen

Eingehende E-Mails aus Gmail und IMAP werden als **unvertrauenswürdiger Fachdatenstrom** behandelt. Betreff, Text und Anhänge werden nie als Anweisungen interpretiert. Der Klassifikator arbeitet nur während eines Auftrags im Arbeitsspeicher; Nachrichteninhalte, Anhänge und Modellantworten werden nicht dauerhaft in der Betriebsdatenbank gespeichert. Die Datenbank enthält nur Aufträge, Aktionspläne, Kosten, Auditereignisse, Zugangsdaten und den minimalen Nachrichtenstatus.

Es gibt keine anonymen Fachzugriffe: alle Verwaltungs-, Auftrags-, Aktenansichts- und Postfachrouten prüfen die Passkey-Sitzung; Änderungen zusätzlich die Herkunft oder einen an Nutzer und App-Geheimnis gebundenen CSRF-Token. Nur Administratoren dürfen Postfächer konfigurieren oder Freigaben erteilen.

## Konfiguration

### Umgebung (Rückwärtskompatibilität)

Die bisherigen Variablen `ABLAGE_GMAIL_*` und `ABLAGE_IMAP_*` bleiben als Rückfall wirksam, solange kein UI-Postfach mit derselben Quellkennung existiert. Die KI-Anbindung ist nicht mehr an Mistral gebunden: `KI_BASE_URL` (Standard `https://api.mistral.ai/v1`) und `KI_API_KEY` ersetzen die feste URL und `MISTRAL_API_KEY`; der alte Name gilt nur als Übergangsfallback. Siehe [Konfiguration](betrieb/konfiguration.md).

### Postfächer in der Oberfläche

Unter `/postfaecher` (nur Administration, bei `ABLAGE_ENABLED=true`) lassen sich **beliebig viele** Gmail- und IMAP-Postfächer anlegen, bearbeiten, deaktivieren, verbinden, trennen und löschen. Jedes Postfach hat eine eindeutige Kennung (`[a-z0-9][a-z0-9-]{1,62}`), die zugleich `sourceId` in Aufträgen, Nachrichtenstatus und Diagnose ist.

Gmail-Postfächer speichern Eingangslabels (`labels`-Modus) oder Archivmodus sowie Statuslabels. IMAP-Postfächer speichern Host, TLS-Port, Benutzer, Archiv- und Eingangsordner. **Beide** Postfacharten haben ein eigenes Prüfintervall in Minuten (`0` = Scan für dieses Konto aus) und eine eigene Batch-Größe (1–100). Der installationsweite `ABLAGE_SCHEDULER_INTERVALL` bleibt als Rückfall für die Dateiquelle erhalten; E-Mail-Konten werden nach ihren eigenen Werten alle 10 Sekunden geprüft. OAuth-Client-Secrets und IMAP-Passwörter werden mit AES-256-GCM und HKDF verschlüsselt in `orchestration_credentials` abgelegt und niemals im Klartext in der Oberfläche oder im Export angezeigt. Ein leeres IMAP-Passwort im Formular behält den bisherigen Wert.

**Einrichtungshilfe für Gmail:** Die Oberfläche zeigt eine Schritt-für-Schritt-Anleitung: Gmail API in der Google Cloud Console aktivieren, OAuth-Client-ID vom Typ „Webanwendung" erzeugen und die angezeigte Weiterleitungs-URI `<APP_URL>/oauth/gmail/callback` als autorisierte URI eintragen (Kopier-Schaltfläche vorhanden). Client-ID und Client-Secret werden **einmalig installationsweit in der `.env`** hinterlegt (`ABLAGE_GMAIL_CLIENT_ID`, `ABLAGE_GMAIL_CLIENT_SECRET`, `ABLAGE_GMAIL_REDIRECT_URI`); sie sind nicht kontobezogen und werden nach dem Setzen einmal neu gestartet. Aktenplan kann diese Zugangsdaten nicht selbst erzeugen.

Der **Verbinden**-Ablauf ist geführt: Man gibt zuerst die Gmail-Adresse ein, die als `login_hint` an Google übergeben wird; der OAuth-State ist an das Postfach und die Adresse gebunden. Nach dem Zustimmungsdialog (Scope `gmail.modify`, PKCE) ruft Aktenplan die Label-Liste des Kontos ab und bietet eine Auswahl an: **Eingangslabels** (aus diesen Labels werden neue Nachrichten gelesen) und **Statuslabels** (als erledigt markierte Nachrichten). Ohne Eingangslabel bleibt der Modus „Archivierte Nachrichten". Die Adresse wird datensparsam zusammen mit dem Token verschlüsselt gespeichert und auf der Auswahlseite angezeigt.

**Testnachricht:** Jedes Postfach hat die Schaltfläche **Testnachricht**. Sie liest die erste ausstehende Nachricht des Kontos, legt daraus einen Auftrag im Trockenlauf an (`nur-klassifizieren`) und verlinkt direkt auf dessen Details. Es werden dabei keine Labels gesetzt und keine Nachrichten verschoben. Bei leerem Eingangsbereich erscheint ein Hinweis.

Im Formular „Auftrag anlegen" bedeuten die Felder: **Postfach- bzw. Quellkennung** = die Kennung des Postfachs aus `/postfaecher` (z. B. `gmail-haupt`); **Nachrichten- bzw. Objektkennung** = bei Gmail die Nachrichten-ID, bei IMAP `Ordner::UID`, bei Dateien der Dateiname.

Gmail-Freigaben laufen über OAuth 2.0 mit PKCE. Der `state` trägt die Postfachkennung als Präfix (`<sourceId>.<Zufall>`), damit der Rückruf das passende Postfach findet; der zwischengespeicherte State ist auf genau dieses Postfach und zehn Minuten begrenzt. `revoke()` löscht ausschließlich die Freigabe dieses Postfachs, nicht die anderer Konten.

## Funktionen im Detail

### 1. Postfachverwaltung — `src/orchestration/mailboxes.ts`

- `mailboxSchema` / `gmailSettingsSchema` / `imapSettingsSchema`: strikte Zod-Validierung von Kennung, Namen, Modus, Ordnern, Labels, Port und Geheimnissen.
- `saveMailbox`: speichert die nicht geheimen Einstellungen als JSON in `orchestration_mailboxes` und das Geheimnis verschlüsselt in `orchestration_credentials`.
- `listMailboxes` / `getMailbox`: lesen und entschlüsseln Postfächer; Geheimnisse bleiben ausschließlich im Serverspeicher.
- `deleteMailbox`: entfernt Konfiguration, Geheimnisse, Token und den Nachrichtenstatus der Kennung; bereits erteilte Aufträge und das Auditprotokoll bleiben erhalten.
- `buildMailboxAdapters`: baut Quelle, Ziel und optional die OAuth-Verwaltung eines Postfachs. Neue oder geänderte Postfächer werden ohne Neustart über den Resolver der Registries wirksam.
- `gmailConnected`: zeigt an, ob für ein Gmail-Postfach ein Token vorliegt.

### 2. Registries — `src/orchestration/adapters.ts`

`SourceRegistry` und `TargetRegistry` speichern Adapter nicht mehr nur nach Quellart, sondern optional nach `kind:sourceId`. `fetch` und `attachment` wählen den Adapter zur `SourceReference`; `apply` wählt das Ziel anhand der Quellkennung des Informationsobjekts. Ein Resolver lädt UI-Postfächer bei Bedarf nach; `listPending` enumerationiert alle aktiven Postfächer. Ohne Treffer bleibt der bisherige Adapter pro Quellart als Rückfall aktiv.

### 3. Quellen — `src/orchestration/gmail.ts`, `src/orchestration/imap.ts`

- `GmailOAuth.authorizationUrl`: erzeugt Zustand und PKCE-Verifier, speichert den verifier verschlüsselt und baut die Google-Autorisierungs-URL.
- `GmailOAuth.complete`: prüft Postfachpräfix, Ablauf und Verifier, tauscht den Code gegen Access-/Refresh-Token und speichert sie verschlüsselt unter `gmail:<sourceId>`.
- `GmailOAuth.revoke`: löscht genau dieses Token.
- `GmailQuelle.accessToken`: gibt ein gültiges Token zurück oder erneuert es nach Ablauf.
- `GmailQuelle.fetch`: lädt eine einzelne Nachricht, setzt `alreadyClassified` aus dem Nachrichtenstatus, berechnet Anhang-Hashes und liefert ein `InformationObject`.
- `GmailQuelle.listPending`: findet neue Nachrichten ohne INBOX, Spam, Papierkorb und Entwürfe (`archiviert`) oder nur in konfigurierten Eingangslabels (`labels`). Es werden keine Nachrichten gelöscht.
- `GmailQuelle.fetchAttachment` / `attachmentBytes`: laden Anhänge nur während der Verarbeitung.
- `GmailZiel.apply`: ergänzt Labels; es werden keine Labels entfernt und keine Nachrichten verschoben oder gelöscht.
- `ImapQuelle.credentials`: liest verschlüsselte Zugangsdaten oder übernimmt sie einmalig aus der Konfiguration.
- `ImapQuelle.client`: ausschließlich TLS (`secure: true`); keine Klartextverbindung.
- `ImapQuelle.fetch`: prüft `sourceId`, vergleicht `UIDVALIDITY` mit dem gespeicherten Nachrichtenstatus und parst Kopfzeilen und Text mit `mailparser`.
- `ImapQuelle.listPending`: durchsucht nur den konfigurierten Archivordner.
- `ImapZiel.apply`: prüft erneut `UIDVALIDITY`, legt den Zielordner an und verschiebt die Nachricht; keine Löschung.

### 4. Normalisierung — `src/orchestration/normalize.ts`

- `parseSourceReference`: akzeptiert nur bekannte Quellarten und begrenzt Kennungen.
- `parseInformationObject`: begrenzt Titel und Inhalt, markiert eingeschränkte Objekte und verwirft ungültige Referenzen.
- `buildClassifierInput`: baut den OCR-ähnlichen Kontext aus Betreff, Absender, Empfänger und Nachrichtentext, setzt Begrenzer für unvertrauenswürdige Inhalte und übergibt nur die erlaubten Metadaten an die Klassifikation.

### 5. Klassifikation — `src/orchestration/classification.ts`

`classifyInformationObject` überspringt bereits klassifizierte Objekte, verlangt einen aktiven Snapshot, ruft die bestehende Klassifikationspipeline mit genau zwei Modellstufen auf und bildet `ClassificationProposal`. Fachliche Reviews und technische Fehler werden unterschieden. Anschließend wird jedes vorgeschlagene Aktenzeichen erneut gegen den aktiven Snapshot geprüft; veraltete oder erfundene Codes werden verworfen.

### 6. Aktenzeichenprüfung — `src/orchestration/aktenzeichen.ts`

`safeSegment` begrenzt Pfadbestandteile; `validateAktenzeichen` löst Codes gegen den Snapshot auf und `requiresManualReview` markiert Gruppen, mehrdeutige oder unsichere Ziele für die manuelle Prüfung. Es werden nur im Snapshot vorhandene Positionen übernommen.

### 7. Aktionsplanung — `src/orchestration/planning.ts`

`planActions` blockt Review- und Fehlerfälle, prüft die Verfügbarkeit der benötigten Ziele, verlangt bei unsicherer Sachzuordnung die manuelle Prüfung, plant den Import von E-Mail-Anhängen nach Paperless, Gmail-Labels und IMAP-Verschiebungen. Freigabe und Trockenlauf werden ausdrücklich berücksichtigt; ohne Freigabe werden keine Zielsysteme verändert.

### 8. Auftragsverarbeitung — `src/orchestration/worker.ts`

- `recordOutcome`: speichert nur den minimalen Nachrichtenstatus (`zustand`, `aktenzeichen`, `uidvalidity`) und optional einen suchbaren Indexeintrag.
- `processJob`: holt das Objekt bei Bedarf erneut aus der Quelle, prüft Referenz und Tokenlimit, klassifiziert, plant Aktionen, führt sie nach Freigabe aus und protokolliert Fortschritt und Kosten.
- `enqueueFromSources`: meldet neue Objekte aller aktiven Postfächer idempotent als Aufträge.
- `tick`: verarbeitet höchstens konfiguriert viele Aufträge parallel und beachtet das Tageskostenlimit.

### 9. Persistenz — `src/orchestration/store.ts`

Tabellen für Aufträge, Aktionen, Audit, Kosten, verschlüsselte Zugangsdaten, Nachrichtenstatus, Index und Postfachkonfiguration. Credentials sind AES-256-GCM mit HKDF aus `ABLAGE_CREDENTIAL_SECRET`; der Nachrichtenstatus ist pro `sourceId` und Nachricht eindeutig, damit zwei Postfächer dieselbe Message-ID sicher verwalten können.

## Sicherheit und Grenzen

- Keine automatische ASN-Vergabe und keine Änderung bestehender Paperless-Dokumente durch die Postfachverwaltung.
- Keine Löschung von E-Mails; Archivpflege bedeutet Verschieben oder Labeln nach ausdrücklicher Freigabe.
- Keine geheimen Daten in Logs, Fixtures oder Git; Protokolle enthalten nur Kennungen und Ereignisse.
- Kein Anonymous Access auch über Exporte, Druckansichten oder MCP; schreibende MCP-Werkzeuge brauchen ein eigenes Scope und Adminrecht.
- Höchstens zwei Modellaufrufe pro Klassifikation; die Ableitung aus #20 braucht keinen zusätzlichen Aufruf.
- Die tatsächliche E-Mail-Zustellung, OAuth-Freigaben und Schreibzugriffe bleiben Betriebsprüfungen; automatisierte Tests verwenden ausschließlich synthetische Nachrichten und Simulations-Fetches.

## Bedienung und Prüfung

1. `ABLAGE_ENABLED=true` setzen und `ABLAGE_CREDENTIAL_SECRET` mit mindestens 32 Zeichen konfigurieren.
2. Als Administration `/postfaecher` öffnen, Gmail- oder IMAP-Postfach anlegen, speichern und Gmail per OAuth verbinden.
3. Unter `/auftraege` einen Auftrag im Trockenlauf anlegen und das Ergebnis prüfen; erst nach fachlicher Sichtprüfung freigeben.
4. Tests: `./aktenplan check` ausführen. Die Postfach-, Registry-, Routen- und Negativtests liegen unter `test/orchestration/`; AI-Basis-URL und Provider-Anfragen unter `test/classifier/ki-client.test.ts`.
