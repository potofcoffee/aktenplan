# ADR 0013: Serverseitiger ASN-Etikettengenerator mit Druckkalibrierung

- Status: angenommen
- Datum: 2026-12-17
- Bezug: GitHub-Issue #21

## Kontext

Für die physische Ablage von Papieroriginalen parallel zu Paperless-ngx werden fortlaufende ASN-Etiketten benötigt. Der bisherige externe Generator liefert keine unabhängige horizontale Druckkorrektur; beim Avery L4731REV-25 wurde der untere linke QR-Positionsmarker durch die abgerundete Etikettenecke abgeschnitten und war selbst bei 600 dpi nicht decodierbar.

## Entscheidung

1. Die Erzeugung erfolgt als authentifizierte Funktion in der bestehenden Fastify-Anwendung mit Bootstrap-Oberfläche. Es gibt kein separates Python-Tool. Die A4-PDF wird vollständig serverseitig erzeugt; die Browser-Drucklayouts bleiben unberührt. Druckhinweis: 100 % / tatsächliche Größe.
2. Das Profil Avery L4731REV-25 ist nach Herstellerangaben typisiert: 25,4 × 10 mm, 7 Spalten × 27 Zeilen = 189 Etiketten pro A4-Bogen, 2,5 mm horizontaler Abstand, 0 mm vertikaler Abstand, 8,5 mm linker und 13,5 mm oberer Rand, abgerundete Ecken. Weitere Profile lassen sich ergänzen.
3. QR-Codes enthalten `ASN000001` fortlaufend mit konfigurierbarer Startnummer, Anzahl und Startposition auf angebrochenen Bögen. Die menschenlesbare ASN steht daneben; optional kann sie zweizeilig mit „SCAN“ in kleiner Schrift darüber gedruckt werden (Standard aus). Es gibt keine Datenbank, keine automatische Vergabe in Paperless und keine Reservierung.
4. X- und Y-Korrektur sind unabhängig in mm mit positiv rechts/unten konfigurierbar. QR-Größe und Ruhezone in Modulen sind einstellbar; die Ruhezone beträgt mindestens vier Module und wird niemals stillschweigend verkleinert. Die Fehlerkorrekturstufe ist fest `M`. Layoutüberschreitungen werden als Fehler oder Warnung gemeldet. Korrekturwerte können lokal im Browser gespeichert werden.
5. Es werden drei Modi unterschieden: `druck` ohne Marken, `vorschau` mit Etikettenumrissen, Referenzmarken und 100-mm-Maßstab sowie `kalibrierung` mit einem Mustercode auf Normalpapier. Versatz und Skalierung sind dadurch getrennt korrigierbar.
6. Abhängigkeiten: `qrcode` und `pdf-lib` (beide MIT) zur Laufzeit, `pngjs` (MIT) und `jsqr` (Apache-2.0) sowie Poppler im Entwicklungscontainer für die decodierenden 300-dpi-Tests. Es wurde kein fremder Code ungeprüft übernommen.

## Alternativen

Ein Browser-Druck über CSS wurde verworfen, weil Skalierung und Seitenränder je Browser und Drucker variieren. Ein separates Python-Werkzeug widerspricht der Docker-only-Vorgabe und der vorhandenen Authentifizierung. Ruhezone unter vier Modulen oder eine Still-Schrunken-Logik wurde verworfen, weil genau das beobachtete Decodierproblem entsteht. Eine feste Mistral-/Fremd-API-Anbindung besteht hier nicht; es werden ausschließlich lokale Bibliotheken verwendet.

## Folgen

Die Oberfläche erhält einen Werkzeug-Eintrag `/asn` mit rein synthetischen Ausgaben; alle Routen sind passkey-geschützt und prüfen Herkunft/CSRF. Es werden keine Paperless-Dokumente verändert. Die tatsächlichen Druckversatzwerte müssen am realen Drucker ermittelt und der Kalibrierungsbogen physisch geprüft werden; der Paperless-Import bleibt ein manueller Abnahmeschritt.

## Verifikation

Automatisierte Tests prüfen Bogenmaße, Startposition und Seitenwechsel, Vorzeichenkonvention und Grenzwerte, die erzeugte A4-Geometrie sowie das Decodieren gerenderter PDFs bei 300 dpi (jsQR über pdftoppm/pngjs). Kalibrierungs-PDF und Dokumentation liegen vor; `./aktenplan check` bleibt die verbindliche Qualitätsprüfung.
