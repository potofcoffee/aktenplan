# Architektur

## Vertrauensgrenzen

```text
Browser / MCP-Client
  -> HTTPS Reverse Proxy
  -> Fastify SSR / OAuth / MCP
     -> SQLite: Konten, Passkeys, Sessions, OAuth und Betriebsjobs
     -> unveränderlicher PlanSnapshot (gemeinsame API-Basis)
        -> persistenter read-only Git-Klon (YAML)
```

Der YAML-Git-Stand ist die einzige fachliche Quelle. SQLite darf keine Aktenplandaten oder Suchkopien persistieren. Aus einem vollständig validierten Kandidaten werden Snapshot und Suchindex gemeinsam erstellt; Aktivierung muss atomar sein. Ein ungültiger Kandidat darf den letzten gültigen Stand nicht ersetzen.

## Laufzeit und UI

Fastify bedient serverseitig gerenderte HTML-Seiten und geschützte Exportformate. Bootstrap 5 ist das einzige UI-Framework. JavaScript ergänzt Passkey-Abläufe, Kopieren, Dark Mode und Drucken; Suche und Fachnavigation bleiben serverseitig nutzbar.

## Sicherheit

Passkey-only Anmeldung, ablaufende einmalige Einladungen, sichere Sitzungen, Same-Origin-Prüfungen für Änderungen, Rate Limits und no-store für geschützte Antworten. Der Webhook authentifiziert unveränderte Bytes per HMAC-SHA256 und gleicht Repository sowie Branch mit der Konfiguration ab. Git wird mit festem Remote und getrennten Argumenten ausgeführt.

`GET /aktenplan.prompt.txt` ist eine gezielte Ausnahme vom Passkey-Schutz: ein HMAC-SHA-256 über Endpunkt und `keywords`-Variante autorisiert den Abruf als dauerhaft gültiger Bearer-Link. Unbekannte oder doppelte Parameter werden abgelehnt. Die vollständige URL wird nur in der angemeldeten Exportoberfläche dargestellt; Request-URLs sind in Anwendungslogs redigiert. Der Text wird pro Snapshot und Variante im Arbeitsspeicher gecacht, der ETag aus dem Antwortinhalt gebildet. Ein neuer Snapshot bekommt automatisch einen eigenen Cacheeintrag; es gibt keinen zusätzlichen Git-Abruf pro Anfrage.

## Verbindliche Einschränkung

Der derzeitige Code ist ein Implementierungsstand und noch nicht produktionsbereit. Siehe Arbeitspakete in [implementierung.md](implementierung.md).
