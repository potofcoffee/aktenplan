# ADR 0002: Client-ID-Metadatenabruf deaktiviert

- Status: angenommen
- Datum: 2026-12-15

## Kontext

Der OAuth-Provider kann Client-ID-Metadaten abrufen, wenn `client_id` eine URL ist. Der Provider bietet eine synchrone Zulassungsfunktion vor dem Abruf. Eine Prüfung von Schema und Hostnamen kann DNS-Rebinding oder einen öffentlichen Namen, der auf eine private IP-Adresse zeigt, nicht zuverlässig ausschließen.

## Entscheidung

CIMD bleibt deaktiviert. Stattdessen wird die standardisierte Dynamic Client Registration (DCR) bereitgestellt. Dadurch führt eine OAuth-Anfrage keinen vom Client kontrollierten Metadatenabruf durch.

## Folgen

OAuth Discovery meldet `client_id_metadata_document_supported: false`. Clients müssen DCR verwenden. Die Kompatibilität mit ChatGPT, Codex und weiteren realen Clients muss an einem erreichbaren HTTPS-Endpunkt geprüft werden.
