# ADR 0015 – Zuverlässigere Datums-, Rollen- und Sachzuordnung (Issue #24)

Status: angenommen (2026-12-17)

## Kontext

Der Paperless-Pilot zeigte 22 Prüfhinweise bei 30 neu gespeicherten Ergebnissen. Von 15 als Gehaltsabrechnung erkannten Dokumenten trugen nur drei den erwarteten Monatsersten im Titel; zwei weitere hatten ein passendes Bestandsdatum ohne Datum im Titel. Ein weitgehend unleserlicher Scan wurde als Gehaltsabrechnung ausgegeben. Ein passender Bestandswert belegt keine erfolgreich angewandte Datumsregel. Vier PATCH-Aufrufe dauerten trotz später sichtbarer Metadaten 60 Sekunden; 17 unveränderte Dokumente standen nicht in einer Fehlerliste.

Fortführung von [ADR 0010](0010-dokumentdatum-getrennt-validieren.md), [ADR 0011](0011-archivdatum-aus-abrechnungsmonat.md) und [ADR 0014](0014-dokumentbezogene-profilfehler.md). Es werden keine echten Dokumentdaten, keine Remove-API-Aufrufe und keine Änderungen an Fremdsystemen verwendet.

## Entscheidungen

1. **OCR zuerst, Rolle vor Wert.** Vorgeschlagene Datumswerte werden nur als Ausstellungsdatum übernommen, wenn sie als vollständiges Datum mit passender Rolle im OCR belegt sind. `gilt ab`, `gültig ab`, Eintritts-, Geburts-, ELStAM-Liefer- und ähnliche Daten sind ausdrücklich ausgeschlossen. Ein verworfener Wert dieser Art erzeugt einen datensparsammer Rollenkonflikt, aber **keinen echten Konflikt**; er blockiert damit nicht die Datumsregel. Echte Konflikte aus #18/#20 (Zukunftsdatum, gleichrangige Ausstellungsdaten, vertauschte Vertragszeiträume) bleiben Sperrgründe.
2. **Hauptmonat aus der Überschrift.** Der eindeutige Abrechnungsmonat wird mit OCR-Beleg und Abrechnungskontext bestimmt – auch über Zeilenwechsel und dazwischenstehende Abrechnungsnummern hinweg und auch dann, wenn die Modellperiode fehlt oder kein Jahr nennt. Weicht die Modellperiode ab oder sind mehrere Monate belegt, wird nicht abgeleitet. Rückrechnungen sind vom Hauptmonat getrennt. Aussteller werden von Adresszusätzen getrennt und ausschließlich als vollständiger Name an Wortgrenzen gegen konfigurierte Korrespondenten und Aliase abgeglichen; es gibt keine freie Teilstringsuche und keinen hartcodierten Arbeitgeber.
3. **Keine erfundene Funktion.** Bei praktisch unleserlichem OCR ohne Beleg für die Dokumentfunktion wird fachliches Review ausgelöst. Ein Korrespondent wird nicht gespeichert, wenn er nur ein Platzhalter (`Arbeitgeber`, `[redigiert]`, `xxx`) ist oder im OCR nur als Schadens-, Liefer- oder Standort erscheint. Die Empfängerrolle einer Schadensmeldung bleibt davon unberührt.
4. **Fachliche Zuordnung.** Private Gehaltsnachweise ohne dienstlichen Anlass erhalten keinen `Dienstlich – prüfen`-Hinweis. Bei kombinierten Belegen führt der kirchliche Buchungsbeleg; Bon, Zahlungsweg und Erstattungsempfänger allein begründen keinen privaten Einkauf, Zahlungsdienst oder persönlichen Zugriff. Rein dienstliche Originale ohne gültige private Position behalten `dienstlich`. Eine Einzelakte wird nur bei konkretem Objektbezug oder eindeutiger Modellvorauswahl angeboten und bevorzugt; ohne Bezug wird sie nicht erraten. Bestehende ACL-Schutzregeln und die Höchstzahl von zwei Modellaufrufen bleiben unverändert.
5. **Diagnose statt Schuldzuweisung.** Der Playground zeigt die aktiven Regeln des Snapshots, den Snapshot-Commit, ob eine Regel angewendet wurde und den konkreten Grund für Anwendung oder Ablehnung. Die Werte bleiben datensparsam; Datumswerte werden im Export weiterhin maskiert.
6. **Betrieb getrennt untersucht.** PATCH-Timeouts und unveränderte Dokumente werden in einer eigenen Anleitung beschrieben. Die Anwendung führt diese PATCH-Aufrufe nicht selbst aus; es gibt keine pauschalen Wiederholungen und keine Änderung an Paperless-AI oder Paperless-ngx. Ursachen bleiben offen, bis Logs sie belegen.

## Abweichungen von bisherigem Verhalten

- Eine im OCR-Überschriftskopf eindeutig belegte Monatsangabe genügt jetzt auch ohne Modellperiode bzw. ohne Jahr in der Modellperiode. Bisher führte eine unvollständige Modellperiode zur Datumsunsicherheit (Issue #20-Test entsprechend angepasst).
- Einzelakten können bei ausdrücklicher Modellvorauswahl ohne `objects` angeboten werden; weiterhin nur, wenn die Position im aktiven Snapshot existiert.
- `ocrIllegible` erkennt neben bekannten Markern auch praktisch unleserlichen Text mit sehr geringem Buchstabenanteil.
- Ein maskierter Adressbestandteil (`[redigiert]`) entwertet einen daneben stehenden vollständigen Ausstellernamen nicht mehr.

## Folgen

Synthetische Fixtures und Tests unter `test/fixtures/classifier-issue24` und `test/classifier/issue24.test.ts`; bestehende Regressionen aus #18 und #20 bleiben mit der genannten Anpassung gültig. Das Paperless-AI-Profil und die maximale Anzahl von zwei Modellaufrufen sind unverändert. Der Nachtest ist in [Diagnose und Nachtest](../betrieb/diagnose-paperless-ai.md) dokumentiert.
