# Konfiguration

Alle Einstellungen werden aus `.env` gelesen. Geheimnisse gehören in Secret Stores/Dateien, nicht in Git.

| Variable                               | Zweck                                                                                | Standard                           |
| -------------------------------------- | ------------------------------------------------------------------------------------ | ---------------------------------- |
| `APP_URL`                              | öffentliche HTTPS-URL                                                                | `http://localhost:8080`            |
| `APP_PORT`                             | Container-Port                                                                       | `8080`                             |
| `AKTENPLAN_RATE_LIMIT_MAX`             | maximale HTTP-Anfragen pro Minute und Quell-IP                                       | `120`                              |
| `HOST_PORT`                            | Loopback-Port des Dev- oder Produktionscontainers                                    | `8080`                             |
| `APP_SECRET`                           | Signatur-/Sitzungsgeheimnis                                                          | nur Entwicklungsfallback           |
| `DATA_DIR`                             | persistente Laufzeitdaten                                                            | `/var/lib/aktenplan`               |
| `AKTENPLAN_REPOSITORY`                 | GitHub-SSH-Remote, z. B. `git@github.com:org/repo.git`                               | leer                               |
| `AKTENPLAN_REPOSITORY_ID`              | GitHub `owner/repo`                                                                  | leer                               |
| `AKTENPLAN_BRANCH`                     | Zielbranch                                                                           | `main`                             |
| `AKTENPLAN_SYNC_INTERVAL`              | optionale Pollingsekunden; `0` deaktiviert                                           | `0`                                |
| `AKTENPLAN_WEBHOOK_ENABLED`            | GitHub Push-Webhook                                                                  | `false`                            |
| `AKTENPLAN_WEBHOOK_SECRET`             | gemeinsames HMAC-Secret                                                              | leer                               |
| `AKTENPLAN_SSH_KEY_FILE`               | Pfad des read-only Deploy Keys                                                       | `/run/secrets/git_deploy_key`      |
| `AKTENPLAN_SECRET_GID`                 | ergänzende Containergruppe für Secret-Dateien                                        | `1000`                             |
| `AKTENPLAN_KNOWN_HOSTS_FILE`           | verifizierte GitHub-Host-Schlüssel                                                   | `/run/secrets/known_hosts`         |
| `AKTENPLAN_BACKUP_RECIPIENT`           | öffentlicher age-Empfänger für verschlüsselte Backups                                | leer                               |
| `AKTENPLAN_BACKUP_IDENTITY_FILE`       | privater age-Schlüssel zur Wiederherstellung                                         | `/run/secrets/backup_identity`     |
| `WEBAUTHN_RP_NAME`                     | angezeigter Passkey-RP-Name                                                          | `Aktenplan`                        |
| `WEBAUTHN_RP_ID`                       | Domain des Relying Party                                                             | `localhost`                        |
| `WEBAUTHN_ORIGIN`                      | exakter Browser-Origin                                                               | `http://localhost:8080`            |
| `CLASSIFIER_ENABLED`                   | optionale Paperless-AI-Routen                                                        | `false`                            |
| `CLASSIFIER_TOKEN`                     | eigener Paperless-Dienstschlüssel                                                    | leer                               |
| `KI_BASE_URL`                          | OpenAI-kompatible Basis-URL; `/chat/completions` wird angehängt                      | `https://api.mistral.ai/v1`        |
| `KI_API_KEY`                           | Schlüssel des KI-Upstreams                                                           | leer                               |
| `KI_API_KEY`                           | veralteter Name, nur Fallback wenn `KI_API_KEY` leer ist                             | leer                               |
| `CLASSIFIER_MODEL`                     | internes Modell                                                                      | `mistral-small-latest`             |
| `CLASSIFIER_MAX_CANDIDATES`            | Höchstzahl fachlicher Suchtreffer                                                    | `12`                               |
| `CLASSIFIER_ARCHIVE_MEMBERS`           | geschützte JSON-Liste zulässiger Namensbezüge                                        | `[]`                               |
| `CLASSIFIER_ALIASES`                   | geschütztes JSON-Objekt für Titelnamen                                               | `{}`                               |
| `CLASSIFIER_ARCHIVE_FAMILY`            | Name der Archivfamilie für Familienbezüge                                            | leer                               |
| `CLASSIFIER_PERSONS`                   | geschütztes JSON-Array mit `id`, `tag`, `display`, `names`, optional `aclTag`        | `[]`                               |
| `CLASSIFIER_FAMILY_TAG`                | Personen-Tag für tatsächlich gemeinsame Familienangelegenheiten                      | `Person-Familie`                   |
| `CLASSIFIER_TEMPERATURE`               | explizite Temperatur beider KI-Stufen                                                | `0`                                |
| `CLASSIFIER_MODE`                      | Entscheidungsprofil: `best-effort` für automatische Ablage, `strict` für Diagnostik  | `best-effort`                      |
| `CLASSIFIER_FALLBACK_CODE`             | optionales, im Snapshot validiertes Aktenzeichen einer ablagefähigen Auffangposition | leer                               |
| `CLASSIFIER_LEARNING_ENABLED`          | geschützte Sammlung von Klassifikationsvorschlägen                                   | `false`                            |
| `CLASSIFIER_LEARNING_AUTO_COMMIT`      | tägliche, streng begrenzte automatische Stichwortübernahme                           | `false`                            |
| `CLASSIFIER_LEARNING_MIN_EVIDENCE`     | Mindestzahl unabhängiger produktiver Dokumente für die Automatik                     | `3`                                |
| `CLASSIFIER_LEARNING_COMMIT_INTERVAL`  | Mindestabstand zwischen automatischen Sammelcommits                                  | `24h`                              |
| `CLASSIFIER_LEARNING_HMAC_SECRET`      | separates dauerhaftes Geheimnis zur Dokument-Deduplizierung                          | leer                               |
| `CLASSIFIER_LEARNING_EDITORS`          | kommagetrennte Nutzer-IDs mit Schreibrecht zusätzlich zu Admins                      | leer                               |
| `CLASSIFIER_LEARNING_WRITE_KEY_FILE`   | eigener Deploy Key mit Schreibrecht nur für das Datenrepository                      | `/run/secrets/learning_deploy_key` |
| `CLASSIFIER_LEARNING_KNOWN_HOSTS_FILE` | verifizierte GitHub-Host-Schlüssel für den Schreibzugang                             | `/run/secrets/known_hosts`         |
| `ABLAGE_ENABLED`                       | quellenübergreifende Ablage-Orchestrierung                                           | `false`                            |
| `ABLAGE_STRATEGIE`                     | Klassifikation, Dateiablage, Paperless, beides oder manuelle Prüfung                 | `nur-klassifizieren`               |
| `ABLAGE_MAX_PARALLEL`                  | Höchstzahl gleichzeitig reservierter Aufträge                                        | `1`                                |
| `ABLAGE_DATEI_QUELLE`                  | absoluter Eingangsordner für lokale Text-/E-Mail-Dateien                             | leer                               |
| `ABLAGE_DATEI_ZIEL`                    | absoluter Zielordner für die hierarchische Dateiablage                               | leer                               |
| `ABLAGE_DATEI_QUEUELLKENNUNG`          | Kennung der lokalen Dateiquelle                                                      | `lokal`                            |
| `ABLAGE_BATCH_GROESSE`                 | Höchstzahl neu gemeldeter Objekte pro Schedulerlauf                                  | `10`                               |
| `ABLAGE_TOKENLIMIT_PRO_AUFTRAG`        | geschätztes Eingabe-Tokenlimit; `0` deaktiviert                                      | `0`                                |
| `ABLAGE_KOSTENLIMIT_EURO`              | Tagesbudget für KI-Kosten; `0` deaktiviert                                           | `0`                                |
| `ABLAGE_SCHEDULER_INTERVALL`           | Sekunden zwischen Eingangsprüfungen der Dateiquelle; `0` deaktiviert                 | `0`                                |
| `ABLAGE_MCP_SCHREIBEN`                 | schreibende MCP-Werkzeuge mit eigenem Scope                                          | `false`                            |
| `ABLAGE_CREDENTIAL_SECRET`             | Geheimnis (>= 32 Zeichen) für verschlüsselte Zugangsdaten                            | leer                               |
| `ABLAGE_PAPERLESS_URL`                 | HTTPS-Basis-URL der Paperless-Instanz                                                | leer                               |
| `ABLAGE_PAPERLESS_TOKEN`               | minimal berechtigter Paperless-API-Token                                             | leer                               |
| `ABLAGE_PAPERLESS_STATUS_LABELS`       | kommagetrennte Statuslabels, die eine Neubearbeitung sperren                         | leer                               |
| `ABLAGE_GMAIL_CLIENT_ID`               | installationsweite Google-OAuth-Client-ID, nicht kontobezogen                        | leer                               |
| `ABLAGE_GMAIL_CLIENT_SECRET`           | Google-OAuth-Client-Secret                                                           | leer                               |
| `ABLAGE_GMAIL_REDIRECT_URI`            | exakte Redirect-URI des OAuth-Callbacks                                              | leer                               |
| `ABLAGE_GMAIL_LABELS`                  | Eingangslabels im Labelmodus                                                         | leer                               |
| `ABLAGE_GMAIL_MODUS`                   | `archiviert` (ohne INBOX) oder `labels`                                              | `archiviert`                       |
| `ABLAGE_GMAIL_QUELLEKENNUNG`           | Kennung des Gmail-Postfachs                                                          | `gmail`                            |
| `ABLAGE_IMAP_HOST`                     | IMAP-Host mit TLS                                                                    | leer                               |
| `ABLAGE_IMAP_PORT`                     | IMAP-Port                                                                            | `993`                              |
| `ABLAGE_IMAP_USER`                     | IMAP-Benutzername                                                                    | leer                               |
| `ABLAGE_IMAP_PASSWORD`                 | IMAP-Passwort oder App-Passwort                                                      | leer                               |
| `ABLAGE_IMAP_ARCHIV_ORDNER`            | Ordner für die kontinuierliche Archivpflege                                          | `Archiv`                           |
| `ABLAGE_IMAP_EINGANG_ORDNER`           | Eingangsordner                                                                       | `INBOX`                            |
| `ABLAGE_IMAP_QUELLEKENNUNG`            | Kennung des IMAP-Postfachs                                                           | `imap`                             |
| `ABLAGE_PDF_TEXT`                      | Textextraktion aus PDF-Dateien                                                       | `true`                             |
| `ABLAGE_INDEX_ENABLED`                 | quellenübergreifende Aktenansicht                                                    | `false`                            |

