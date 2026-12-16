# Konfiguration

Alle Einstellungen werden aus `.env` gelesen. Geheimnisse gehören in Secret Stores/Dateien, nicht in Git.

| Variable                         | Zweck                                                                         | Standard                       |
| -------------------------------- | ----------------------------------------------------------------------------- | ------------------------------ |
| `APP_URL`                        | öffentliche HTTPS-URL                                                         | `http://localhost:8080`        |
| `APP_PORT`                       | Container-Port                                                                | `8080`                         |
| `HOST_PORT`                      | Loopback-Port des Dev- oder Produktionscontainers                             | `8080`                         |
| `APP_SECRET`                     | Signatur-/Sitzungsgeheimnis                                                   | nur Entwicklungsfallback       |
| `DATA_DIR`                       | persistente Laufzeitdaten                                                     | `/var/lib/aktenplan`           |
| `AKTENPLAN_REPOSITORY`           | GitHub-SSH-Remote, z. B. `git@github.com:org/repo.git`                        | leer                           |
| `AKTENPLAN_REPOSITORY_ID`        | GitHub `owner/repo`                                                           | leer                           |
| `AKTENPLAN_BRANCH`               | Zielbranch                                                                    | `main`                         |
| `AKTENPLAN_SYNC_INTERVAL`        | optionale Pollingsekunden; `0` deaktiviert                                    | `0`                            |
| `AKTENPLAN_WEBHOOK_ENABLED`      | GitHub Push-Webhook                                                           | `false`                        |
| `AKTENPLAN_WEBHOOK_SECRET`       | gemeinsames HMAC-Secret                                                       | leer                           |
| `AKTENPLAN_SSH_KEY_FILE`         | Pfad des read-only Deploy Keys                                                | `/run/secrets/git_deploy_key`  |
| `AKTENPLAN_SECRET_GID`           | ergänzende Containergruppe für Secret-Dateien                                 | `1000`                         |
| `AKTENPLAN_KNOWN_HOSTS_FILE`     | verifizierte GitHub-Host-Schlüssel                                            | `/run/secrets/known_hosts`     |
| `AKTENPLAN_BACKUP_RECIPIENT`     | öffentlicher age-Empfänger für verschlüsselte Backups                         | leer                           |
| `AKTENPLAN_BACKUP_IDENTITY_FILE` | privater age-Schlüssel zur Wiederherstellung                                  | `/run/secrets/backup_identity` |
| `WEBAUTHN_RP_NAME`               | angezeigter Passkey-RP-Name                                                   | `Aktenplan`                    |
| `WEBAUTHN_RP_ID`                 | Domain des Relying Party                                                      | `localhost`                    |
| `WEBAUTHN_ORIGIN`                | exakter Browser-Origin                                                        | `http://localhost:8080`        |
| `CLASSIFIER_ENABLED`             | optionale Paperless-AI-Routen                                                 | `false`                        |
| `CLASSIFIER_TOKEN`               | eigener Paperless-Dienstschlüssel                                             | leer                           |
| `MISTRAL_API_KEY`                | Mistral-Upstreamschlüssel                                                     | leer                           |
| `CLASSIFIER_MODEL`               | internes Modell                                                               | `mistral-small-latest`         |
| `CLASSIFIER_MAX_CANDIDATES`      | Höchstzahl fachlicher Suchtreffer                                             | `12`                           |
| `CLASSIFIER_ARCHIVE_MEMBERS`     | geschützte JSON-Liste zulässiger Namensbezüge                                 | `[]`                           |
| `CLASSIFIER_ALIASES`             | geschütztes JSON-Objekt für Titelnamen                                        | `{}`                           |
| `CLASSIFIER_ARCHIVE_FAMILY`      | Name der Archivfamilie für Familienbezüge                                     | leer                           |
| `CLASSIFIER_PERSONS`             | geschütztes JSON-Array mit `id`, `tag`, `display`, `names`, optional `aclTag` | `[]`                           |
| `CLASSIFIER_FAMILY_TAG`          | Personen-Tag für tatsächlich gemeinsame Familienangelegenheiten               | `Person-Familie`               |
| `CLASSIFIER_TEMPERATURE`         | explizite Temperatur beider KI-Stufen                                         | `0`                            |

`CLASSIFIER_PERSONS` enthält ausschließlich die geschützten Identitäten der Anwendung, zum Beispiel `{"id":"christoph","tag":"Person-Christoph","display":"Fischer, Christoph","names":["Christoph Fischer"],"aclTag":"ACL-Christoph"}`. Namensvarianten ohne Akzente, Doppelnamen und OCR-Schreibweisen gehören in `names`; Benutzer- und Gruppenrechte werden daraus nicht abgeleitet. `ACL-Freigabe` wird vom Klassifikator nie gesetzt. Die Identitäten gehören nicht in das Datenrepository.

Der private Deploy Key muss für die Anwendungs-UID `999` lesbar sein. Bei lokalen Bind-Mounts stellt Compose dies über die ergänzende Gruppe `AKTENPLAN_SECRET_GID` her; setze sie auf die Hostgruppe, der die Secret-Datei gehört, und verwende für den privaten Schlüssel Gruppen-Leserecht (`0640`). Der öffentliche `known_hosts`-Inhalt darf `0644` haben.

Das Datenrepository wird über SSH mit dem read-only Deploy Key abgerufen. Der HTTPS-Remote wird nicht unterstützt. Die in `.env.example` enthaltenen Werte `BENUTZER/REPOSITORY` sind durch das tatsächliche `owner/repo` zu ersetzen.

Der private Backup-Schlüssel muss für die Anwendungs-UID `999` lesbar sein, aber darf nicht im Repository oder im Backup-Archiv liegen. Die öffentliche Empfängerkennung darf in `.env` gespeichert werden. Die Laufzeitvalidierung in `src/config/env.ts` ist maßgeblich.

Details zu Einrichtung, Rotation, Tests und Grenzen des optionalen Paperless-AI-Adapters stehen in [Paperless-AI-Klassifikation](../paperless-ai-klassifikation.md).
