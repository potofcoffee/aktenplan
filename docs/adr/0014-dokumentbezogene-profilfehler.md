# ADR 0014: Dokumentbezogene Profilfehler als HTTP 422 melden

- Status: angenommen
- Datum: 2026-12-17
- Bezug: GitHub-Issue #23; ergänzt [ADR 0006](0006-klassifikator-v31.md), [ADR 0010](0010-dokumentdatum-getrennt-validieren.md) und [ADR 0009](0009-klassifikator-v321.md)

## Kontext

Bei einem Pilotlauf antwortete `POST /v1/chat/completions` mit HTTP 503 und der Meldung „Das angeforderte Dokumentprofil ist für die Klassifikation nicht verfügbar.". Paperless-AI 4.11.0 wertete damit den KI-Anbieter als nicht erreichbar und pausierte die gesamte Warteschlange, obwohl die Ursache ein einzelnes Dokument war und später Metadaten gespeichert wurden. Die bisherige Implementierung lieferte für alle nicht darstellbaren Werte dasselbe undifferenzierte `null`; ein fehlender Enumwert war nicht von einem generell unbrauchbaren Profil oder einer echten Dienststörung zu unterscheiden. Das Feld konnte nicht benannt werden.

## Entscheidung

1. `buildPaperlessValue` liefert ein diskriminiertes Ergebnis `PaperlessValueResult` statt `null`. Ein Fehler enthält `code`, `scope`, `field` und `reason`. `scope: profile` beschreibt ein generell unbrauchbares Profil, `scope: document` eine Inkompatibilität nur des konkreten Dokuments. Feldpfade stammen ausschließlich aus einer festen, unkritischen Menge (`title`, `document_date`, `tags`, `custom_fields.value`, `events[0].kind`, `required_field`, …); unbekannte Schema-Feldnamen werden nie übernommen. Gründe sind feste Codes wie `enum_value_missing`, `empty_date_not_allowed`, `array_size_constraint`, `field_type_unsupported` oder `required_field_unrepresentable`.
2. Die Route ordnet die Fehler eindeutig HTTP-Status zu: ungültige Anfragen und generell inkompatible Profile `400` mit `classification_profile_unavailable`; dokumentbezogene Inkompatibilitäten eines ansonsten gültigen Profils `422` mit `classification_profile_mismatch` und `type: classification_error`; fachlicher Prüfbedarf weiterhin `422` mit `classification_review_required`. `503` bleibt echten Nichtverfügbarkeiten vorbehalten (fehlender Snapshot, Abbruch, nicht erreichbarer Anbieter, technisch ungültige Antwort), `429` bleibt für Rate-Limits und Kontingente erhalten. Es gibt keine pauschale Umstellung aller Fehler auf `422`.
3. Das OpenAI-kompatible Fehlerformat bleibt `{ error: { message, type, param, code } }`. `param` trägt den sicheren Feldpfad, der zusätzliche Schlüssel `reason` den festen Grund. Die deutsche Nachricht ist eine feste Vorlage je Grund (Beispiel: „Das Feld document_type lässt den ermittelten Wert nicht zu.") und enthält keine Werte, Enum-Listen, OCR-Auszüge oder Zugangsdaten.
4. Die strikte Schemaprüfung bleibt unverändert. Es werden keine Werte erfunden, keine geprüften Tags stillschweigend entfernt und keine ACL-Regeln gelockert. Ein unbekanntes Datum wird nur bei zulässigem Leerwert als `""` übertragen; verbietet das Profil ihn im konkreten Fall, meldet `document_date` den Grund `empty_date_not_allowed`. `ACL-Freigabe` bleibt in allen Schreibvarianten ausgeschlossen.
5. Jeder Profilfehler wird strukturiert mit `requestId`, `snapshotCommit`, `errorCode`, `field`, `reason`, `status` und `durationMs` protokolliert. Es erscheinen keine OCR-Texte, Modellantworten, Feldwerte, vollständigen Schemas, Enum-Listen oder Geheimnisse in Meldung oder Log.
6. Die Erkennung eines vom Upstream gemeldeten Kontingents ist jetzt unabhängig von Groß-/Kleinschreibung (`Modellkontingent` wurde vorher nicht als `Kontingent` erkannt und fälschlich als `503` gemeldet).

## Alternativen

Eine pauschale Umstellung aller bisherigen `503`-Pfade auf `422` wurde verworfen, weil damit echte Ausfälle als Dokumentfehler erschienen wären. Das Beibehalten von `503` für Profilfehler wurde verworfen, weil es die Anbieter-Warteschlange global pausiert. Ein stillschweigendes Entfernen nicht darstellbarer Tags oder ein Erfinden leerer Werte wurde verworfen, weil es die fachliche Zuordnung und ACL-Entscheidungen verfälscht. Freie Fehlertexte mit Schemawerten wurden aus Datenschutzgründen verworfen.

## Folgen

Ein einzelner inkompatibles Dokument führt zu einer Dokumentfehlermeldung, ohne die Verarbeitung weiterer Dokumente zu blockieren. Integrationsprofile mit eingeschränkten Enums oder ohne leeren `document_date`-Wert erhalten eine klar benannte Feldmeldung. Die bisherigen Codes `classification_profile_date_unavailable` und die undifferenzierte `503`-Meldung entfallen; Betreiber müssen bei einer Auswertung auf `classification_profile_mismatch` plus `param`/`reason` umstellen. Höchstens zwei Modellaufrufe, die Paperless-AI-4.11.0-Kompatibilität und die fachliche Klassifikationspipeline bleiben unverändert.

## Verifikation

Synthetische API-Tests prüfen zwei aufeinanderfolgende Dokumente mit demselben Profil (A: `422` mit Feld und Grund, B: unmittelbar `200`), fehlende Tag- und Dokumenttyp-Enumwerte, ein nicht darstellbares leeres Datum, `custom_fields.value` und termine mit indexiertem Feldpfad, generell unbrauchbare Profile (`400`), fachlichen Prüfbedarf (`422`), echte Ausfälle (`503`) sowie Rate-Limits (`429`). Weitere Tests prüfen die Datenschutz-Eigenschaften von Nachricht und strukturiertem Log mit synthetischen Werten. Ein reproduzierbarer manueller Ablauf für Paperless-AI 4.11.0 ist in [Paperless-AI-Klassifikation](../paperless-ai-klassifikation.md#v324--dokumentbezogene-profilfehler-issue-23) beschrieben. `./aktenplan check` bleibt die verbindliche Qualitätsprüfung.