`APP_URL` bezeichnet die öffentliche Adresse, unter der Browser die Anwendung aufrufen. Für die Same-Origin-Prüfung der Formulare werden `APP_URL` und der `Origin`-Header auf Scheme, Host und Port normalisiert; ein abschließender Schrägstrich, ein Pfad oder ein expliziter Default-Port ist daher unschädlich. Zusätzlich ist in jeden Lernzentrum-Formular ein an Nutzer und `APP_SECRET` gebundener CSRF-Token enthalten, der greift, wenn Browser oder Proxy keine Herkunftsheader senden (etwa bei `Referrer-Policy: no-referrer`). Ohne gültige Herkunft und ohne gültigen Token weist die Anwendung Formularaktionen ab.

`CLASSIFIER_PERSONS` enthält ausschließlich die geschützten Identitäten der Anwendung, zum Beispiel `{"id":"christoph","tag":"Person-Christoph","display":"Fischer, Christoph","names":["Christoph Fischer"],"aclTag":"ACL-Christoph"}`. Namensvarianten ohne Akzente, Doppelnamen und OCR-Schreibweisen gehören in `names`; Benutzer- und Gruppenrechte werden daraus nicht abgeleitet. `ACL-Freigabe` wird vom Klassifikator nie gesetzt. Die Identitäten gehören nicht in das Datenrepository.

