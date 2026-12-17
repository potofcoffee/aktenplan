# Entwicklung und Tests

Hostseitig werden Docker Engine und das Compose-Plugin benötigt; Node.js muss nicht installiert sein. Sämtliche Befehle laufen über `./aktenplan`.

## Qualitätsbefehle

- `./aktenplan npm install`: Abhängigkeiten über den Docker-Entwicklungscontainer installieren.
- `./aktenplan lint`: ESLint und Prettier prüfen.
- `./aktenplan typecheck`: TypeScript im Strict Mode prüfen.
- `./aktenplan test`: Unit-Tests im Docker-Container ausführen.
- `./aktenplan check`: Formatierung, Lint, Typprüfung, Unit-Tests und Build ausführen.
- `./aktenplan e2e`: eine isolierte Docker-Testumgebung mit synthetischen YAML-Daten und HTTPS hochfahren und Playwright-/axe-Tests starten; danach wird die Umgebung entfernt.

Die Paperless-AI-Klassifikation wird mit synthetischen YAML-Snapshots und simulierten Modellantworten getestet. Neben dem Paperless-AI-4.11.0-Vertrag prüfen fachliche Regressionen Befundbericht, Mietvertrag, Gehaltsabrechnung mit lexikalischem Gleichstand, Normalisierungen, Personenauflösung, Einzelakten, Mehrdeutigkeit, erfundene Codes, Identifikationsnummern, Diagnose-Redaktion und die tatsächlich gesendete Provider-Temperatur. Separate Tests prüfen die dreistufige Extraktionsvalidierung mit dynamischer Sachgruppen-Enum, überlangen und gemischten Vorschlägen, allen optionalen Listen sowie der getrennten Diagnoseausweisung. Issue #18 ergänzt synthetische Regressionen für Datumsrollen und OCR-Belege, ungültige und widersprüchliche Datumswerte, die datumsfreie Titelvariante, den leeren `document_date`-Wert samt Enum-Prüfung, den unveränderten `created`-Wert sowie die HTTP-Codes 200/422/503. Issue #20 ergänzt synthetische Regeln und Gehaltsmitteilungen für die Ableitung des Monatsersten, die Ablehnung mehrdeutiger Perioden, das Vorrangverhalten expliziter Daten, die gemeinsame Paperless-AI-/Playground-Ausgabe und die strikte YAML-Validierung der optionalen Regeldatei. Issue #19 ergänzt synthetische Tests für mehrere Postfächer, verschlüsselte Geheimnisse, quellkennungsgenaue Registries, Postfachrouten mit Sitzungs-/Admin-/CSRF-Prüfung und die konfigurierbare KI-Basis-URL. Issue #21 prüft die Etikettengeometrie, Startposition und Seitenwechsel, X/Y-Versatz, Grenzwerte und die QR-Decodierung aus mit `pdftoppm` bei 300 dpi gerenderten PDFs; Poppler ist dafür nur im Entwicklungscontainer installiert. Diese Tests prüfen keine Qualität oder Verfügbarkeit des echten KI-Modells. Für den aktuellen Browserprüfstand und die offenen Live-Prüfungen siehe [Paperless-AI-Klassifikation](paperless-ai-klassifikation.md#lokale-abnahme-und-offene-live-prüfungen).

- `./aktenplan npm audit --audit-level=high`: Abhängigkeiten auf bekannte Schwachstellen prüfen.
- `./aktenplan prod build`: Produktionsimage lokal reproduzierbar bauen.

Die YAML-Fixtures enthalten ausschließlich synthetische Daten. Vier Browserprüfungen bestehen einschließlich axe-Barrierefreiheit, anonymen Zugriffssperren, geschützten Druckansichten und OAuth-/MCP-Discovery. Der Klassifikations-Playground wird im Passkey-Browserlauf auf axe und mobile Darstellung geprüft. Der vollständige Passkey-OAuth-Lauf bleibt nach Consent ohne Callback rot. Externe Interoperabilität mit ChatGPT und Codex, ein echter GitHub-Push-Webhook und Produktionsproxy-Abnahme bleiben offen.
