# YAML-Datenvertrag (Bestand 0.1)

Stand: 2026-12-15. Grundlage: tatsächliche Dateien und Aktenordnung im privaten Datenrepository. Beispiele sind fachlich generisch; keine privaten Einzelaktenbestände übernehmen. Dieses Dokument beschreibt das bestehende Format, nicht eine neue Datenstruktur.

## Dateiaufbau

- `aktenplaene/*.yaml`: dynamisch laden; jede Datei definiert einen Präfixbereich. Keine fest codierten P-/I-Bereiche.
- `register/einzelakten.yaml`: Einzelakten.
- `register/stichwoerter.yaml`: explizites Stichwortverzeichnis.
- Git-Repository und Branch per Umgebung konfigurierbar.

## Aktenpläne

```yaml
version: '0.1'
prefix: P
groups:
  P3:
    title: Finanzen und Vermögen
    classification_hint: 'Vermögensangelegenheiten ohne laufende Bezüge.'
    subjects:
      P31:
        - title: Bankwesen
          classification_hint: 'Konten und Zahlungsdienste; keine Kredite.'
        - Girokonten
        - title: Zahlungsdienste
          classification_hint: 'Zahlungsverkehr, nicht die Abrechnung.'
        - Kredite
```

Wurzel: Mapping mit version (String), prefix (String), groups (Mapping). Optional ist `classification_hint` (nichtleerer String, höchstens 2000 Zeichen) direkt an der Hauptgruppe sowie an Sachgruppen und Untergruppen. Dort ersetzt ein Listenpunkt den bisherigen reinen Titelstring durch ein Mapping mit `title` und optional `classification_hint`; beide Formen dürfen in derselben Liste gemischt werden. Der Hinweis beschreibt Geltungsbereich und Abgrenzung der Position und wird als fachliches Datum verarbeitet, nicht als Systemanweisung. Details und Migration unter [Klassifikationspipeline V3](adr/0005-klassifikationspipeline-v3.md).

Hauptgruppenschlüssel bestehen im aktuellen Format aus Präfix und einer Ziffer; Sachgruppenschlüssel aus Präfix und zwei Ziffern, wobei die erste Ziffer zur Hauptgruppe passt. Hauptgruppe: title (nichtleerer String), subjects (Mapping von Sachgruppen auf nichtleere String-Listen). Element 0 ist der Sachgruppentitel. Element n ab 1 erzeugt die Untergruppe mit Suffix .n. Eine Liste mit nur einem Element ist gültig. Beispiel: P31, P31.1, P31.2, P31.3. Listen niemals umsortieren; Positionen nicht wiederverwenden. Präfixe dynamisch laden; gegen das jeweilige Präfix validieren. Die Anzeige eines Präfixbereichs kann als virtueller Wurzelknoten erfolgen; dieser ist kein explizit vergebenes Aktenzeichen. Bereichstitel sind im aktuellen YAML nicht definiert.

## Einzelakten

```yaml
status: entwurf
akten:
  I51-001: Beispielprojekt
  P31.1-001:
    title: Beispielkonto
    classification_hint: 'Nur bei eindeutig benanntem Konto.'
```

Wurzel: status (String; beobachteter Wert entwurf), akten (Mapping Aktenzeichen -> nichtleerer Titel). Einzelakten hängen unter Sach- oder Untergruppen und erhalten einen Bindestrich mit laufender dreistelliger Nummer (001 ff.). Nummern nicht wiederverwenden. Keine weiteren Statuswerte als verbindlich annehmen. Die Aktenordnung erwähnt optional @Kürzel für Personenbezug; im aktuellen Register nicht beobachtet. Syntax und Personenregister erst nach fachlicher Festlegung unterstützen.

## Stichwörter

```yaml
version: '0.1'
stichwoerter:
  Konto: [P31.1]
  Software: [I41, I51]
```

Wurzel: version (String), stichwoerter (Mapping nichtleerer Begriff -> nichtleere Liste von Aktenzeichen-Strings). Mehrere Ziele sind zulässig; alle Ziele müssen auf existierende Fachknoten oder Einzelakten zeigen. Synonyme, Schreibvarianten, Abkürzungen und Mehrdeutigkeit erhalten. Titel automatisch zusätzlich indexieren. Keine Klassifizierung ausschließlich anhand eines Stichworts.