Der private Deploy Key muss für die Anwendungs-UID `999` lesbar sein. Bei lokalen Bind-Mounts stellt Compose dies über die ergänzende Gruppe `AKTENPLAN_SECRET_GID` her; setze sie auf die Hostgruppe, der die Secret-Datei gehört, und verwende für den privaten Schlüssel Gruppen-Leserecht (`0640`). Der öffentliche `known_hosts`-Inhalt darf `0644` haben.

Das Datenrepository wird über SSH mit dem read-only Deploy Key abgerufen. Der HTTPS-Remote wird nicht unterstützt. Die in `.env.example` enthaltenen Werte `BENUTZER/REPOSITORY` sind durch das tatsächliche `owner/repo` zu ersetzen.

Der private Backup-Schlüssel muss für die Anwendungs-UID `999` lesbar sein, aber darf nicht im Repository oder im Backup-Archiv liegen. Die öffentliche Empfängerkennung darf in `.env` gespeichert werden. Die Laufzeitvalidierung in `src/config/env.ts` ist maßgeblich.

Details zu Einrichtung, Rotation, Tests und Grenzen des optionalen Paperless-AI-Adapters stehen in [Paperless-AI-Klassifikation](../paperless-ai-klassifikation.md).

## Ablage-Orchestrierung (Issue #9)

