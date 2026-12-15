# Backup und Wiederherstellung

`./aktenplan backup` erstellt ein mit [age](https://age-encryption.org/) verschlüsseltes Archiv unter `DATA_DIR/backups`. Es enthält eine konsistente SQLite-Online-Sicherung, den lokalen Git-Klon, den Marker des letzten gültigen Commits und den OAuth-Signaturschlüssel. YAML-Fachinhalte werden nicht in SQLite gespeichert.

## Einmalige Vorbereitung

1. Führen Sie `./aktenplan bootstrap` aus, wenn das Verzeichnis `secrets` noch nicht besteht.
2. Führen Sie `./aktenplan backup-keygen` aus. Das age-Schlüsselpaar wird im Docker-Entwicklungscontainer erzeugt, die öffentliche Empfängerkennung in `.env` gespeichert und die Runtime-Datei `secrets/backup_identity` mit Gruppen-Leserecht eingerichtet.
3. Sichern Sie `secrets/backup_identity` verschlüsselt und offline. Eine Wiederherstellung ist ohne diesen privaten Schlüssel nicht möglich. Den privaten Schlüssel niemals ins Repository übernehmen.
4. Starten Sie die Anwendung mit `./aktenplan restart` neu.

## Backup erstellen

`./aktenplan backup` erzeugt einen Zeitstempel im Namen. Alternativ kann ein Name angegeben werden: `./aktenplan backup --name vor-update.tar.gz.age`. Archive sind nur für den Containerbenutzer lesbar. Kopieren Sie das fertige Archiv anschließend vom Volume auf einen getrennten, gesicherten Speicher. Das Archiv allein ersetzt keine Sicherung der `.env`, des Git-Deploy-Keys, `known_hosts` und der geheimen Backup-Identität.

## Wiederherstellen

1. Kopieren Sie das Archiv in `DATA_DIR/backups`.
2. Stellen Sie sicher, dass `secrets/backup_identity` den passenden privaten age-Schlüssel enthält.
3. Führen Sie `./aktenplan restore NAME.tar.gz.age` aus. Das Kontrollskript stoppt den Webcontainer, prüft die Entschlüsselung, Archivpfade, das Format und `PRAGMA integrity_check`, ersetzt den Zustand und startet die Anwendung danach erneut.
4. Prüfen Sie `./aktenplan status`, `./aktenplan verify-local` und `./aktenplan sync`.

Führen Sie Wiederherstellungstests regelmäßig mit einer Kopie des Produktivarchivs und einem getrennten Testvolume durch. Die Anwendung benötigt danach weiterhin Zugriff auf das Datenrepository über den konfigurierten Read-only Deploy Key.
