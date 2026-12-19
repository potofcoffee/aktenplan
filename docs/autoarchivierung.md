# Vollautomatische Archivierung mit Paperless AI, Aktenplan und sicheren ACLs (Issue #32)

Neue Dokumente werden ohne reguläre manuelle Nachbearbeitung klassifiziert, mit Metadaten versehen, sicher berechtigt und aus dem Posteingang archiviert. Fachliche Fehlzuordnungen sind korrigierbar und eingrenzbar; Vertraulichkeit, Datenintegrität und Nachvollziehbarkeit bleiben verbindlich.

## Grundsatz: Zuständigkeiten und Freigabe

Die tatsächlich eingesetzte Paperless-AI-Version bleibt für Erkennung und Schreiben der Metadaten zuständig, sofern ihre eingebaute automatische Verarbeitung genügt. Aktenplan stellt dafür den OpenAI-kompatiblen Anbieter unter `/v1` bereit ([Paperless-AI-Klassifikation](paperless-ai-klassifikation.md)). Der neue Abschlussmechanismus in Aktenplan ist eine idempotente Sicherung: Er entfernt den Trigger-Tag erst nach nachweislich erfolgreicher Speicherung **aller** erforderlichen Metadaten und sicherer ACL-Behandlung und setzt danach den Erfolgsmarker. Ersetzt die eingebaute Tag-Entfernung diese Garantie nicht, ist genau dieser Mechanismus maßgeblich.

Die Funktion ist standardmäßig aus. Die Umsetzung dieses Issues ändert **keine** produktive Konfiguration, keine der sieben bestehenden Paperless-ACL-Workflows und schaltet keine automatische Verarbeitung ein. Aktivierung, Dry-Run-Ende und Rechtezuordnung erfolgen ausschließlich durch ausdrückliche Betreiberfreigabe.

## Betriebsmodus

| Modus                     | `AUTOARCHIVE_SELBST_KLASSIFIZIEREN` | Verhalten                                                                                                                                                                                                   |
| ------------------------- | ----------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Paperless-AI (Empfehlung) | `false`                             | Aktenplan wartet auf die eingebaute Verarbeitung, liest Titel, Aktenzeichen und ACL-Tag per REST zurück, verifiziert und schließt ab. Es werden keine eigenen Modellaufrufe ausgelöst.                      |
| Aktenplan                 | `true`                              | Aktenplan liest den OCR-Text aus Paperless und nutzt denselben Klassifikationskern wie der Paperless-AI-Endpunkt (höchstens zwei Modellaufrufe). Für die Rechtefreigabe liegen damit eigene OCR-Belege vor. |

`AUTOARCHIVE_TROCKENLAUF=true` (Standard) liest und entscheidet, verändert aber keine Zielsysteme: keine Tags, keine Metadaten, keine Rechte und kein Erfolgsmarker. Der Auftrag wird als `abgeschlossen` protokolliert; der Posteingang bleibt unverändert.

## Konfiguration

Alle Variablen gehören in die geschützte `.env` des Aktenplan-Dienstes. Geheimnisse niemals in Git, Tickets, Logs oder Fixtures.