Die Ablage-Orchestrierung ist standardmäßig deaktiviert. Bei Aktivierung wird derselbe `KI_API_KEY` wie für den Klassifikationsdienst verwendet; `CLASSIFIER_ENABLED` ist dafür nicht nötig. Ohne `ABLAGE_DATEI_QUELLE` und `ABLAGE_DATEI_ZIEL` bleiben Dateiablage-Aufträge im Status `pruefung`.

```dotenv
ABLAGE_ENABLED=true
ABLAGE_STRATEGIE=nur-klassifizieren
ABLAGE_MAX_PARALLEL=1
ABLAGE_DATEI_QUELLE=/srv/eingang
ABLAGE_DATEI_ZIEL=/srv/ablage
ABLAGE_DATEI_QUEUELLKENNUNG=lokal
```

Für externe Quellen und Ziele ist zusätzlich `ABLAGE_CREDENTIAL_SECRET` mit mindestens 32 Zeichen erforderlich. Zugangsdaten werden mit AES-256-GCM und einem aus diesem Geheimnis abgeleiteten Schlüssel verschlüsselt in SQLite gespeichert; sie erscheinen weder in Logs noch in Aufträgen oder Exporten.

Gmail wird über Google OAuth mit PKCE verbunden. Nur Administratoren dürfen unter `/auftraege` ein Postfach verbinden oder trennen. Der Modus `archiviert` untersucht archivierte Nachrichten ohne INBOX und schließt Spam, Papierkorb und Entwürfe aus; der Modus `labels` prüft ausdrücklich benannte Eingangslabels. Nachrichten werden nie gelöscht und nie aus der INBOX entfernt.

```dotenv
ABLAGE_GMAIL_CLIENT_ID=<Google OAuth Client ID>
ABLAGE_GMAIL_CLIENT_SECRET=<Client Secret>
ABLAGE_GMAIL_REDIRECT_URI=https://aktenplan.example/oauth/gmail/callback
ABLAGE_GMAIL_MODUS=archiviert
ABLAGE_CREDENTIAL_SECRET=<separates zufälliges Geheimnis mit mindestens 32 Zeichen>
```

Paperless wird über die REST-API angebunden; Originale und Archivversionen bleiben ausschließlich in Paperless. Bestehende Statuslabels können eine erneute Bearbeitung sperren. IMAP nutzt TLS und eine verschlüsselt gespeicherte Anmeldung; Ordner werden aus dem Aktenplan abgeleitet und UIDVALIDITY-Wechsel führen zur Prüfung statt zum Verschieben.

```dotenv
ABLAGE_PAPERLESS_URL=https://paperless.example
ABLAGE_PAPERLESS_TOKEN=<minimal berechtigter API-Token>
ABLAGE_PAPERLESS_STATUS_LABELS=erledigt,zu prüfen
ABLAGE_IMAP_HOST=imap.example
ABLAGE_IMAP_USER=person@example.de
ABLAGE_IMAP_PASSWORD=<App-Passwort>
```

Kostenlimits, Tokenlimit, Batchgröße und Scheduler werden über `ABLAGE_KOSTENLIMIT_EURO`, `ABLAGE_TOKENLIMIT_PRO_AUFTRAG`, `ABLAGE_BATCH_GROESSE` und `ABLAGE_SCHEDULER_INTERVALL` gesteuert; letztere gelten nur für die Dateiquelle. Gmail- und IMAP-Konten haben ihr Prüfintervall in Minuten (`0` = aus) und ihre Batch-Größe direkt in `/postfaecher`. Die Google-OAuth-Werte `ABLAGE_GMAIL_CLIENT_ID`, `ABLAGE_GMAIL_CLIENT_SECRET` und `ABLAGE_GMAIL_REDIRECT_URI` werden einmalig pro Installation gesetzt und nach einer Änderung neu gestartet. Schreibende MCP-Werkzeuge erfordern `ABLAGE_MCP_SCHREIBEN=true` und den OAuth-Scope `aktenplan.verwalten`; der Lese-Scope `aktenplan.read` bleibt unverändert. Details in [Ablage-Orchestrierung](../ablage-orchestrierung.md).

