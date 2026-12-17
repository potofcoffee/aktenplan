# ADR 0008: Quellenübergreifende Ablage-Orchestrierung (Issue #9, Teil 1)

- Status: angenommen
- Datum: 2026-12-17
- Bezug: GitHub-Issue #9

## Kontext

Issue #9 ist eine Roadmap mit sechs Meilensteinen. Der aktuelle Repository-Stand enthält bereits eine fachlich geprüfte V3.1-Klassifikationspipeline (`src/classifier/`), einen validierten YAML-Aktenplan als maßgebliche Quelle der Aktenzeichen, SQLite für Betriebsdaten, Passkey-Anmeldung, OAuth/MCP und ein Lernzentrum. Es gibt jedoch keine quellenneutrale Schnittstelle, keine persistente Auftragsverwaltung, keine Freigabe-/Trockenlaufkette und keine Audit-Spur für Ablageaktionen. Der Issue verlangt ausdrücklich, Meilensteine vor der Umsetzung in Teil-Issues zu zerlegen und mit dem tatsächlichen Repository-Stand abzugleichen.

## Entscheidung

1. **Gemeinsame Klassifikation zuerst.** Neue, quellenneutrale Informationsobjekte (`InformationObject`) mit Profilen `dokument`, `email`, `datei`, `anhang` werden in die bestehende Pipeline überführt. Es wird keine zweite Klassifikationsimplementierung eingeführt. Inhalte sind ausnahmslos unvertrauenswürdige Daten und werden in der Eingabe explizit begrenzt und gekennzeichnet.
2. **Aktenzeichen nur aus dem Snapshot.** Jedes Ergebnis wird erneut gegen `PlanService.snapshot.byCode` des aktiven Aktenplans geprüft. Unbekannte Codes und Codes ohne konkrete Einzelakte führen zur manuellen Prüfung. Der Ablagepfad wird ausschließlich aus Code und bereinigter Bezeichnung der Hierarchy abgeleitet.
3. **Deterministische Aktionsplanung.** Die KI liefert keine Aktionen. Regeln aus Strategie, Zielverfügbarkeit, Freigabe und Trockenlauf bestimmen, welche Aktionen überhaupt gebildet und ausgeführt werden. Ohne ausdrückliche Freigabe werden keine Zielsysteme verändert; ein Trockenlauf benötigt keine Freigabe.
4. **Persistente Auftragsverwaltung.** SQLite speichert Aufträge, geplante Aktionen und ein Audit-Log, aber niemals Inhalte oder Zugangsdaten. Reservierte Aufträge werden nach Neustart wieder aufgenommen. Idempotenz über eindeutige Quellreferenz plus Zweck, exponentiellem Backoff, Prüfpunkten, Priorisierung laufender Archivpflege vor Altbeständen sowie Pause/Fortsetzen/Abbruch.
5. **Bestehende Sicherheitsgrenzen.** Die Verwaltung läuft ausschließlich passkey-geschützt mit Same-Origin-Prüfung und CSRF-Token. MCP erhält nur lesende Auftragswerkzeuge im bestehenden Scope `aktenplan.read`; schreibende MCP-Werkzeuge benötigen einen eigenen Freigabescope und sind zurückgestellt.
6. **Realer, begrenzter Zieladapter.** Für lokale Text-/E-Mail-Dateien werden ein Quelladapter mit Pfadeindämmung und ein Zieladapter mit Hash-Dublettenprüfung, Kollisionsbenennung und Quelleralterung implementiert. Paperless, Gmail, IMAP und NAS-Wege bleiben eigene Teil-Issues, weil dort externe Zugangsdaten und Oberflächen nötig sind.

## Alternativen

Eine vollständige Implementierung aller sechs Meilensteine in einem Schritt wurde verworfen: Gmail/IMAP benötigen externe OAuth-Anmeldungen, Paperless einen eigenen API-Zugang und die File-/MCP-Schreibpfade eigene Freigabemodelle. Eine Speicherung der Inhalte in SQLite wurde verworfen, weil die Quellen die maßgeblichen Speicherorte bleiben. Ein eigenes Klassifikationsmodell wurde verworfen, weil die vorhandene Pipeline fachlichregressionsgeprüft ist.

## Folgen

Die Funktion ist standardmäßig deaktiviert (`ABLAGE_ENABLED=false`). Ohne Konfiguration entstehen keine Aufträge und keine Netzwerkaufrufe. Die Dateiablage erfordert ausdrücklich konfigurierte, absolute Quell- und Zielverzeichnisse. Die Oberfläche `/auftraege` ist nur für angemeldete Personen erreichbar; ohne Aktivierung liefert sie 404.

## Verifikation

40 neue Unit-Tests prüfen Normalisierung, Snapshot-binding, Aktionsplanung, Speicher-Idempotenz und Wiederaufnahme, Arbeiterverhalten inklusive Abbruch und Fehlerbackoff, Pfadeindämmung und Dubletten der Dateiadapter sowie abgesicherte HTTP-Routen. `./aktenplan check` besteht vollständig.

## Ergänzung: Meilensteine 2–6

- **Limits und Scheduler.** Batchgröße, Parallelität, geschätztes Tokenlimit und Tagesbudget sind konfigurierbar. Der Scheduler meldet nur Objekte aus ausdrücklich konfigurierten Eingangsbereichen als `eingang`; Altbestände bleiben manuell. Verbrauch und geschätzte Kosten erscheinen in Auftrag, Oberfläche und MCP.
- **Schreibende MCP-Werkzeuge.** Statt den Lese-Scope auszuweiten, gibt es einen eigenen Endpunkt `/mcp/verwaltung` mit dem Scope `aktenplan.verwalten`, der nur bei `ABLAGE_MCP_SCHREIBEN=true` registriert wird. Auch dort gilt Trockenlauf als Standard und Freigaben setzen Administratorrecht voraus. Der Consent speichert ausschließlich tatsächlich erteilte Resource-Scopes; bestehende Freigaben werden nicht stillschweigend erweitert.
- **Externe Adapter.** Gmail nutzt OAuth mit PKCE, arbeitet nur in archivierten Bereichen oder benannten Labels, erzeugt hierarchische Labels aus dem Aktenplan und löscht nie. IMAP nutzt TLS, prüft UIDVALIDITY und verschiebt ausschließlich in abgeleitete Ordner. Paperless wird über die REST-API mit Speicherpfaden, Custom Fields und Verifikation angebunden; es gibt keine direkten Medienzugriffe. Die Dateiquelle unterstützt zusätzlich PDF-Textextraktion und gemountete NAS-Verzeichnisse.
- **Zugangsdaten.** Verschlüsselung erfolgt mit AES-256-GCM und HKDF aus einem separaten Geheimnis, nicht mit einer selbst entworfenen Kryptografie. Die Aktenansicht zeigt quellenübergreifende Metadaten, sperrt eingeschränkte Einträge aber für Nicht-Administratoren.
- **Verifikation.** 21 zusätzliche Unit-Tests prüfen Verschlüsselung und Manipulation, Paperless-Zuordnung und Dubletten, Gmail-OAuth/PKCE sowie Ausschlussregeln, IMAP-UIDVALIDITY, Freigabe- und Limitverhalten. `./aktenplan check` besteht mit 252 Tests vollständig.
