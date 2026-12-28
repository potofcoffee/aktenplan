# Paperless: hierarchische Dateinamenvorlage

Der Export erzeugt aus dem **aktiven, validierten Snapshot** ein Jinja-Dictionary mit allen Aktenzeichen und vollständigen benannten Elternpfaden. Die Elternbeziehungen aus dem Loader sind maßgeblich; die Struktur wird nicht aus der Schreibweise eines Aktenzeichens geraten. Weder Dokumentinhalt noch KI werden benötigt. Der Export enthält keine Dokumente, aber vertrauliche Aktenplanbezeichnungen und muss entsprechend geschützt werden.

## Export

- Angemeldet: **KI-Exporte → Paperless-Dateinamenvorlage herunterladen**.
- Automatisiert: `GET /api/exports/paperless/filename-format` über HTTPS mit optionalem, ausschließlich für diesen Leseexport gültigem Bearer-Token.
- `PAPERLESS_FORMAT_EXPORT_TOKEN` bleibt standardmäßig leer. Für die automatisierte Nutzung lokal ein starkes zufälliges Geheimnis (z. B. 32 Zufallsbytes hexadezimal, 64 Zeichen) erzeugen, getrennt von Klassifikations- und OAuth-Geheimnissen. In der privaten Aktenplan-Konfiguration setzen; niemals committen. Token kann durch Austausch widerrufen werden.
- Ohne gültige Sitzung bzw. gültiges separates Token: HTTP 401. Ohne gültigen Snapshot oder exportierbare Hierarchie: HTTP 503. Antwort: Jinja-Klartext, ETag (SHA-256), `Cache-Control: no-store`. Unveränderter Export bei passendem ETag: HTTP 304. Die URL selbst enthält kein Geheimnis.

## Namenskonvention

`Aktenzeichen_Datum Beschreibung [Dokument-ID]`; Paperless ergänzt die Dateierweiterung und bei Versionen den Versionssuffix. Der bestehende Paperless-Titel wird nicht verändert. Ein exakt übereinstimmendes Aktenzeichen-Präfix im Titel wird für den physischen Namen entfernt; vorhandene ältere Datumspräfixe, abweichende Aktenzeichen oder unpassende Kurzbeschreibungen werden nicht semantisch umgeschrieben. Solche Titel separat prüfen. Bekannte Aktenzeichen erhalten ihren vollständigen Pfad; fehlende Werte gehen nach `_Ohne-Aktenzeichen`, unbekannte nach `_Unbekanntes-Aktenzeichen`. Keine Eigentümerverzeichnisse.

Die Vorlage lehnt zu lange Verzeichniskomponenten, Pfade, doppelte Codes, fehlende Eltern und Zyklen ab. Unzulässige Zeichen in Bezeichnungen werden durch Bindestriche ersetzt. Die Vorlage ist einzeilig und wird als **roher Wert** exportiert, nicht als Shell-Skript oder unmittelbar verwendbare dotenv-Zuweisung. Die tatsächliche Konfigurationsmethode (systemd/Docker, Quoting, Variableninterpolation) muss auf dem Zielserver identifiziert und überprüft werden. Niemals heruntergeladene Vorlagen als Shell-Code ausführen.

## Kandidat herunterladen und prüfen (auf dem Paperless-Server)

Die beiden Skripte befinden sich im Repository unter `scripts/`. Sie sind Betriebswerkzeuge für den getrennten Paperless-Server, keine Aktenplan-Entwicklungsbefehle.

1. Lokales Verzeichnis mit Zugriff nur für den verantwortlichen Dienstbenutzer anlegen. Eine Header-Datei mit Modus 600 oder 400 und der einzigen Zeile `Authorization: Bearer <Token>` anlegen. Den Token nicht in die Shell-Historie oder Git schreiben.
2. Kandidat herunterladen (kein Dienstneustart, keine Metadatenänderung):

   ```bash
   bash scripts/paperless-format-fetch.sh \
     https://aktenplan.example.org/api/exports/paperless/filename-format \
     /geschuetzt/paperless-export.header \
     /geschuetzt/paperless-filename-format.jinja
   ```

   Das Skript überprüft HTTPS, HTTP-Status und den SHA-256-ETag, ersetzt nur die Kandidatendatei und überspringt unveränderte Inhalte. Keine automatische Produktivübernahme.

