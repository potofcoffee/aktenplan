# Aktenplan benutzen

## Anmeldung und Suche

Der Fachbereich ist nur nach Anmeldung mit einem Passkey erreichbar. Die Startseite bietet eine Volltextsuche über Aktenzeichen, Bezeichnungen, Beschreibungen, Synonyme und Stichwörter. Vollständige und unvollständige Aktenzeichen werden bevorzugt; Tippfehler werden fehlertolerant berücksichtigt. Die Suche funktioniert serverseitig und bleibt ohne JavaScript verfügbar.

Treffer führen zur Detailansicht eines vorhandenen Aktenzeichens. Dort werden Eltern- und Kindaktenzeichen, zugehörige Hinweise, der Datenstand und der synchronisierte Git-Commit angezeigt. Die Navigation führt über den gesamten Aktenplanbereich; das alphabetische Stichwortverzeichnis verlinkt auf die passenden Einträge.

## Aktenzeichen kopieren und verlinken

Jede Detailansicht hat eine stabile URL, die angemeldete Personen teilen können. Die Kopierfunktion übernimmt das Aktenzeichen in die Zwischenablage. Ist die Clipboard-API nicht verfügbar, bleibt das Aktenzeichen als auswählbarer Text sichtbar.

## Druckansichten

In einer Detailansicht lässt sich über „Ordneretikett“ oder „Ordnerrücken“ eine geschützte Einzel-Druckansicht öffnen. Beide Druckformate bleiben auch ohne JavaScript erreichbar; JavaScript löst nur den Druckdialog aus. Im Dialog kann die Person zusätzlich die native Browserfunktion zum Speichern als PDF verwenden.

- **Ordneretikett:** einzelnes Etikett mit 63,5 × 38,1 mm.
- **Ordnerrücken:** einzelner Rücken mit 60 × 297 mm.

Die Druckansicht blendet Navigation und Steuerelemente auf Papier aus. Im Druckdialog Skalierung 100 % wählen und Papierformat, Ränder und Druckertreiber kontrollieren. Etikettenbögen mit mehreren Etiketten pro Seite werden nicht automatisch angeordnet; jedes Etikett ist eine eigene Druckseite.

## Navigation und Exporte

Die geschützten Ansichten teilen sich eine linke Sidebar, eine Kopfzeile mit seitenbezogenen Aktionen und ein Benutzermenü oben rechts. Die Sidebar führt zur Suche, zum gesamten Aktenplan, zum Stichwortverzeichnis und zu den freigeschalteten Werkzeugen. Der **Klassifikations-Playground** erscheint nur bei aktiviertem Klassifikationsdienst, das **Lernzentrum** nur für berechtigte Personen. Bei aktivierter Ablage erscheinen zusätzlich **Ablage-Aufträge**, **E-Mail-Postfächer** und – bei aktiviertem Index – die **Aktenansicht**; die Postfachverwaltung ist ausschließlich für die Administration nutzbar. Das Werkzeug **ASN-Etiketten** erzeugt serverseitig druckfertige A4-Bögen mit fortlaufenden QR-Codes für Avery L4731REV-25; die Bedienung und Kalibrierung stehen in [ASN-Etiketten](asn-etiketten.md). Im Benutzermenü stehen Konto und Abmeldung bereit; auf kleinen Bildschirmen lässt sich die Sidebar über die Schaltfläche in der Kopfzeile öffnen. Ein Umschalter für helle oder dunkle Darstellung ist nicht vorhanden.

Die Vorschläge im **Lernzentrum** sind zunächst eingeklappt. Die Kopfzeile jeder Karte zeigt Begriff, Status, Art, Ziel-Aktenzeichen und Zahl der unabhängigen Belege; ein Klick darauf klappt Details und Aktionen auf. Dabei ist jeweils nur eine Karte geöffnet. Offene Vorschläge und Konflikte stehen vor bereits entschiedenen Einträgen, innerhalb der Gruppen zuerst die neuesten.

Aktionen werden ohne Seitenwechsel ausgeführt: Nach dem Klick bleibt die Liste stehen, der Status wird angesagt und die Einträge sowie Kennzahlen werden aktualisiert. So lassen sich mehrere Vorschläge nacheinander bearbeiten. Ohne JavaScript funktionieren die Formulare weiterhin mit einem Seitenwechsel.

HTML, JSON und Markdown sowie der Export eines Teilbaums oder des gesamten Plans sind ebenfalls geschützt. Exporte enthalten ausschließlich den aktiven validierten YAML-Datenbestand.

## KI-Kompaktexporte

Unter **KI-Exporte** stehen zwei Textvarianten zur Verfügung:

- **KI-Kompaktexport**: eine Zeile je Aktenzeichen und Bezeichnung.
- **KI-Kompaktexport mit Stichwörtern**: zusätzlich die im Stichwortregister tatsächlich zugeordneten Stichwörter.

Für beide Varianten zeigt die geschützte Exportoberfläche die dauerhaft signierte URL, eine Kopierfunktion, eine Vorschau sowie Anzahl und Größe der Einträge. `GET /aktenplan.prompt.txt` liefert Klartext; `?keywords=1` aktiviert Stichwörter. Ohne Stichwortparameter ist diese Erweiterung deaktiviert.

Die Signatur ist ein HMAC-SHA-256 über den Endpunkt und die gewählte Stichwortvariante, mit `APP_SECRET`. Die URL läuft nicht ab und ist ein Bearer-Zugang: Jede Person oder jeder Dienst mit dem Link erhält den vollständigen aktuellen Aktenplan. Links sind vertraulich zu behandeln. Nach einer Änderung des Datenbestands liefert derselbe Link den neuen gültigen Snapshot. Widerrufen werden alle Links durch Rotation von `APP_SECRET`.

### Paperless-AI konfigurieren

1. Im Aktenplan **KI-Exporte** öffnen und die gewünschte URL kopieren.
2. In Paperless-AI zu **Einstellungen → Prompts & Regeln → Externe Daten** gehen.
3. Methode **GET** wählen und die signierte URL eintragen.
4. Timeout auf `10000` ms setzen. Header und Body leer beziehungsweise `{}` lassen; Transformation leer lassen.

Paperless-AI und der konfigurierte KI-Anbieter erhalten bei der Klassifizierung den gesamten verknüpften Export. Vor dem Einsatz sind deren Auftragsverarbeitung, Speicherfristen, Datenregion und Zugriffsschutz zu prüfen. Die URL darf nicht in öffentliche Prompts, Tickets oder Logs kopiert werden.