| Variable                            | Standard           | Bedeutung                                                                                                |
| ----------------------------------- | ------------------ | -------------------------------------------------------------------------------------------------------- |
| `AUTOARCHIVE_ENABLED`               | `false`            | Registriert Abschlussmechanismus, Oberfläche `/autoarchivierung` und Scheduler.                          |
| `AUTOARCHIVE_PAPERLESS_URL`         | leer               | HTTPS-Basis-URL der Paperless-REST-API (oder `http://localhost`); kein Dateisystemzugriff.               |
| `AUTOARCHIVE_PAPERLESS_TOKEN`       | leer               | Paperless-Token mit Rechten zum Lesen und Ändern von Dokumenten, Tags, Custom Fields und Berechtigungen. |
| `AUTOARCHIVE_TRIGGER_TAG`           | `Inbox`            | Steuertag des Posteingangs.                                                                              |
| `AUTOARCHIVE_SUCCESS_TAG`           | `AI-Verarbeitet`   | Erfolgsmarker; wird erst nach Readback gesetzt.                                                          |
| `AUTOARCHIVE_TEST_TAG`              | `AI-Test`          | Kontrollierter Test-/Reklassifizierungspfad.                                                             |
| `AUTOARCHIVE_REVIEW_TAG`            | `Zuordnung prüfen` | Fachlicher Prüfbedarf.                                                                                   |
| `AUTOARCHIVE_ACL_PRUEFEN_TAG`       | `ACL-Prüfen`       | Restriktiver Auffangpfad.                                                                                |
| `AUTOARCHIVE_ACL_FREIGABE_TAG`      | `ACL-Freigabe`     | Nie automatisch vergeben; nur zur Abgrenzung konfiguriert.                                               |
| `AUTOARCHIVE_INTERVALL_SEKUNDEN`    | `300`              | Prüf- und Reklassifizierungsintervall; mindestens 60 Sekunden, `0` nicht zulässig.                       |
| `AUTOARCHIVE_MAX_PARALLEL`          | `1`                | Gleichzeitige Aufträge.                                                                                  |
| `AUTOARCHIVE_MAX_VERSUCHE`          | `3`                | Maximale Versuche je Auftrag.                                                                            |
| `AUTOARCHIVE_BACKOFF_SEKUNDEN`      | `60`               | Basis des exponentiellen Backoff (Maximum 3600 Sekunden).                                                |
| `AUTOARCHIVE_BATCH_GROESSE`         | `10`               | Dokumente je Prüflauf.                                                                                   |
| `AUTOARCHIVE_TROCKENLAUF`           | `true`             | Keine Zieländerungen.                                                                                    |
| `AUTOARCHIVE_SELBST_KLASSIFIZIEREN` | `false`            | Eigene Klassifikation durch Aktenplan.                                                                   |
| `AUTOARCHIVE_ACL_ZUORDNUNG`         | `{}`               | JSON-Abbildung von ACL-Tag auf Paperless-Berechtigungen; leer bedeutet keine Freigabe.                   |
| `AUTOARCHIVE_TEST_GRUPPE`           | `0`                | Temporäre Gruppe für AI-Test-Zugriff; `0` deaktiviert sie.                                               |
| `AUTOARCHIVE_AKTENZEICHEN_FELD`     | `Aktenzeichen`     | Name des benutzerdefinierten Paperless-Felds.                                                            |

Für die eigene Klassifikation gelten zusätzlich `CLASSIFIER_MODE` (Standard `best-effort`) und optional `CLASSIFIER_FALLBACK_CODE` (im Snapshot validierte Auffangposition) aus der Klassifikatorkonfiguration. Unsichere Rückfälle und Auffangpositionen zählen nicht als qualifizierte Lernbelege.

Beispiel einer _bewusst leeren_ Zuordnung; Rechte werden erst nach Prüfung der sieben bestehenden Workflows ergänzt:

```dotenv
AUTOARCHIVE_ENABLED=true
AUTOARCHIVE_PAPERLESS_URL=https://paperless.example.test
AUTOARCHIVE_PAPERLESS_TOKEN=<separater Diensttoken>
AUTOARCHIVE_TROCKENLAUF=true
AUTOARCHIVE_SELBST_KLASSIFIZIEREN=false
AUTOARCHIVE_ACL_ZUORDNUNG={}
```

Nach Betreiberfreigabe kann ein klar belegter ACL-Tag explizit zugeordnet werden. Die Zahlen sind die tatsächlichen Paperless-Benutzer-, Gruppen- und Berechtigungskennungen der Installation; die Werte werden als opaque Zahlen behandelt und müssen mit der eingesetzten Paperless-Version geprüft werden:

```dotenv
AUTOARCHIVE_ACL_ZUORDNUNG={"ACL-Person-1":{"owner":7,"users":[{"userId":7,"permission":1}],"groups":[]}}
```

`ACL-Freigabe` darf in keinem Steuerungs-Tag und keinem Zuordnungsschlüssel vorkommen. Der Dienst lehnt das Anlegen dieses Tags auf API-Ebene ab.

## Verarbeitungsablauf