## Metadatenverzeichnisse (V3.1)

Ergänzend zum Aktenplan werden `metadaten/dokumenttypen.yaml` und `metadaten/tags.yaml` aus demselben Git-Snapshot geladen. Beide nutzen `schema_version: 1` und JSON-kompatibles YAML. `dokumenttypen.yaml` enthält 32 kanonische `dokumenttypen` mit `name` und `synonyme` sowie `regeln` (keine Neuanlage durch die KI, Auffangtyp `Sonstiges`, Prüfung bei Unsicherheit). `tags.yaml` enthält die sechs fachübergreifenden `tags`, `personentags`, `acl` mit genau acht erlaubten ACL-Tags und `ACL-Freigabe` als manuellem Tag sowie `manuell_oder_system`. Führende Quelle ist das Datenrepository; die Anwendung hartcodiert keine Typ- oder Tag-Liste. Unbekannte Schema-Versionen und doppelte kanonische Namen werden abgelehnt; mehrdeutige Synonyme bleiben kontextabhängig und werden nicht automatisch zugeordnet. Bei Fehlern bleibt der letzte gültige Snapshot aktiv. Details in [ADR 0006](adr/0006-klassifikator-v31.md).

## Optionale Datumsregeln (Issue #20)

Ergänzend kann `metadaten/datumsregeln.yaml` im selben Snapshot liegen. Die Datei ist optional; ohne sie gibt es keine Sonderregeln und das Verhalten aus V3.2.2 bleibt unverändert. Bei vorhandener, aber ungültiger Datei wird der letzte gültige Snapshot aktiv gehalten.

```yaml
schema_version: 1
regeln:
  - id: elkw-gehaltsabrechnung
    dokumenttyp: Gehaltsabrechnung
    aktenzeichen: P64.4
    korrespondenten:
      - Evangelische Landeskirche in Württemberg
      - Ev. Landeskirche in Württemberg
      - Evangelischer Oberkirchenrat
    bei_fehlendem_ausstellungsdatum: erster_tag_abrechnungsmonat
```

