# Entwurf: optionaler Paperless-AI-Klassifikationsdienst

## Ziel und Grenzen

Aktenplan bietet optional einen eng begrenzten OpenAI-kompatiblen Endpunkt für Paperless-AI 4.11.0. Der Dienst liest OCR nur während des Requests, verwendet den validierten aktiven YAML-Snapshot und übermittelt notwendige Fakten an Mistral. Paperless-AI bleibt für Dokumentzugriff und Speicherung verantwortlich. Keine Änderung an Paperless-AI, Produktion oder privaten Daten; keine automatische Verarbeitung, dauerhafte OCR-Speicherung oder Schreibberechtigung am Git-Repository.

## Ansätze

- Ein vollständiger Proxy zu Mistral wäre einfacher, würde aber externe Requests/Funktionen freigeben und könnte keine Aktenplankorrektheit garantieren.
- Ein direkter Paperless-Speicheradapter würde Kopplung, Zugriffsrechte und Speicher-Seiteneffekte einführen.
- Gewählt: isolierte Fachlogik mit injizierbarem Modellclient und PlanService, plus zwei nur bei Aktivierung registrierte Fastify-Routen. Die Auswahl wird serverseitig gegen den pro Request festgehaltenen Snapshot validiert.

## Ablauf und Entscheidungen

Parser (Paperless-Rahmen) → Faktenextraktion → mehrere Aktenplansuchen → unabhängige Evidenzprüfung → Auswahl aus begrenzten Kurz-IDs → exakte Snapshot-Auflösung → Titel und erlaubte Paperless-Felder. Unklare Fälle liefern `classification_review_required`. Profil 1 verlangt `title`, `document_date` und das konfigurierte Textfeld Aktenzeichen. Namen/Aliase kommen ausschließlich aus geschützter Konfiguration. Erforderliche Metadatenwerte und Feldregeln kommen aus dem Request-Vertrag. Externe Modell-URL, Schemas und Funktionen sind nicht frei wählbar.

## Grenzen und Risiken

Lokale simulierte Modellantworten belegen keinen Live-Modellzugang oder Klassifikationsgüte. Die veröffentlichte Paperless-AI-Referenz wird verwendet, da keine Referenzkopie im Checkout liegt. Der reale Playground-Lauf, echte Mistral-Kontingente, TLS/HTTPS und Speicherung in einer isolierten Paperless-Testinstanz bleiben Betriebsprüfungen. Kein Code kann die Teilfehler beim Paperless-Speichern vollständig verhindern.
