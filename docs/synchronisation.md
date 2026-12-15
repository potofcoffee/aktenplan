# Datensynchronisation

Git-Repository im persistenten Docker-Volume, ausschließlich lesender Deploy Key. Beim Start letzten gültigen Commit laden und Remote-Abgleich versuchen. Danach primär GitHub-Push-Webhook; manueller Abgleich über ./aktenplan sync. Polling optional, AKTENPLAN_SYNC_INTERVAL=0 standardmäßig.

## Webhook
POST /webhooks/github, HTTPS, GitHub-Secret aus sicherer Konfiguration. HMAC-SHA256 über unveränderten Request-Body prüfen, konstantzeitlicher Vergleich; fehlende oder falsche Signatur ablehnen. Repository-Identität und refs/heads/<konfigurierter Branch> prüfen. Nur Push löst Sync aus; Ping kann bestätigt werden. Größenlimit, Rate Limit, Delivery-ID-Deduplizierung. Keine Fachinhalte in Antwort oder Logs. Webhook-Payload niemals als Git-URL oder Shell-Befehl verwenden.

Nach erfolgreicher Prüfung Job dauerhaft vormerken, zeitnah 202 zurückgeben. Synchronisation serialisieren; weitere Pushes während eines Laufs zusammenfassen und danach erneut fetch ausführen. Git fetch gegen konfigurierte Quelle, Kandidaten-Commit getrennt validieren, Suchindex bauen, gültigen Commit persistent markieren und Snapshot atomar aktivieren. Letzten gültigen Commit auch nach Neustart verfügbar halten. Begrenzte Wiederholungen mit Backoff bei temporären Fehlern; Fehlerstatus anzeigen. Kein automatisches Polling als versteckter Fallback.

## Einrichtung
Im Datenrepository Settings > Webhooks > Add webhook: Payload URL https://<Portal>/webhooks/github, Content type application/json, gemeinsames zufälliges Secret, SSL verification aktiv, nur Push events. Secret nicht committen. Bei privater Netzwerkanbindung muss der Endpoint für GitHub erreichbar sein. Verpasste Zustellungen manuell erneut senden oder ./aktenplan sync ausführen.

## Tests
Ungültige Signatur, falsches Repository, falscher Branch, doppelte Delivery-ID, parallele Pushes, Neustart während Job, Netzwerkfehler, ungültige YAML und Wiederherstellung des letzten gültigen Stands.