1. **Erkennung:** Der Scheduler listet Dokumente mit Trigger-Tag und – getrennt davon – mit `AI-Test`. Je Dokument und Zweck (`eingang`, `test`, `reklassifizierung`) existiert höchstens ein Auftrag; `UNIQUE(document_id, zweck)` und atomare Reservierung verhindern Doppelverarbeitung bei Parallelität und Neustarts. Vorgelagerte 404-, Passwort- oder Textextraktionsfehler bleiben getrennte dauerhafte Fehler ohne Rechteausweitung, Passwortumgehung oder Löschung.
2. **Klassifikation:** Bei eigener Klassifikation wird der OCR-Text gelesen. Der Klassifikationskern nutzt standardmäßig das Best-Effort-Profil (`CLASSIFIER_MODE=best-effort`) und höchstens zwei Modellaufrufe; `strict` bleibt für Diagnostik verfügbar. Fachliche Unsicherheit wird transparent gekennzeichnet und mit `Zuordnung prüfen` versehen, aber nicht als technischer Fehler behandelt. Bei Enthaltung, ungültiger Auswahl, Mehrdeutigkeit oder fehlenden Treffern wird deterministisch auf die beste belegte Position, gleichwertig auf die nächste gültige Oberposition oder auf die konfigurierte, im Snapshot validierte Auffangposition (`CLASSIFIER_FALLBACK_CODE`) zurückgefallen; andernfalls bleibt der explizite Prüfstatus sichtbar. Unleserliche Scans ohne Funktionsbeleg verwenden keine erfundenen Personen, Daten, Korrespondenten oder Sachverhalte: mit gültiger Auffangposition entsteht nur diese sichere Zuordnung mit Prüf-Tag und `ACL-Prüfen`, ohne Auffangposition der dauerhafte OCR-Prüfstatus. Vorhandene manuelle Werte bleiben bei unleserlichem OCR erhalten.
3. **Best-Effort-Metadaten:** Nur gültige, gesicherte Werte werden geschrieben. Ein unbekanntes Datum behält den vorhandenen Wert; ein unbekannter Korrespondent bleibt unverändert (Issue #31); ein unbekannter Dokumenttyp wird über den kontrollierten Tag `Sonstiges` ausgewiesen. Vorhandene manuelle Korrekturen werden bei Wiederholungen respektiert. Bei eigener Klassifikation wird ein unbekannter Typ aus dem Snapshot-Auffangtyp abgeleitet. Nur Tags, die der Dienst selbst vergeben hat, werden bei Reklassifizierung entfernt.
4. **Readback:** Nach dem Schreiben werden Titel, Datum, Tags und das Aktenzeichen-Feld erneut gelesen. Bei Teilfehlern bleibt der Auftrag wiederaufnehmbar; es gibt keine Erfolgsmeldung.
5. **ACL:** Rechte werden nur bei eindeutig belegter Person, konsistenter expliziter Zuordnung und erfolgreich verifizierter Metadatenpersistenz gesetzt. Ein Modellvorschlag aus der Paperless-AI-Route allein genügt nie. Bei `ACL-Prüfen`, widersprüchlichen Personen oder fehlender Zuordnung bleiben bestehende Rechte unverändert, werden `ACL-Prüfen` und `Zuordnung prüfen` gesetzt und ein Prüfeintrag erfasst. Bei Reklassifizierung werden fremde Eigentümer und bestehende Rechte nicht unbemerkt ersetzt. Der KI wird kein globales Recht und kein Superuser-Recht gewährt.
6. **Abschluss:** Erst nach Readback und abgeschlossener ACL-Behandlung werden der Trigger-Tag entfernt und `AI-Verarbeitet` gesetzt. Das Entfernen ist idempotent: Bereits verarbeitete Dokumente werden ohne erneuten Modellaufruf erkannt. Ein temporärer AI-Test-Gruppenzugriff wird vor dem Erfolgsmarker entzogen und der Entzug verifiziert. Ein Prüf-Tag aus fachlichem Rückfall ist kein technischer Fehler, sondern führt zur dokumentierten Prüfkennzeichnung.
7. **Fehler:** Technische Fehler werden begrenzt mit exponentiellem Backoff wiederholt. Dauerhafte Fehler (unleserlich, fehlende Berechtigungsinformation, widersprüchliche ACL) landen in einer kleinen, administrativ einsehbaren Prüfwarteschlange. Es gibt keine Endlosschleife und keine Löschung von Dokumenten. Betriebsprotokolle enthalten nur Kennungen, Codes und Zahlen – keine OCR-Inhalte, Namen, Anschriften oder Tokens.

## Lernzentrum und Reklassifizierung

Das Lernzentrum übernimmt weiterhin ausschließlich qualifizierte Stichwörter (Issue #8): mindestens drei unabhängige produktive Dokumentbelege, belastbare Evidenz, kein Konflikt. Häufigkeit allein löst keinen Konflikt auf; strukturelle Änderungen bleiben manuell.

Nach einem relevanten Aktenplanwechsel vergleicht der Abschlussmechanismus die fachlich relevante Signatur (Code, Bezeichnung, Hierarchie, Stichwörter, Zuordnungshinweis) je bereits verarbeitetem Dokument mit dem aktiven Snapshot. Nur betroffene Dokumente werden für `reklassifizierung` vorgemerkt; das gesamte Archiv wird nicht blind neu verarbeitet. Auslösung und Wirkung werden im Protokoll mit Aktenzeichen und Snapshot-Präfix dokumentiert. Zusätzlich ermöglicht die Aktion **Fehlgeschlagene gezielt erneut vormerken** nach ausdrücklicher Betreiberfreigabe die Wiederaufnahme dauerhaft fehlgeschlagener Eingangsaufträge (`pruefung`); erfolgreiche Dokumente bleiben unberührt, und erfolgreiche oder fehlgeschlagene Queue-Resets erfolgen nie automatisch.

## Bedienung

Die passkey-geschützte Seite `/autoarchivierung` ist nur für die Administration sichtbar. Sie zeigt Aufträge, Prüfwarteschlange und Protokoll und bietet die Aktionen **Posteingang prüfen**, **Betroffene Dokumente ermitteln** und **Erledigt** für Prüfeinträge. POST-Anfragen verlangen gleichursprüngliche Herkunft oder CSRF-Token. `/autoarchivierung/status` liefert eine JSON-Übersicht. Es gibt keinen anonymen Fachzugriff, auch nicht über Export oder Druck.

## Rollout und Rückfallplan

1. **Vorbereitung:** Betreiber prüft Version und eingebaute Verarbeitung von Paperless-AI, die sieben bestehenden ACL-Workflows (Reihenfolge, Wiederholungen, Entfernung der Steuertags) sowie die tatsächliche Paperless-Berechtigungssemantik. Abweichungen werden hier dokumentiert.
2. **Isolierter Test:** `AUTOARCHIVE_ENABLED=true`, `AUTOARCHIVE_TROCKENLAUF=true`, `AUTOARCHIVE_ACL_ZUORDNUNG={}`; synthetische Dokumente in einer Testinstanz. `./aktenplan check` muss erfolgreich sein.
3. **AI-Test-Pilot:** Separate Testdokumente mit `AI-Test`, enge Batch-Größe, Protokollauswertung. Temporäre Testgruppe nur wenn erforderlich; Entzug im Protokoll prüfen.
4. **Freigabe:** Erst nach ausdrücklicher Betreiberfreigabe `AUTOARCHIVE_TROCKENLAUF=false` und – falls überhaupt – explizite `AUTOARCHIVE_ACL_ZUORDNUNG`. Kein automatisches Umschalten durch dieses Release.
5. **Rückfall:** `AUTOARCHIVE_ENABLED=false` und Neustart genügen. Aufträge und Prüfwarteschlange bleiben in SQLite erhalten und werden beim erneuten Aktivieren wiederaufgenommen; Paperless-Dokumente werden nie gelöscht. Bereits gesetzte Tags bleiben erhalten und sind manuell korrigierbar.

## Verifikation

`./aktenplan check` umfasst die neuen Unit- und Integrationstests. Sie decken normalen Eingang, unsichere AZ-/Datum-/Korrespondenten-Fälle, unleserliche Scans, ACL-Konflikte, bestehende Eigentümer, Metadaten-Teilfehler, Wiederholungen, Neustart, Dry-Run, temporären AI-Test-Zugriff und gezielte Reklassifizierung ab. Negative Tests schließen unberechtigte Sichtbarkeit und verfrühten Abschluss aus; der HTTP-Client-Test prüft, dass `ACL-Freigabe` nie angelegt wird. Die echte ChatGPT-UI-Installation, ein echter GitHub-Push-Webhook, das reale Paperless-AI-Profil und die Produktions-ACL-Workflows bleiben externe Abnahmen.

Architekturentscheidung: [ADR 0023](adr/0023-autoarchivierung.md).
