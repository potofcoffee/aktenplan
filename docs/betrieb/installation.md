# Installation

1. Docker Engine und Compose Plugin installieren und starten.
2. `./aktenplan bootstrap` ausführen; `.env` aus `.env.example` prüfen und starkes `APP_SECRET`, öffentliche URL, RP-ID und Origin eintragen.
3. Im privaten Datenrepository unter **Settings → Deploy keys → Add deploy key** den öffentlichen Schlüssel hinterlegen. **Allow write access** muss ausgeschaltet bleiben. Den privaten Schlüssel als `secrets/git_deploy_key` speichern, niemals committen, und `AKTENPLAN_SECRET_GID` auf die Gruppe der Datei setzen. Die Datei muss für diese Gruppe lesbar sein (`0640`); Compose fügt diese Gruppe dem unprivilegierten Anwendungsprozess hinzu.
4. GitHub SSH Host-Key-Fingerabdruck über die offizielle GitHub-Dokumentation unabhängig verifizieren und den bekannten Host-Key im OpenSSH-Format in `secrets/known_hosts` eintragen. `AKTENPLAN_KNOWN_HOSTS_FILE` muss auf diesen Containerpfad zeigen. `StrictHostKeyChecking=yes` bleibt aktiv; kein `ssh-keyscan` zur Laufzeit.
5. Datenrepository, Branch und vollständige Repository-ID in `.env` setzen.
6. Einen Reverse Proxy mit TLS vor den Container setzen. `APP_URL` und `WEBAUTHN_ORIGIN` müssen `https://aktenplan.example.org` und `WEBAUTHN_RP_ID` muss `aktenplan.example.org` entsprechen. Der Produktionscontainer bindet `HOST_PORT` ausschließlich an `127.0.0.1`; der Reverse Proxy greift über diesen Loopback-Port zu.
7. `./aktenplan up`, dann `./aktenplan status` und `./aktenplan logs`.
8. Vor Freigabe Administrationskonto, Einladungsflow, Backups, Firewall und externe TLS-Prüfung validieren.

Ein erster lokaler Datenabgleich lässt sich mit `./aktenplan sync` auslösen. Der Befehl meldet den aktivierten Commit, ohne YAML-Inhalte auszugeben.

## Git-basierter Produktionsbetrieb

Das Anwendungsrepository ist öffentlich und wird auf dem Produktionshost per HTTPS geklont. `.env` und `secrets/` sind ausgeschlossen vom Git-Repository. Das SQLite-Datenbankvolume heißt durch die feste Compose-Projektkennung `private-aktenplan_aktenplan-data`; Quellbaumwechsel und Git-Updates verwenden dasselbe Volume.

Für eine bestehende Installation ohne Git-Checkout einmalig vom lokalen Checkout auf `main` ausführen:

```bash
./aktenplan prod git-install benutzer@produktionshost
```

Der Befehl verlangt einen sauberen, zu `origin/main` passenden Checkout. Er erstellt zuerst ein verschlüsseltes Anwendungsbackup, klont den aktuellen `main`-Stand, übernimmt `.env` und `secrets/` bytegetreu und prüft das persistente Compose-Volume. Vor dem Start bleibt der alte Installationsbaum als Rollback-Kopie mit Modus 700 erhalten. Bei einem fehlgeschlagenen Build oder Healthcheck wird versucht, diese Version wiederherzustellen.

Weitere Updates lassen sich vom lokalen Rechner aus starten:

```bash
./aktenplan prod update benutzer@produktionshost
```

Oder direkt auf dem Produktionshost im Git-Checkout `./aktenplan prod update` ausführen. Der Befehl aktualisiert `main` ausschließlich per Fast-Forward, bricht bei geänderten getrackten Dateien ab, baut das Image neu und startet Compose. `.env`, `secrets/` und das Datenvolume werden nicht durch Git aktualisiert.

## Beispiel für Caddy auf demselben Host

Der DNS-A-Eintrag der Subdomain muss auf den Server zeigen und TCP 80/443 müssen für Caddy erreichbar sein. Bei `HOST_PORT=18120` genügt folgender zusätzliche Site-Block in der Host-Caddy-Konfiguration:

```caddyfile
aktenplan.example.org {
    reverse_proxy 127.0.0.1:18120
}
```

Caddy beschafft und erneuert das TLS-Zertifikat automatisch. Den Caddyfile vor dem Neuladen validieren, anschließend den Dienst neu laden und `https://aktenplan.example.org/health` prüfen. Der Health-Endpunkt enthält nur Betriebsstatus und den aktiven Commit; Fachansichten bleiben passwortlos gesperrt, bis der erste Passkey-Benutzer angelegt wurde.