Verbindlich sind `schema_version: 1`, eindeutige `id` (normalisiert auf Doppelte geprüft), nichtleere Kriterien, mindestens ein Korrespondent und die einzige erlaubte Strategie `erster_tag_abrechnungsmonat`. Unbekannte Felder, unbekannte Strategien und Schemaabweichungen werden abgelehnt; höchstens 100 Regeln. Die Strategie setzt ausschließlich bei fehlendem Ausstellungsdatum und genau einem im OCR-Text belegten Abrechnungsmonat mit Jahr den Monatsersten. Korrespondenten werden als normalisierte vollständige Namen oder konfigurierte Aliase abgeglichen, nicht als Textfundstelle. Details und Aktivierung im privaten Datenrepository unter [Paperless-AI-Klassifikation](paperless-ai-klassifikation.md#v323--archivdatum-aus-abrechnungsmonat-issue-20) und [ADR 0011](adr/0011-archivdatum-aus-abrechnungsmonat.md).

## Fachkonvention für private Erstattungen (Issue #25)

Es werden **keine neuen YAML-Felder** eingeführt. Die Archivkonvention wird über den vorhandenen `classification_hint` einer Position und das Stichwortregister abgebildet. Der echte Snapshot (Commit d93aa95 und später) enthält:

```yaml
# aktenplaene/privat.yaml – Ausschnitt aus P64
      P64:
        - title: Besoldung und Vergütung
          classification_hint: Abrechnungen und Nachweise über Gehalt, Lohn, Besoldung und Dienstbezüge. Persönliche Gehaltsmitteilungen sind privat.
        - Berufliche Übergänge
        - Ordination und Beauftragung
        - title: Berufliche Auslagen und Erstattungen
          classification_hint: Private Nachweise über beruflich verauslagte Beträge und deren Erstattung. Beigefügte Kassenbons belegen die Auslage. Rein dienstliche Buchungsbelege einer Kirchengemeinde bleiben außerhalb des privaten Aktenplans. Die Empfängerangabe allein belegt keinen privaten Vorgang.

# register/stichwoerter.yaml – Ausschnitt
  Auslagenersatz: [ P64.7 ]
  Auslagenerstattung: [ P64.7 ]
  Buchungsbeleg Ausgabe: [ P64.7 ]
  Erstattung beruflicher Auslagen: [ P64.7 ]
```

Die Anwendung erkennt daraus keine festen Codes, Namen oder Organisationen: sie sucht Positionen, deren Hinweis „private/persönliche Nachweise … Erstattung/Auslagen" beschreibt, und verlangt zusätzlich eine im OCR belegte Auszahlung an eine Person aus der geschützten Konfiguration (`CLASSIFIER_ARCHIVE_MEMBERS`, `CLASSIFIER_ALIASES`, `CLASSIFIER_PERSONS`). Ohne passenden Hinweis oder ohne Auszahlungsbeleg bleibt die bisherige Zuordnung aktiv. Eine rein institutionelle Buchung, eine Drittzahlung und ein Privatkauf werden nicht als private Erstattung gewertet.

Kanonische Typen bleiben in `metadaten/dokumenttypen.yaml` führend. Für abgewickelte Auslagenerstattungen ist `Abrechnung` mit Synonymen wie `Auslagenabrechnung` und `Kirchliche Ausgabeabrechnung` zuständig; echte Anträge gehören zu `Erstattungsantrag` (`Antrag auf Auslagenerstattung`). Ein `Fahrschulnachweis` wird über das Synonym bei `Bescheinigung` aufgelöst und nicht als `Sonstiges` gemeldet:

```yaml
# metadaten/dokumenttypen.yaml – Ausschnitt
- name: Abrechnung
  synonyme:
    - Auslagenabrechnung
    - Kirchliche Ausgabeabrechnung
- name: Bescheinigung
  synonyme:
    - Lohnsteuerbescheinigung
    - Spendenbescheinigung
    - Fahrschulnachweis
- name: Erstattungsantrag
  synonyme: [Reisekostenantrag, Antrag auf Auslagenerstattung]
```

Fehlt ein solches Synonym im Datenrepository, wird die erkannte Bezeichnung nicht erfunden, sondern der kanonische Auffangtyp mit Prüfbedarf gemeldet. Das Datenrepository kann Synonyme und Hinweise ohne Anwendungsänderung ergänzen; die Positionen selbst werden nicht umsortiert oder wiederverwendet.

## Normalisiertes internes Modell (kein YAML-Format)

Ein Knoten enthält code, title, kind (group/subject/subsubject/file), prefix, parentCode (null für Hauptgruppen), keywords und classificationHint (String oder null). Der Hinweis wird im Suchindex mitgeführt, in der Positionsansicht, in JSON-/Markdown-Exporten, im KI-Kompaktexport und in den Kandidateninformationen der zweiten Modellstufe ausgegeben. Bestehende YAML-Dateien ohne Hinweis bleiben unverändert gültig; classificationHint ist dann null. Kinder und Vorfahren werden aus Elternbeziehungen abgeleitet. Der Arbeitsspeicher-Snapshot führt zusätzlich die normalisierten Stichwortziele und die originalgetreue Schreibweise jedes Stichworts. Index und API werden aus demselben unveränderlichen Snapshot erzeugt. Git-Commit als Snapshot-Metadatum führen.

## Validierung und Fehlerverhalten

YAML sicher parsen, doppelte Mapping-Schlüssel ablehnen, keine benutzerdefinierten Tags ausführen, Alias- und Größenlimits setzen. Strukturvalidierung und anschließend dateiübergreifende Prüfung: eindeutige Präfixe und Codes, passende Eltern, gültige Nummern, nichtleere Titel, auflösbare Stichwortziele. Fehlende Pflichtdateien, unbekannte Schema-Versionen und ungültige Daten melden; keine stillschweigende Korrektur. Fehler mit Dateipfad und Schlüssel, ohne sensible Titel in Logs. Neuen Snapshot erst nach vollständiger Prüfung atomar aktivieren; letzten gültigen Stand erhalten. Beim Erststart ohne gültigen Stand keine Fachausgaben liefern.

Historische Stabilität von Listenpositionen und Einzelaktennummern ist nicht allein durch ein Strukturschema beweisbar. Änderungen gegen Vorgängerversion prüfen und fachlich freigeben. Umbenennung und Umnummerierung unterscheiden; keine automatische Migration.

## Tests und Weiterentwicklung

Synthetische Fixtures prüfen beide Präfixe, zusätzliche und überlappende Präfixe, positionsbasierte Untergruppen, Einzelakten, doppelte Schlüssel, verwaiste Einzelakten, ungültige Referenzen sowie Schreibweise und Mehrfachziele im Stichwortindex. Versionsfeld nicht als bereits etablierte semantische Schema-Version interpretieren: derzeit Datenversion 0.1. Künftige Schema-Versionierung mit Datenrepository abstimmen. Querverweise, Beschreibungen, Personenregister und Bereichstitel sind im beobachteten Format nicht als eigene Felder vorhanden; nicht erfinden.

## Gesamtexport

`GET /aktenplan.yaml?signature=…` liefert nach Prüfung einer dauerhaften HMAC-Signatur einen YAML-Gesamtexport. Die gebündelte YAML-Datei enthält den aktiven Git-Commit sowie alle Dateien aus `aktenplaene/*.yaml` und `register/*.yaml`, jeweils unter ihrem ursprünglichen relativen Pfad. Die Inhalte kommen aus demselben validierten Snapshot wie die Fachoberfläche; fehlende oder ungültige Signaturen erhalten keinen Export. Der Link funktioniert ohne Konto und Passkey und ist damit ein weitergebbares Zugangstoken. Zum Erzeugen des Links auf dem Zielsystem `./aktenplan prod signed-url` ausführen. Er läuft nicht ab; widerrufen wird er durch Rotation von `APP_SECRET`.

## KI-Kompaktexport

`GET /aktenplan.prompt.txt` rendert den aktuell aktiven Snapshot als UTF-8-Klartext: genau eine Zeile pro explizitem `snapshot.nodes`-Aktenzeichen, im Format `Aktenzeichen Bezeichnung`. Die Fachlogik und aufgelösten Codes stammen vollständig aus demselben Loader und Modell wie die Suche. Dadurch erscheinen Hauptgruppen, Sachgruppen, Untergruppen und Einzelakten mit den dort angezeigten Codes; virtuelle Präfix-Wurzeln ohne eigenes Aktenzeichen erscheinen nicht. Führende Nullen bleiben erhalten. Sortiert wird deterministisch natürlich nach Code. Zeilenumbrüche und mehrfache Leerzeichen in Titeln werden zu einem Leerzeichen zusammengezogen.

Einzelakten werden entsprechend dem aktuell implementierten Loader unabhängig vom Metadatum `status` geladen. Das Register kann daher `status: entwurf` enthalten und trotzdem aktuell verwendete Einzelakten bereitstellen. Der Export übernimmt dieses bestehende Verhalten; er ändert weder Status noch Quelldaten.

`?keywords=1` ergänzt die tatsächlich zugeordneten Registerbegriffe als ` | Begriff; Begriff`. Identische Begriffe werden pro Code dedupliziert, Begriffe, die dem Titel entsprechen, entfallen; Mehrfachzuordnungen zu verschiedenen Codes bleiben erhalten. Ohne Parameter werden keine Stichwörter ausgegeben. Die permanente HMAC-SHA-256-Signatur bindet Pfad und Variante (`keywords=0` oder `keywords=1`); Signaturen anderer Endpunkte sind ungültig. Einträge werden je Snapshot und Variante im Prozessspeicher gecacht, ETags leiten sich vom generierten Text ab. Ein erfolgreicher Snapshotwechsel nutzt automatisch neue Inhalte, ohne zusätzliche Git-Abfragen pro HTTP-Anfrage.
