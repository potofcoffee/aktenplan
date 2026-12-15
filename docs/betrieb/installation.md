# Installation

1. Docker Engine und Compose Plugin installieren und starten.
2. `./aktenplan bootstrap` ausführen; `.env` aus `.env.example` prüfen und starkes `APP_SECRET`, öffentliche URL, RP-ID und Origin eintragen.
3. Im privaten Datenrepository unter **Settings → Deploy keys → Add deploy key** den öffentlichen Schlüssel hinterlegen. **Allow write access** muss ausgeschaltet bleiben. Den privaten Schlüssel als `secrets/git_deploy_key` speichern, niemals committen, und `AKTENPLAN_SECRET_GID` auf die Gruppe der Datei setzen. Die Datei muss für diese Gruppe lesbar sein (`0640`); Compose fügt diese Gruppe dem unprivilegierten Anwendungsprozess hinzu.
4. GitHub SSH Host-Key-Fingerabdruck über die offizielle GitHub-Dokumentation unabhängig verifizieren und den bekannten Host-Key im OpenSSH-Format in `secrets/known_hosts` eintragen. `AKTENPLAN_KNOWN_HOSTS_FILE` muss auf diesen Containerpfad zeigen. `StrictHostKeyChecking=yes` bleibt aktiv; kein `ssh-keyscan` zur Laufzeit.
5. Datenrepository, Branch und vollständige Repository-ID in `.env` setzen.
6. Reverse Proxy mit TLS vor den Container setzen; `APP_URL`, `WEBAUTHN_ORIGIN` und `WEBAUTHN_RP_ID` müssen zum öffentlichen Host passen.
7. `./aktenplan up`, dann `./aktenplan status` und `./aktenplan logs`.
8. Vor Freigabe Administrationskonto, Einladungsflow, Backups, Firewall und externe TLS-Prüfung validieren.

Ein erster lokaler Datenabgleich lässt sich mit `./aktenplan sync` auslösen. Der Befehl meldet den aktivierten Commit, ohne YAML-Inhalte auszugeben.