Die Verwaltung liegt unter `/auftraege` und ist ausschließlich angemeldeten Personen zugänglich. Aufträge sind standardmäßig Trockenläufe; Änderungen an Zielsystemen erfordern eine ausdrückliche, auf Administratoren beschränkte Freigabe. Der Arbeiter läuft im Webcontainer, reservierte Aufträge werden nach einem Neustart fortgesetzt. Details, Grenzen und der Ausblick auf Gmail, IMAP, Paperless und NAS stehen in [Ablage-Orchestrierung](../ablage-orchestrierung.md) und [ADR 0008](../adr/0008-ablage-orchestrierung.md).

## Lernzentrum (Issue #8)

Das Lernzentrum ist standardmäßig deaktiviert. Bei Aktivierung sammelt der normale Paperless-AI-Endpunkt `/v1/chat/completions` mit dem bestehenden `CLASSIFIER_TOKEN`; ein zweiter Pfad oder API-Schlüssel ist nicht erforderlich. Paperless AI ergänzt `chat/completions` selbst an die Basis-URL. Daher bleibt dort `https://aktenplan.christoph-fischer.de/v1` als Basis-URL eingetragen und es wird der vorhandene Klassifikator-Dienstschlüssel verwendet.

```dotenv
CLASSIFIER_LEARNING_ENABLED=true
CLASSIFIER_LEARNING_AUTO_COMMIT=false
CLASSIFIER_LEARNING_MIN_EVIDENCE=3
CLASSIFIER_LEARNING_COMMIT_INTERVAL=24h
CLASSIFIER_LEARNING_HMAC_SECRET=<separates zufälliges Geheimnis mit mindestens 32 Zeichen>
```

Im ersten Schritt bleibt `CLASSIFIER_LEARNING_AUTO_COMMIT=false`. Admins sehen Vorschläge unter `/lernzentrum`; weitere Bearbeiter können mit ihren internen Nutzer-IDs in `CLASSIFIER_LEARNING_EDITORS` eingetragen werden. Die App speichert weder OCR noch Modellantworten, sondern nur geprüfte Begriffe, Ziel-AZ, Snapshot-SHA, Herkunftskategorien und einen HMAC-Deduplizierungsschlüssel. Passende produktive Quell-IDs werden zusätzlich gespeichert; Dokumentlinks werden mangels durchsetzbarer Paperless-Dokumentberechtigung nicht angezeigt.

Jede gültige Dokumentklassifikation, die Paperless AI über diesen Endpunkt sendet, kann bei aktiviertem Lernzentrum Vorschläge und Belege erzeugen. Das umfasst auch externe Paperless-AI-Test- oder Playgroundläufe mit einem Dokument. Der reine Verbindungstest `Reply with "OK"`, `GET /v1/models` und der interne Aktenplan-Playground erzeugen keine dauerhaften Belege. Für externe Tests, die keine Vorschläge erzeugen sollen, muss das Lernflag vorübergehend deaktiviert werden.

Jeder Vorschlag hat eine Checkbox für Stapelaktionen, die auch bei zugeklapptem Vorschlag in der Kopfzeile sichtbar bleibt. Neben dem Aktenzeichen erscheint dessen Titel aus dem aktiven Snapshot, ebenso in der Auswahl zur Konfliktauflösung. Über die Sammelform lassen sich markierte Vorschläge gemeinsam ablehnen, dauerhaft ignorieren oder wieder öffnen; „Alle sichtbaren markieren" übernimmt die Auswahl auf die aktuelle Liste, „Alle offenen Vorschläge zusätzlich einbeziehen" erweitert sie unabhängig von den Markierungen. Diese Entscheidungen ändern nur den lokalen Bearbeitungsstand und lösen keinen Git-Commit aus. Die Sammelübernahme veröffentlicht weiterhin einen Git-Commit, bleibt aber auf markierte offene, konfliktfreie Stichwörter mit vorhandenem Ziel und zulässigem Begriff beschränkt. Alle Stapelaktionen benötigen wie Einzelaktionen eine gültige Passkey-Sitzung, Admin-/Bearbeiterrecht sowie Herkunfts- oder CSRF-Token-Prüfung.

