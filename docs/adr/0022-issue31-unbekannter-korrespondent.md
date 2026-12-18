# ADR 0022 – Unbekannter Korrespondent und schema-konforme Leerwerte (Issue #31)

- Status: angenommen
- Datum: 2026-12-18
- Bezug: GitHub-Issue #31, ergänzt [ADR 0010](0010-dokumentdatum-getrennt-validieren.md), [ADR 0014](0014-dokumentbezogene-profilfehler.md) und [ADR 0016](0016-issue25-private-erstattungsnachweise.md)

## Kontext

Produktive Klassifizierungen scheiterten bei allgemeinen AGB, Merkblättern und Dokumenten ohne eindeutig erkennbaren Aussteller mit `HTTP 422: Das Feld correspondent benötigt einen Leerwert, den das Profil nicht zulässt.` Die Klassifikation selbst war gültig; nur der Korrespondent war nicht zuverlässig ermittelbar.

Geprüft wurden das tatsächlich erzeugte Schema und der Applier von Paperless-AI 4.11.0 (`src/server/processing/prompt.ts` und `src/server/processing/applier.ts`). `buildJsonSchema()` erzeugt für einen aktivierten, nicht eingeschränkten Korrespondenten ein Pflichtfeld `{ "type": "string", "description": "Sender/institution in the shortest form, empty if unknown" }`. Bei eingeschränkten Korrespondenten hängt es `''` an das Enum an (bis 400 bestehende Korrespondenten), bei größeren Beständen fällt es wieder auf den offenen String zurück. `planAutomaticUpdate()` wendet den Korrespondenten nur bei einem nicht-leeren, wahrheitswertigen Wert an (`if (p.functions.correspondent && s.correspondent)`). `""` und `null` sind dort Nichtänderung: Ein vorhandener Korrespondent bleibt erhalten, und es erfolgt weder eine Auflösung noch eine Anlage.

Der Adapter `buildPaperlessValue()` prüfte fehlende Pflichtwerte dagegen ausschließlich über ein Enum mit dem String `''`. Ein gültiges offenes `{ "type": "string" }` wurde deshalb abgelehnt, obwohl der leere String schema-konform und im Applier eine Nichtänderung ist. Zusätzlich konnte `language` bei unbekannter Sprache an derselben Prüfung scheitern, optionale Felder konnten einen Objektschlüssel mit `undefined` erhalten, und `emptyValue()` war nur eine unvollständige Sonderbehandlung.

## Entscheidung

1. **Leerwert aus dem Schema ableiten.** `buildPaperlessValue()` bestimmt für fehlende Werte anhand des Feld-Schemas, ob und welcher Leerwert zulässig ist:
   - Optionale Felder werden bei fehlendem Wert ganz weggelassen.
   - Pflichtfelder mit ausdrücklicher Nullerlaubnis (`type: ["string", "null"]`, `type: "null"` oder `nullable: true`) und ohne ausschließendes Enum erhalten `null`, sofern das Enum `null` enthält oder kein Enum vorhanden ist.
   - Pflichtfelder mit Zeichenkette ohne Enum oder mit `''` im Enum erhalten `""`.
   - Ein Pflicht-Enum ohne `''` und ohne `null` bleibt inkompatibel und meldet HTTP 422 `classification_profile_mismatch`, `reason: empty_value_not_allowed`, ohne Ersatzwert.
2. **Keine Schemalockerung und keine erfundenen Werte.** Es werden keine vorhandenen Enum-Elemente, Platzhalter, neuen Korrespondenten oder sonstigen Metadaten gewählt. Korrespondenten bleiben ein offenes Vokabular; eine pauschale Beschränkung auf bestehende Korrespondenten wird nicht eingeführt.
3. **Gleiche Behandlung für vergleichbare Felder.** `document_type` und `language` verwenden dieselbe Schemaableitung. Eine unbekannte Sprache wird als fehlender Wert behandelt. `document_date` behält die getrennte Vorgabe aus ADR 0010 (`""` bei unbekanntem Datum, sonst `empty_date_not_allowed`). Ein leeres `events`-Array bleibt bei vorhandenem Terminschema gültig. Tags, Aktenzeichen und ACL-Regeln bleiben unverändert.
4. **Applier-Semantik erhalten.** Der Adapter sendet bei fehlendem Korrespondenten nur einen schema-konformen Leerwert, den Paperless-AI 4.11.0 als Nichtänderung behandelt. Ein vorhandener Korrespondent wird weder gelöscht noch überschrieben; es wird keine Anlage ausgelöst.
5. **Konkrete kompatible Konfiguration dokumentieren.** Die offene, nicht eingeschränkte Korrespondentenkonfiguration ist die passende Standardkonfiguration. Bei eingeschränkter Auswahl muss das Profil `''` (Standard in 4.11.0) oder `null` zulassen. Ein Pflicht-Enum ohne Leerwert ist ein Profilfehler, der im Profil bzw. in der Schemaerzeugung zu beheben ist. Fehlermeldung und Logs bleiben datensparsam und nennen ausschließlich feste Feldpfade und Gründe.

## Alternativen

- **Pflicht-Enum ohne Leerwert still akzeptieren oder `''` erzwingen:** verworfen, weil die Antwort dann nicht schema-konform wäre und eine schleichende Schemalockerung darstellte.
- **Fehlenden Korrespondenten durch einen Platzhalter oder bestehenden Korrespondenten ersetzen:** verworfen, weil das vorhandene Metadaten überschreiben oder fachlich falsche Korrespondenten erzeugen könnte.
- **Korrespondenten auf bestehende Einträge beschränken:** verworfen, weil Korrespondenten ein offenes Vokabular bleiben und die Paperless-AI-Standardkonfiguration offen ist.
- **Fehler weiterhin als globale Dienststörung behandeln:** verworfen; echte Profilfehler bleiben als HTTP 422 mit Feld und Grund benannt, ohne die Paperless-AI-Warteschlange zu pausieren.

## Folgen

- Eine gültige Klassifikation von AGB, Merkblättern und Dokumenten ohne Aussteller bleibt bei offenem oder nullable Paperless-AI-Profil erfolgreich; Titel, Aktenzeichen und übrige gültige Metadaten werden übertragen.
- Bestehende Korrespondenten bleiben erhalten; es entstehen keine unerwünschten Korrespondenten oder Metadatenanlagen.
- Ein tatsächlich inkompatibles Profil mit Pflicht-Enum ohne Leerwert wird weiterhin präzise als Dokumentfehler gemeldet.
- Die synthetischen Regressionen in `test/classifier/issue31.test.ts` prüfen optionales Feld, nullable Pflichtfeld, zulässigen leeren String, Pflicht-Enum ohne Leerwert, bekannten Korrespondenten, vergleichbare Felder und ein realistisches 4.11.0-Schema mit Applier-Verhalten. Dokumentation: [Paperless-AI-Klassifikation](../paperless-ai-klassifikation.md#v327--unbekannter-korrespondent-und-profil-leerwerte-issue-31) und [Diagnose und Nachtest](../betrieb/diagnose-paperless-ai.md#ergänzender-nachtest-nach-issue-31).