3. In der Python-Umgebung, mit dem Dienstbenutzer und der tatsächlichen Konfiguration von Paperless **3.6.1** eine nicht schreibende Vorschau ausführen, aus dem Verzeichnis mit manage.py. Beispiel (Pfade anpassen):

   ```bash
   PAPERLESS_PREVIEW_TEMPLATE=/geschuetzt/paperless-filename-format.jinja \
     python3 manage.py shell -c \
     'exec(compile(open("/geschuetzt/paperless-format-preview.py", encoding="utf-8").read(), "paperless-format-preview.py", "exec"))'
   ```

   Die Vorschau verwendet die native Paperless-Funktion `format_filename` unabhängig von bestehenden Speicherpfaden. Sie prüft vorhandene aktive Dokumente und deren Dateidatensätze auf Zielpfade, Kollisionen, Längen und bereits belegte Ziele. Der Bericht enthält Zähler und problematische Dokument-IDs, keine Dateinamen oder Inhalte. Fehlende und unbekannte Aktenzeichen werden gezählt und müssen geprüft werden; sie sind als separate Auffangpfade konzipiert. Vor dem produktiven Einsatz ist zusätzlich ein Test der Migration (Originale, Archivversionen, Versionen, Papierkorb und Änderungen benutzerdefinierter Felder) auf einer isolierten Kopie derselben Version zwingend.

4. Eine neue Kandidatenvorlage nach Änderungen des Aktenplans erneut beziehen und prüfen. Automatisches **Herunterladen** ist möglich, Übernahme und Dateiverschiebung erfolgen zunächst bewusst und im Wartungsfenster. Eine bloße Änderung der Vorlage verschiebt den Bestand nicht vollständig.

## Erstmalige Migration und Rückfall

- Aktuelle Paperless-Konfiguration, Speicherpfadregeln, Workflow-Referenzen und Zuordnungen je Dokument-ID inventarisieren. ACL und Eigentümer unverändert lassen. Keine inhaltliche Neuklassifizierung bereits gültiger Codes.
- Import, externe Klassifikationsprozesse und sonstige Schreibzugriffe pausieren; konsistentes Backup von Medien, Datenbank und Einstellungen anfertigen und Wiederherstellung prüfen; Sanity Checker vorab.
- Testmigration auf isolierter Kopie. Nach erfolgreicher Abnahme den rohen Export als globalen Wert `PAPERLESS_FILENAME_FORMAT` im tatsächlich verwendeten Konfigurationsmechanismus hinterlegen. Die geladene Einstellung gegen den Kandidaten prüfen. `PAPERLESS_FILENAME_FORMAT_REMOVE_NONE=false` verwenden. Alte Regeln zur Zuweisung expliziter Speicherpfade deaktivieren.
- Explizite Speicherpfadzuordnungen erst nach Aktivierung der gültigen globalen Vorlage aufheben; bestehende acht Definitionen bis zur Abnahme behalten. Globale Vorlage gilt nur ohne explizite Zuordnung.
- Nativ mit der tatsächlichen Paperless-Umgebung `python3 manage.py document_renamer` ausführen. Kein direktes `mv` der Medien. Der Renamer verschiebt Dateien und passt Datenbankpfade an; er hat keinen echten Dry-Run.
- Nach Prüfung mit `python3 manage.py document_sanity_checker` und Soll-Ist-Abgleich, Prüfsummen, Berechtigungen und Stichproben Import wieder freigeben. Alte Pfaddefinitionen separat nach Prüfung löschen.
- Rückfall: alle drei gesicherten Komponenten (Medien, Datenbank, Konfiguration) konsistent wiederherstellen, nicht nur eine Komponente zurücksetzen. Änderungsdaten und nachgelagerte Klassifizierer beachten.

## Abnahme vor Freigabe

`./aktenplan check`, CI und Tests für die Exportauthentifizierung müssen erfolgreich sein. Auf der isolierten Paperless-3.6.1-Kopie: echte Jinja-Auswertung, bekannte und unbekannte Codes, leerer Titel, bereits enthaltene Codes, Unicode und Sonderzeichen, Namenslängen, Datei- und Dokumentversionen, reiner Eigentümerwechsel, geänderter Aktenplan und automatische Verschiebung bei Feldänderung. Erst danach Produktionsmigration. Keine Annahme eines vorhandenen SSH-Zugangs aus der Aktenplan-App heraus.
