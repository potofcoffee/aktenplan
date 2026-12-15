# YAML-Datenvertrag (Bestand 0.1)

Stand: 2026-12-15. Grundlage: tatsächliche Dateien und Aktenordnung im privaten Datenrepository. Beispiele sind fachlich generisch; keine privaten Einzelaktenbestände übernehmen. Dieses Dokument beschreibt das bestehende Format, nicht eine neue Datenstruktur.

## Dateiaufbau

- `aktenplaene/*.yaml`: dynamisch laden; jede Datei definiert einen Präfixbereich. Keine fest codierten P-/I-Bereiche.
- `register/einzelakten.yaml`: Einzelakten.
- `register/stichwoerter.yaml`: explizites Stichwortverzeichnis.
- Git-Repository und Branch per Umgebung konfigurierbar.

## Aktenpläne

```yaml
version: "0.1"
prefix: P
groups:
  P3:
    title: Finanzen und Vermögen
    subjects:
      P31: [Bankwesen, Girokonten, Zahlungsdienste, Kredite]
```

Wurzel: Mapping mit version (String), prefix (String), groups (Mapping). Hauptgruppenschlüssel bestehen im aktuellen Format aus Präfix und einer Ziffer; Sachgruppenschlüssel aus Präfix und zwei Ziffern, wobei die erste Ziffer zur Hauptgruppe passt. Hauptgruppe: title (nichtleerer String), subjects (Mapping von Sachgruppen auf nichtleere String-Listen). Element 0 ist der Sachgruppentitel. Element n ab 1 erzeugt die Untergruppe mit Suffix .n. Eine Liste mit nur einem Element ist gültig. Beispiel: P31, P31.1, P31.2, P31.3. Listen niemals umsortieren; Positionen nicht wiederverwenden. Präfixe dynamisch laden; gegen das jeweilige Präfix validieren. Die Anzeige eines Präfixbereichs kann als virtueller Wurzelknoten erfolgen; dieser ist kein explizit vergebenes Aktenzeichen. Bereichstitel sind im aktuellen YAML nicht definiert.

## Einzelakten

```yaml
status: entwurf
akten:
  I51-001: Beispielprojekt
  P31.1-001: Beispielkonto
```

Wurzel: status (String; beobachteter Wert entwurf), akten (Mapping Aktenzeichen -> nichtleerer Titel). Einzelakten hängen unter Sach- oder Untergruppen und erhalten einen Bindestrich mit laufender dreistelliger Nummer (001 ff.). Nummern nicht wiederverwenden. Keine weiteren Statuswerte als verbindlich annehmen. Die Aktenordnung erwähnt optional @Kürzel für Personenbezug; im aktuellen Register nicht beobachtet. Syntax und Personenregister erst nach fachlicher Festlegung unterstützen.

## Stichwörter

```yaml
version: "0.1"
stichwoerter:
  Konto: [P31.1]
  Software: [I41, I51]
```

Wurzel: version (String), stichwoerter (Mapping nichtleerer Begriff -> nichtleere Liste von Aktenzeichen-Strings). Mehrere Ziele sind zulässig; alle Ziele müssen auf existierende Fachknoten oder Einzelakten zeigen. Synonyme, Schreibvarianten, Abkürzungen und Mehrdeutigkeit erhalten. Titel automatisch zusätzlich indexieren. Keine Klassifizierung ausschließlich anhand eines Stichworts.

## Normalisiertes internes Modell (Vorschlag, kein YAML-Format)

Ein Knoten enthält code, title, kind (group/subject/subsubject/file), prefix, parentCode (null für Hauptgruppen), sourcePath, sourceVersion (falls vorhanden) und keywords. Kinder und Vorfahren aus Elternbeziehungen ableiten. Index und API aus demselben unveränderlichen Snapshot erzeugen. Virtuelle Präfixknoten getrennt behandeln. Git-Commit als Snapshot-Metadatum führen.

## Validierung und Fehlerverhalten

YAML sicher parsen, doppelte Mapping-Schlüssel ablehnen, keine benutzerdefinierten Tags ausführen, Alias- und Größenlimits setzen. Strukturvalidierung und anschließend dateiübergreifende Prüfung: eindeutige Präfixe und Codes, passende Eltern, gültige Nummern, nichtleere Titel, auflösbare Stichwortziele. Fehlende Pflichtdateien, unbekannte Schema-Versionen und ungültige Daten melden; keine stillschweigende Korrektur. Fehler mit Dateipfad und Schlüssel, ohne sensible Titel in Logs. Neuen Snapshot erst nach vollständiger Prüfung atomar aktivieren; letzten gültigen Stand erhalten. Beim Erststart ohne gültigen Stand keine Fachausgaben liefern.

Historische Stabilität von Listenpositionen und Einzelaktennummern ist nicht allein durch ein Strukturschema beweisbar. Änderungen gegen Vorgängerversion prüfen und fachlich freigeben. Umbenennung und Umnummerierung unterscheiden; keine automatische Migration.

## Tests und Weiterentwicklung

Synthetische Fixtures für beide Präfixe, zusätzliche Präfixe, leere Untergruppenliste (nur Sachgruppentitel), mehrere Stichwortziele, Einzelakten auf beiden Ebenen, doppelte Schlüssel, verwaiste Einzelakten, ungültige Referenzen und fehlgeschlagene Synchronisation. Versionsfeld nicht als bereits etablierte semantische Schema-Version interpretieren: derzeit Datenversion 0.1. Künftige Schema-Versionierung mit Datenrepository abstimmen. Querverweise, Beschreibungen, Personenregister und Bereichstitel sind im beobachteten Format nicht als eigene Felder vorhanden; nicht erfinden. Zod- oder JSON-Schema-Implementierung und CI-Prüfung folgen im Implementierungsschritt.
