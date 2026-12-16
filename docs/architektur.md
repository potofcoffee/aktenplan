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

## Optionale Klassifikationspipeline

Der optional aktivierte Paperless-AI-Adapter nutzt denselben unveränderlichen `PlanSnapshot` wie die Suche. Pro erfolgreicher Klassifikation gibt es genau zwei Mistral-Aufrufe: zuerst Faktenextraktion mit fachlicher Orientierung an einer dynamisch aus dem Snapshot erzeugten kompakten Übersicht (nur Hauptgruppen und Sachgruppen), danach die fachliche Auswahl aus einer deterministisch erzeugten Kandidatenliste. Drei unabhängige Suchwege (hierarchisch, lexikalisch, gezielte Einzelakten) werden zusammengeführt, dedupliziert und auf konfigurierbar höchstens zwölf Kandidaten begrenzt; kein einzelner Weg belegt alle Plätze.

Die KI entscheidet semantisch anhand des Hauptanliegens. Der Programmcode garantiert formale Gültigkeit: Kandidat muss angeboten sein, Aktenzeichen muss exakt im Snapshot existieren, keine erfundenen Codes, keine unbelegte Einzelakte, keine Klassifikation bei festgestellter Mehrdeutigkeit, konsistenter Titel und gültige Metadaten. Lexikalische Gleichstände und niedrigere Scores sind keine Ablehnungsgründe. Optionale Extraktionsfehler werden deterministisch und datenschutzgerecht protokolliert repariert; kritische Fehler führen zur manuellen Prüfung oder zum technischen Fehler.

Die Extraktionsstufe erhält nur die auf 2.000 Zeichen gekürzten Metadatenhinweise und eine datensparsame Namensliste aus der geschützten Konfiguration. Die zweite Stufe erhält keine vollständigen OCR-Texte, Personennamen, Anschriften oder Beträge. Die kompakte Übersicht ist auf 12.000 Zeichen begrenzt; eine Kürzung wird im Diagnosetrace ausgewiesen. Lange OCR-Texte werden nicht still gekürzt. Beide KI-Stufen verwenden die explizit konfigurierte Temperatur (Standard 0). Details und Architekturentscheidung stehen in [Paperless-AI-Klassifikation](paperless-ai-klassifikation.md) und [ADR 0003](adr/0003-klassifikationspipeline-fachlich.md).

## Verbindliche Einschränkung

Der derzeitige Code ist ein Implementierungsstand und noch nicht produktionsbereit. Siehe Arbeitspakete in [implementierung.md](implementierung.md).
