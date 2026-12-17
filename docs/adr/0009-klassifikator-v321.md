# ADR 0009: Klassifikator V3.2.1 – OCR-Belegprüfung und Metadatenbereinigung

- Status: angenommen
- Datum: 2026-12-17
- Bezug: GitHub-Issue #15

## Kontext

Der Paperless-Pilot lieferte ACL-Vorschläge ohne OCR-Beleg, einen Familienzugriff für allgemeine Rundschreiben, Titel mitten im Wort, einen gespeicherten Vorschlag ohne sichtbaren ACL-Tag und fehlerhafte kanonische Typen. V3.1 vertraute bei Personen, Rollen, Datum und Typ ausschließlich den strukturierten Modellangaben; der OCR-Text ging nur in die erste Modellstufe ein.

## Entscheidung

1. Personen aus `CLASSIFIER_PERSONS` werden nur übernommen, wenn der OCR-Text den vollständigen Namen in normaler oder umgekehrter Reihenfolge, mit Akzent- und Bindestrichvarianten, enthält. Ein ähnlicher Vorname, der bloße Nachname oder eine widersprüchliche Identität genügt nicht. Die Rolle am Fundstelle darf nicht nur „z. Hd.", Ansprechpartner oder Unterzeichner sein; ein tatsächlich betroffenes Kind ist ein positiver Beleg.
2. Titel, Personen-Tags und ACL verwenden dasselbe geprüfte `IdentityResolution`. Ein gemeinsamer Familien- oder Ehepaarbezug braucht einen zusätzlichen OCR-Beleg. Bei Unsicherheit gilt genau ein `ACL-Prüfen`; `ACL-Freigabe` bleibt technisch und im Paperless-Adapter ausgeschlossen.
3. Das Dokumentdatum benötigt einen OCR-Fundstellennachweis als vollständiges Datum und darf keine Geburts-, Formular-, Druck-, Import- oder Stammdatenrolle haben. Monatsangaben erzeugen keinen erfundenen Tag; unleserliche OCR liefert keine scheinbar präzisen Werte. Das Review-Vertrag-Verhalten für Datum wurde durch [ADR 0010](0010-dokumentdatum-getrennt-validieren.md) auf eine Klassifikation mit leerem Datum und Prüfhinweis umgestellt; fachliche Reviews bleiben unverändert.
4. Der Titel behält Aktenzeichen und Datum, kürzt den Betreff an Wortgrenzen und reserviert Platz für einen sinnvollen Betreff.
5. Der kanonische Typ wird aus Dokumentfunktion, `preciseDocumentType` und den Synonymen des aktiven Snapshots gebildet. Erforderliche neue Synonyme und Stichwörter gehören in `potofcoffee/privater-aktenplan` und werden nicht im Anwendungscode hart codiert. Abgrenzungen wie Pflegepflichtversicherung oder historische Organisationsunterlagen bleiben fachlich zu klären.
6. Der Playground zeigt datensparsame Ablehnungsgründe für Personen-, Datum- und ACL-Prüfungen. Fehlt ein geprüfter ACL-Vorschlag im Paperless-Tag-Enum, meldet der Adapter einen Profilfehler statt stillschweigend zu kürzen. Nicht darstellbare Profile ändern vorhandene Tags und Workflows nicht.
7. Es gibt weiterhin genau zwei Modellaufrufe; alle neuen Prüfungen sind deterministisch und arbeiten im Request-Speicher. Keine echten Dokumenttexte, OCR-Auszüge oder Familienidentitäten gelangen in Repository, Tests oder Logs.

## Alternativen

Eine dritte KI-Stufe zur Belegprüfung wurde verworfen, weil sie die Zwei-Aufruf-Grenze und die Reproduzierbarkeit gebrochen hätte. Eine rein modellbasierte ACL-Entscheidung wurde aus Sicherheitsgründen verworfen. Feste private Aktenzeichen oder Namenslisten im Anwendungscode wurden verworfen; die fachlichen Daten bleiben im YAML-Snapshot und in der geschützten Konfiguration.

## Folgen

Die Prompttexte nennen die neuen Rollen- und Datumsregeln; bestehende Paperless-AI-4.11.0-Anfragen und Antwortformate bleiben kompatibel. Simulierte Modellantworten in Tests müssen die behaupteten Fakten im OCR-Text belegen. Vor einer ACL-Freigabe ist ein erneuter, manuell kontrollierter Pilotlauf in einer isolierten Paperless-Testinstanz erforderlich.

## Verifikation

Synthetische Regressionen prüfen fremde Geburtsurkunde, „z. Hd."-Vertrag mit und ohne betroffenes Kind, allgemeine Schul-/Verkehrsrundschreiben, Akzent- und Reihenfolgevarianten, Datum ohne Fundstelle, Geburtsdatenrolle, Wortgrenzenkürzung, kanonische Typen, sechs Kaufgegenstands-/Typ-Fälle sowie die Paperless-Tag-Auswahl mit und ohne ACL-Wert. `./aktenplan check` bleibt die verbindliche Qualitätsprüfung.
