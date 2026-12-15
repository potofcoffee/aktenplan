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

## Exporte und Darstellung

HTML, JSON und Markdown sowie der Export eines Teilbaums oder des gesamten Plans sind ebenfalls geschützt. Exporte enthalten ausschließlich den aktiven validierten YAML-Datenbestand. Der Dark Mode kann in der Kopfzeile umgeschaltet werden; die Auswahl wird lokal im Browser gespeichert.
