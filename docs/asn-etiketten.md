# ASN-Etiketten für Paperless

Stand: 2026-12-18. Grundlage: GitHub-Issue #21 und [ADR 0013](adr/0013-asn-etikettengenerator.md). Die Anwendung erzeugt druckfertige A4-PDFs mit fortlaufenden ASN-Codes für Papieroriginale. Digital eingehende Dokumente benötigen keine ASN; es werden keine ASN in Paperless vergeben, reserviert oder synchronisiert.

## Profil Avery L4731REV-25

| Eigenschaft          | Wert                  |
| -------------------- | --------------------- |
| Bogenformat          | A4, 210 × 297 mm      |
| Etikettengröße       | 25,4 × 10 mm          |
| Spalten × Zeilen     | 7 × 27                |
| Etiketten pro Bogen  | 189                   |
| Horizontaler Abstand | 2,5 mm                |
| Vertikaler Abstand   | 0 mm                  |
| Linker / oberer Rand | 8,5 mm / 13,5 mm      |
| Ecken                | abgerundet (ca. 1 mm) |
| Softwarecode / ArtNr | L4731 / L4731REV-25   |

Das Etikettenprofil wird in der Oberfläche als Auswahlliste angeboten; derzeit ist `Avery L4731REV-25 (25,4 x 10 mm)` verfügbar. Es bestimmt Bogengröße, Etikettenmaße, Spalten/Zeilen, Abstände, Ränder und damit die Positionen und den Seitenwechsel.

Geprüfte Quellen: [Avery UK](https://www.avery.co.uk/product/removable-mini-multipurpose-labels-temporary-labelling-254-x-10mm-white-4725-labels), [Avery AE](https://www.avery.ae/product/multipurpose-removable-labels-l4731rev-25), [Avery-Broschüre (PDF)](https://media.distrelec.com/Web/Downloads/_b/ro/L4731REV-25_eng_bro.pdf) und die verbreitete Avery-Vorlagendefinition `4731: (7, 27, (25.4, 10.0), (2.5, 0.0), (8.5, 13.5))`. Die 0,2 mm Restbreite bleiben ungenutzt; es wird nicht skaliert. Weitere Profile können in `src/asn/profiles.ts` ergänzt werden, ohne die PDF-Erzeugung zu ändern.

## Bedienung

1. Passkey-anmelden und **ASN-Etiketten** in der Werkzeugnavigation öffnen.
2. Etikettenprofil und Modus aus der jeweiligen Auswahlliste wählen. Das Präfix ist standardmäßig `ASN` und kann auf 1–10 alphanumerische Zeichen geändert werden; die fortlaufende Nummer bleibt sechsstellig mit führenden Nullen. Danach Start-ASN (1–999999), Anzahl (1–10000) und Startposition (0–188) eingeben.
3. X-/Y-Versatz in mm eingeben. **Positiv bedeutet rechts/unten**, negativ links/oben. Der Versatz wird unabhängig von der Skalierung angewendet.
4. QR-Größe (5–9 mm, inklusive Ruhezone) und Ruhezone (4–8 Module) einstellen. Die Ruhezone wird nie unter vier Module verkleinert; eine Überschreitung des nutzbaren Etikettenbereichs wird als Fehler gemeldet. Die Fehlerkorrekturstufe ist fest `M`.
5. Optional **Zweizeiliger Text** aktivieren: Dann steht das Wort „SCAN“ in kleiner Schrift über der lesbaren Nummer. Die Checkbox ist standardmäßig aus; dann bleibt der Text wie bisher einzeilig. Die Option gilt für alle Modi und verändert den QR-Inhalt nicht.
6. **PDF erzeugen** herunterladen. Die Werte werden optional im Browser gespeichert (`localStorage`) und beim nächsten Besuch wiederhergestellt; die Checkbox wird dabei ebenfalls berücksichtigt.

Es gibt drei Modi:

- `druck`: nur QR-Code und menschenlesbare ASN, ohne Marken – für den Etikettendruck.
- `vorschau`: zusätzlich Etikettenumrisse, Referenzkreuze und ein 100-mm-Maßstab.
- `kalibrierung`: ein Bogen mit einem Mustercode an der Startposition, Umrissen, Referenzmarken und Maßstab zum Ausdruck auf Normalpapier.

## Druck und Kalibrierung

- Immer **100 %** beziehungsweise **tatsächliche Größe** drucken; „An Seite anpassen" deaktivieren.
- Kalibrierungsbogen auf Normalpapier ausdrucken. Die Referenzkreuze an den Bogen- und Etikettenecken und der 100-mm-Maßstab zeigen, ob der Drucker skaliert oder verschiebt.
- Versatz messen: Der Abstand zwischen Sollmarke und gedruckter Marke ist der Korrekturwert. Positive Werte verschieben nach rechts/unten. Zuerst die Skalierung am Maßstab korrigieren, dann den Versatz; beides ist unabhängig.
- Danach einen kleinen Etikettensatz drucken und mit einem Smartphone oder 300-dpi-Scanner decodieren, bevor eine große Menge gedruckt wird. Die QR-Codes enthalten genau `<Präfix>000001`, `<Präfix>000002` usw., standardmäßig `ASN000001`, `ASN000002`.
- Der physische Testdruck am realen Drucker und der anschließende Paperless-Import bleiben manuelle Abnahmeschritte. Es gibt keine automatische Übernahme in Paperless.

## Sicherheit und Daten

Alle Routen (`/asn`, `/asn/pdf`, `/asn/kalibrierung`) sind passkey-geschützt; Formularaktionen prüfen Herkunft oder CSRF-Token. Die PDFs werden serverseitig aus reinen Zahlen erzeugt; es werden keine Dokumentinhalte, Personendaten oder Paperless-Zugangsdaten verarbeitet. Antworten sind `Cache-Control: no-store`.

## Abhängigkeiten und Lizenzen

| Paket     | Version | Lizenz     | Zweck                                   |
| --------- | ------- | ---------- | --------------------------------------- |
| `qrcode`  | 1.5.4   | MIT        | QR-Matrix mit Fehlerkorrekturstufe M    |
| `pdf-lib` | 1.17.1  | MIT        | Serverseitige A4-Vektor-PDF             |
| `pngjs`   | 7.x     | MIT        | PNG-Einlesen in Tests (nur Entwicklung) |
| `jsqr`    | 1.4.0   | Apache-2.0 | QR-Decodierung in Tests                 |

Poppler (`pdftoppm`) wird ausschließlich im Developcontainer zum Rendern der Test-PDFs bei 300 dpi installiert; das Produktionsimage enthält es nicht. Alle Lizenzen sind mit GPL-3.0-or-later vereinbar. Es wurde kein fremder Generatorcode übernommen.

## Prüfung

`./aktenplan check` umfasst Formatierung, Lint, Typprüfung, Unit-Tests und Build. Die Tests unter `test/asn/` prüfen Geometrie, Startposition und Seitenwechsel, Vorzeichenkonvention, Grenzwerte sowie das Decodieren der gerenderten PDFs bei 300 dpi inklusive Versatz und Kalibrierungsbogen. Die zweizeilige Option wird über die Textzeilen-Positionen und den PDF-Text („SCAN“ nur bei aktivierter Option) sowie das Decodieren im zweizeiligen Modus geprüft; `test/asn/routes.test.ts` prüft Authentifizierung, Herkunft, CSRF, PDF-Header und die Ablehnung unbekannter Optionswerte.