Ein leerer Schreibschlüssel lässt weiterhin Vorschau und Vorschlagssammlung zu. Für manuelle Freigaben ist ein eigener, minimal berechtigter SSH-Deploy-Key für `potofcoffee/privater-aktenplan` erforderlich. Er darf ausschließlich dort Schreibzugriff erhalten und wird als `secrets/learning_deploy_key` mit Modus `0640` und passender `AKTENPLAN_SECRET_GID` bereitgestellt. Der bestehende Leseschlüssel bleibt schreibgeschützt. GitHub-Host-Schlüssel werden nicht zur Laufzeit ermittelt.

Die Automatik lässt ausschließlich neue Stichwörter zu bereits vorhandenen Aktenzeichen zu. Erforderlich sind mindestens drei unterschiedliche, produktiv gekennzeichnete Dokument-HMACs; jeder Begriff muss im Dokument belegt sein, die AZ-Zuordnung muss unabhängig vom Begriff gestützt sein, und es darf weder ein gegenteiliger Verweis noch ein bereits vorhandener Begriff bestehen. Generische Begriffe, typische Personenangaben, Kennungen, Kontakt-/Adressdaten und sensible Gesundheitsbegriffe werden verworfen. Automatische Sammelcommits erfolgen erst nach dem konfigurierten Intervall, ändern ausschließlich `register/stichwoerter.yaml`, validieren den gesamten Snapshot und pushen ohne Force. Ein paralleler GitHub-Push führt zu einem späteren erneuten Versuch.

Nach Prüfung des Pilotbestands kann die Schreibautomatik getrennt aktiviert werden:

```dotenv
CLASSIFIER_LEARNING_AUTO_COMMIT=true
```

Die Einstellung wird in diesem Release nicht produktiv aktiviert. Deaktivieren erfolgt durch `CLASSIFIER_LEARNING_AUTO_COMMIT=false`; die gesammelten Vorschläge bleiben erhalten. Einzelne automatische Ergänzungen können im Lernzentrum zurückgenommen werden. Der Gegencommit entfernt nur den betroffenen AZ-Verweis, erhält parallele Änderungen, und die Sperre verhindert eine erneute automatische Aufnahme.

Jede Änderung erhält einen datensparsamen Commit. Ein Rücknahmevorgang entfernt nur den betroffenen AZ-Verweis in einem neuen Commit und blockiert die erneute automatische Aufnahme. Der Git-Commit und der im Webprozess aktive Snapshot sind getrennte Zustände; nach dem Push zeigt `/lernzentrum` weiterhin den aktuell aktivierten Snapshot-SHA. Der vorhandene authentifizierte GitHub-Push-Webhook aktiviert ihn nach dem Datenabgleich.

Für OAuth-autorisierte Assistenten ist `${APP_URL}/mcp` die gemeinsame MCP-Ressource. `aktenplan.lernzentrum` ist ein unabhängiger Scope und setzt `CLASSIFIER_LEARNING_ENABLED=true` sowie eine Admin-/Bearbeiterberechtigung voraus; `aktenplan.read` oder `aktenplan.verwalten` gewähren ihn nicht. Die alten Pfade bleiben als eng geprüfte Übergangsadapter für vorhandene Freigaben erhalten. Konfliktauflösungen, Prüfentscheidungen und Sammelübernahmen laufen über dieselbe Fachlogik wie die Weboberfläche und sind revisionssicher protokolliert. Details in [MCP und OAuth](../mcp/README.md).

## Paperless-AI-Profil bei unsicherem Dokumentdatum

Der Klassifikator antwortet bei fachlich eindeutiger Zuordnung auch dann mit HTTP 200, wenn das Dokumentdatum fehlt, ungültig oder ungeklärt ist. Er sendet dann `document_date` ausdrücklich als leeren String und vergibt bei angeforderten Tags `Zuordnung prüfen`. Ein vorhandenes Paperless-Datum beziehungsweise `created` wird nicht überschrieben, weil der Adapter kein Datum erfindet und kein `created`-Feld in der Antwort erzeugt. Das mit Paperless-AI 4.11.0 geprüfte Profil erlaubt den leeren Wert; ein Profil mit einem Enum ohne `""` wird mit `classification_profile_date_unavailable` (HTTP 503) gemeldet. Die manuelle Prüfung bleibt erforderlich; `ACL-Freigabe` wird weiterhin nie automatisch vergeben. Weitere Einzelheiten: [Paperless-AI-Klassifikation](../paperless-ai-klassifikation.md#v322--dokumentdatum-getrennt-validieren-issue-18).
