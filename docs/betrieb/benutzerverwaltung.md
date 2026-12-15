# Benutzerverwaltung

Konten sollen ausschließlich über kurzlebige, signierte und einmalig verwendbare Einladungen entstehen. Anmeldung erfolgt ausschließlich mit Passkeys. Angemeldete Personen können unter `/konto` zusätzliche Passkeys einrichten, einzelne Passkeys widerrufen und MCP-Freigaben sofort zurücknehmen. Der letzte aktive Passkey eines Kontos kann nicht selbst widerrufen werden.

Einladung erzeugen: `./aktenplan invite`. Beim ersten angelegten Konto wird automatisch die Administratorrolle vergeben. Weitere Einladungen können mit `./aktenplan invite --admin` ein Administratorkonto erzeugen. Konten anzeigen: `./aktenplan users`. Ein Konto sperren: `./aktenplan users --revoke BENUTZER-ID`; dadurch werden Sitzungen und OAuth-Freigaben dieses Kontos widerrufen. Administratorrechte vergeben: `./aktenplan users --grant-admin BENUTZER-ID`. Diese Verwaltungsbefehle setzen Zugriff auf den Docker-Host voraus.

## Wiederherstellung

Geht eine Person von allen Passkeys verloren, sperrt eine administrative Person das alte Konto mit `./aktenplan users --revoke BENUTZER-ID` und erzeugt eine neue Einladung. Die Person richtet damit ein neues Konto und einen Passkey ein. OAuth-Freigaben des alten Kontos werden dabei ebenfalls widerrufen. Für den Notfallzugang zur Hostverwaltung sind Docker- und Backup-Schlüssel getrennt und offline aufzubewahren.
