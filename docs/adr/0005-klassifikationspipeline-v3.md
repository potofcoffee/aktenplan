# ADR 0005: Klassifikationspipeline V3 – fachliche Zuverlässigkeit

- Status: angenommen
- Datum: 2026-12-16

## Kontext

Die V2-Pipeline war technisch stabil und in zehn Läufen reproduzierbar, zeigte aber systematische Fachfehler: Der Arztbrief landete trotz explizitem Stichworttreffer auf P21.2 statt P21.1, der Empfänger wurde als Korrespondent übernommen und der Betreff enthielt Fragmente. Beim Fahrzeugmietvertrag wurde P55.2 gar nicht erst angeboten; stattdessen gewannen übergeordnete Gruppen und sachfremde Einzelakten. Die Gehaltsabrechnung wurde zwar richtig zugeordnet, aber ein falscher Formularstand als Dokumentdatum übernommen und der Betreff endete mit einer Präposition.

## Entscheidung

1. Die Übersicht der ersten Stufe enthält sämtliche Hauptgruppen, Sachgruppen und Untergruppen mit Code und Bezeichnung. Einzelakten und vollständige Stichwortlisten bleiben außen vor. Das Modell darf konkrete Untergruppen in einer eigenen Enum vorschlagen; alle Vorschläge werden gegen den fixierten Snapshot aufgelöst. Gültige Vorschläge erhalten Modellvorauswahlpunkte. Die unabhängige lexikalische Suche bleibt erhalten. Die Übersicht wird nicht stillschweigend gekürzt; eine Kürzung wird im Text und im Trace ausgewiesen.
2. `classification_hint` ist ein optionales, rückwärtskompatibles YAML-Feld an Hauptgruppen, Sachgruppen, Untergruppen und Einzelakten. Es beschreibt Geltungsbereich und Abgrenzung, wird als Fachdaten gekennzeichnet und darf weder Systemanweisungen noch das Ausgabeformat überschreiben. Hinweise erscheinen in Snapshot, Index, Suche, Detailansicht, Exporten, Kandidateninformationen und Diagnose.
3. Die Evidenz wird nach Trefferart unterschieden: exaktes Stichwort, vollständiges Wort, Teilwort, Positionsbezeichnung, übergeordnete Bezeichnung, Modellvorauswahl und konkrete Objektidentifikation. Ein allgemeiner Bestandteil wie `Kfz` darf nur einmal stark gewichtet werden; dasselbe fachliche Signal wird nicht mehrfach gezählt. Einzelakten werden nur bei konkretem Objektbezug angeboten. Kandidaten ohne eigene fachliche Evidenz verlieren Plätze an besser belegte Alternativen.
4. Die zweite Stufe entscheidet nach archivischer Funktion, primärem Geschäftsvorgang und fachlichen Hinweisen, nicht nach dem höchsten Score. Nebeninformationen dominieren nicht. Besonders gewichtete exakte Stichworttreffer zugunsten eines schwächeren Kandidaten erfordern eine fachliche Begründung; ist der Widerspruch unauflösbar, erfolgt review. Es gibt keinen Zwang zur höchsten Zahl.
5. Aussteller, Empfänger, betroffene Personen, Richtung und Korrespondent werden getrennt extrahiert und deterministisch aufgelöst. Bei Dokumenten zwischen zwei externen Stellen ist der Aussteller der Korrespondent, bei ausgehenden eigenen Schreiben die Gegenpartei. Archivpersonen werden nie als Korrespondent übernommen; erwähnte Dritte, Sachbearbeiter und Unterzeichner sind keine betroffenen Personen.
6. Datumsangaben werden semantisch getrennt (Ausstellungsdatum, Abrechnungszeitraum, Vertragsbeginn/-ende, Leistungsdatum, sonstige). Ohne explizites Ausstellungsdatum wird bei monatlichen Abrechnungen der erste Tag des Abrechnungsmonats abgeleitet und in der Diagnose gekennzeichnet. Formularstände, Geburtsdaten, Stammdatenänderungen und Scan-Daten werden nicht übernommen. Erhebliche ungeklärte Widersprüche führen zu review.
7. Der Betreff ist personenfrei, grammatisch vollständig und ohne vorangestellte Person verständlich. Namen werden nur an den Rändern entfernt; bei Vollsätzen, verwaisten Präpositionen oder Fragmenten wird auf Dokumenttyp und Bezugszeitraum zurückgefallen. Personennamen ergänzt weiterhin ausschließlich die deterministische Titelbildung; Format und 128-Zeichen-Limit bleiben.
8. Sämtliche Suchbegriffquellen laufen durch eine zentrale Bereinigung (IBAN mit/ohne Leerzeichen, BIC, Steuer-ID/-nummer, Zahlungs- und Kartendaten, Anschriften, Kontaktdaten, OCR-Varianten). Unbrauchbare Maskierungsfragmente werden vollständig entfernt; die tatsächliche Anzahl der Suchanfragen und die Anzahl entfernter sensitiver Begriffe erscheinen in der Diagnose. Standarddiagnosen maskieren Identifikatoren zuverlässig.

## Alternativen

Ein dritter Modellaufruf für Datum, Personen oder Titel wurde verworfen; die Anforderungen sind mit denselben zwei Aufrufen und deterministischen Schritten erfüllbar. Eine harte Regel „immer höchster Score“ wurde verworfen, weil sie die dokumentierten Fachfehler verursacht. Ein vollständiger Ersatz der Übersicht durch eine reine Code-Liste wurde verworfen, weil das Modell damit Untergruppen und Hinweise nicht bewerten kann.

## Folgen

Der Tokenverbrauch der ersten Stufe steigt, weil die Übersicht nun Untergruppen und Hinweise enthält und nicht mehr auf 12.000, sondern auf 40.000 Zeichen begrenzt ist; die Kürzung bleibt explizit. Die zweite Stufe erhält zusätzlich Hinweise und Datums-/Rollenkontext, weiterhin ohne OCR, Anschriften, Namen oder Beträge. Die Anzahl regulärer Modellaufrufe bleibt zwei. Die Paperless-AI-4.11.0-Anfrageform bleibt unverändert.

## Migration

Bestehende YAML-Dateien benötigen keine Änderung. Optional kann `classification_hint` ergänzt werden; dafür wird ein Titelstring im Listenpunkt oder im Register zu einem Mapping mit `title` und `classification_hint`. Ungültige oder leere Hinweise werden beim Laden abgelehnt; es gibt keine automatische Umbenennung oder Umnummerierung. Der private Bestand im Repository `privater-aktenplan` muss Hinweise separat pflegen, sofern sie fachlich freigegeben sind.

## Verifikation

Zehn synthetische, anonymisierte Fälle mit simulierten Modellantworten prüfen Arztbrief mit Therapieempfehlung, Arztbrief zwischen zwei Praxen, eigenständigen Behandlungsplan, Mietvertrag mit AGB, Kaufvertrag, Versicherungsrechnung, Gehaltsabrechnung mit Bankdaten, mehrere Datumsangaben, fehlendes Ausstellungsdatum und eingebettete Personennamen. Zusätzlich werden Hinweis-Migration, Datenableitung, Korrespondentenregel, Titelrückfall und zentrale Bereinigung geprüft. `./aktenplan check` umfasst Format, Lint, Typprüfung, Tests und Build.
