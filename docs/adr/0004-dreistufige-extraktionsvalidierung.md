# ADR 0004: Dreistufige Extraktionsvalidierung

- Status: angenommen
- Datum: 2026-12-16

## Kontext

Der erste produktive Test der Klassifikationspipeline V2 scheiterte an `suggestedGroups.0: Too big: expected string to have <=24 characters`. Die seinerzeitige Implementierung prüfte die Modellantwort zuerst mit einem strengen Zod-Schema und verwarf die gesamte Extraktion bei einer einzelnen reparierbaren Abweichung. Die Normalisierung wurde dadurch nie erreicht – das ursprüngliche Architekturproblem bestand weiterhin.

## Entscheidung

1. **Transportvalidierung:** tolerant gegenüber Syntaxabweichungen in optionalen Feldern; nur Struktur und harte technische Obergrenzen (Zeichenlängen, Listenlängen, Gesamtgröße) zum Ressourcenschutz. Hauptanliegen und Dokumentart bleiben als kritische Werte zwingend.
2. **Normalisierung:** alle optionalen Felder werden bereinigt, dedupliziert, priorisiert und begrenzt. Sachgruppen werden gegen den fixierten Snapshot aufgelöst; akzeptiert werden das Aktenzeichen allein sowie Aktenzeichen plus eindeutig passende Bezeichnung (auch mit Gedankenstrich). Ungültige Einzelwerte werden verworfen, ohne die restliche Extraktion zu zerstören.
3. **Strikte Fachvalidierung:** erst nach der Normalisierung wird das interne Datenmodell mit einem strikten Zod-Schema geprüft. Nur noch verbleibende Verletzungen sind nicht reparierbar.
4. Das JSON-Schema für `suggestedGroups` wird dynamisch aus den angebotenen Haupt- und Sachgruppen des Snapshots erzeugt (`enum`). Es gibt keine fest codierten Aktenzeichen.
5. Diagnostisch werden ursprüngliche Schemaabweichungen, erfolgreiche Normalisierungen, verworfene Einzelwerte und nicht reparierbare Fehler getrennt geführt und im Playground getrennt angezeigt.

## Alternativen

Ein vollständiges Abschalten der Eingangsvalidierung wurde verworfen, weil es den Ressourcenschutz aufgäbe. Ein Beibehalten der strengen Eingangsprüfung mit anschließender Reparatur wurde verworfen, weil reparierbare Abweichungen nie die Normalisierung erreichen.

## Folgen

Eine einzelne überlange oder falsch typisierte optionale Angabe führt nicht mehr zum technischen Fehler. Erfundene Codes bleiben ausgeschlossen, weil die Auflösung nur gegen den Snapshot erfolgt und keine eigenmächtige Kürzung vornimmt. Der Diagnose-Playground zeigt die vier Kategorien getrennt; der Standardexport redigiert die zugehörigen Freitexte weiterhin. Die Anzahl regulärer KI-Aufrufe bleibt bei zwei.

## Verifikation

Synthetische Regressionen prüfen die dynamische Enum, überlange Sachgruppenbezeichnungen, gemischte und vollständig ungültige Vorschläge, alle genannten optionalen Listen, ungültige Einträge, lexikalischen Rückfall und die getrennte Ausweisung nicht reparierbarer Fehler. `./aktenplan check` umfasst Formatprüfung, Lint, Typprüfung, Tests und Build.
