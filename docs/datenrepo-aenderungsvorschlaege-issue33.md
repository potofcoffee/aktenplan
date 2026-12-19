# Datenrepo-Änderungsvorschläge aus Issue #33

Dieses Dokument sammelt **überprüfbare Vorschläge** für das private Datenrepository (`potofcoffee/privater-aktenplan`) und das Lernzentrum. Es enthält bewusst keine privaten Aktenzeichen, keine produktiven Dokumentinhalte und keine fest verdrahteten Sonderregeln im Anwendungscode. Die Fachredaktion prüft und vergibt die tatsächlichen Codes im Datenrepository; Änderungen werden dort versioniert und über den vorhandenen Sync-/Webhook-Pfad aktiviert.

## Ausgangslage

Der erste Inbox-Gesamtlauf zeigte, dass historische berufliche und ehrenamtliche Unterlagen sowie einige Alltagsdokumentfamilien im aktiven Aktenplan nicht zuverlässig auffindbar oder abgrenzbar waren. Die Anwendung erweitert deshalb Suchwege und Best-Effort-Rückfälle, erfindet aber keine Positionen. Fehlende Sachgebiete, Registerbegriffe und Abgrenzungshinweise müssen im Datenrepo ergänzt werden.

## Vorgeschlagene Sachgebiete (Titel zur Prüfung, Codes durch Fachredaktion)

Bitte im aktiven Plan prüfen, ob diese Themen bereits unter vorhandenen Haupt-/Sachgruppen passen. Falls nicht, als neue Sachgruppe mit vorhandener Elternstruktur anlegen:

| Thema                       | Vorschlag Bezeichnung                      | Abgrenzung/Hinweis                                                                                                        |
| --------------------------- | ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------- |
| Historische Gottesdienste   | Gottesdienst und Verkündigung              | Gottesdienstabläufe, Ordnungen, Lektions-/Predigtmaterialien; historisches Archivgut, kein aktueller dienstlicher Vorgang |
| Theologie                   | Predigten und theologische Materialien     | Predigten, Andachten, theologische Arbeits- und Studientexte; keine private Auslagenerstattung                            |
| Ökumene                     | Ökumenische Zusammenarbeit                 | Gemeinsame Arbeitskreise, Gottesdienste und Vorhaben mit anderen Kirchen                                                  |
| Gemeindeleitung             | Gremienprotokolle und Anlagen              | Sitzungsprotokolle, Anlagen, Berichte aus Gemeinde-/Kirchenleitung                                                        |
| Veranstaltungen             | Veranstaltungen und Öffentlichkeitsarbeit  | Veranstaltungsplanung, Einladungen, Konzerteinladungen, Newsletter, Pressearbeit; Konzerteinladung ist kein Ticket        |
| Kinder-/Jugendarbeit        | Kinder- und Jugendarbeit                   | Gruppen, Freizeiten, Angebote; Schutzkonzepte getrennt prüfbar                                                            |
| Prävention                  | Schutzkonzepte                             | Schutzkonzepte und Präventionsunterlagen; allgemeine Schutzinformation bleibt Informationsmaterial                        |
| Vereine/Verbände            | Vereins- und Verbandsarbeit                | Satzungen, Berichte, Korrespondenz; keine heutigen dienstlichen Vorgänge                                                  |
| Lebensmittel                | Lebensmittelbelege                         | Quittungen über Lebensmitteleinkäufe; keine Erstattungs- oder Gesundheitsunterlagen                                       |
| Kfz-Steuer                  | Kfz-Steuer und SEPA-Mandate                | Sachzweck Kraftfahrzeugsteuer; SEPA-Zahlungsform allein ist kein Sachbeleg                                                |
| Versicherung                | Versicherungsbeitragsanpassung             | Mitteilungen über Beitragsanpassungen; keine allgemeine Rechnung                                                          |
| Medizinische Vorbereitung   | Medizinische Vorbereitungshinweise         | Vorbereitungs-/Patienteninformationen und Anleitungen; kein Befundbericht                                                 |
| Nachrufe                    | Nachrufe                                   | Nachrufe und Gedenktexte; Abgrenzung zur allgemeinen Todesanzeige                                                         |
| Lieferscheine               | Lieferscheine                              | Warenbegleitscheine; keine Rechnung                                                                                       |
| Gutscheine/Tickets          | Gutscheine und Tickets                     | Gutscheine und Eintrittskarten; Konzerteinladung ist kein Ticket                                                          |
| Bankmitteilungen            | Bankmitteilungen                           | Allgemeine Bankmitteilungen; keine Kontoauszüge                                                                           |
| Führungszeugnis             | Führungszeugnisse                          | Führungszeugnisse/Bescheinigungen; allgemeine Rechts- und Schutzinformationen sind getrennt                               |
| Rechts-/Schutzinformationen | Allgemeine Rechts- und Schutzinformationen | Merkblätter und Schutzhinweise; kein Führungszeugnis                                                                      |

## Registerbegriffe (`register/stichwoerter.yaml`)

Für die oben genannten Bereiche fehlende, eindeutige Stichwörter mit dem jeweils zuständigen Ziel ergänzen. Besonders zu prüfen sind Begriffe aus dem Inbox-Lauf:

- Gottesdienstablauf/Gottesdienstabläufe, Predigt, theologische Materialien
- Ökumene/ökumenische Zusammenarbeit, Gemeindeleitung, Gremienprotokoll/Gremienprotokolle
- Veranstaltungsplanung, Konzerteinladung/Konzerteinladungen, Newsletter, Pressearbeit
- Kinderarbeit, Jugendarbeit, Schutzkonzept/Schutzkonzepte
- Vereinsarbeit, Verbandsarbeit
- Lebensmittelbeleg/Lebensmittelbelege
- Kfz-Steuer, SEPA-Mandat, Versicherungsbeitragsanpassung
- medizinische Vorbereitungshinweise/Vorbereitungshinweis
- Nachruf, Lieferschein/Lieferscheine, Gutschein, Ticket, Bankmitteilung
- Führungszeugnis/Führungszeugnisse, Rechtsinformation, Schutzinformation/Schutzinformationen

Keine mehrdeutigen Stichwortziele anlegen; ein Begriff darf nur auf fachlich zuständige Ziele zeigen. Synonyme, die versehentlich verschiedene Bedeutungen vermischen (etwa Zahlungsform und Sachzweck), nicht als Stichwort übernehmen, sondern über `classification_hint` abgrenzen.

## `classification_hint`-Vorschläge

- Historische berufliche/ehrenamtliche Unterlagen sind Archivgut der archivierenden Personen und keine heutigen dienstlichen Vorgänge oder privaten Auslagenerstattungen.
- Kfz-Steuer-SEPA-Mandat: Sachzweck Kraftfahrzeugsteuer; die bloße Zahlungsform SEPA begründet keine allgemeine Zahlungsposition.
- Lebensmittelbeleg: Quittung über Lebensmitteleinkauf; kein Buchungsbeleg mit Auslagenauszahlung.
- Medizinische Vorbereitungshinweise: Anleitung/Patienteninformation; kein Befundbericht.
- Versicherungsbeitragsanpassung: Mitteilung der Versicherung; keine beliebige Rechnung.
- Führungszeugnis als Bescheinigung/Zeugnis von allgemeinen Rechts-/Schutzinformationen abgrenzen.
- Einladung/Konzerteinladung von Ticket/Gutschein abgrenzen.

## Lernzentrum

Nach Aktivierung des Lernzentrums können bestätigte, wiederkehrende neue Begriffe kontrolliert als Stichwortvorschläge erscheinen. Automatische Übernahmen setzen weiterhin mindestens drei unabhängige qualifizierte Dokumentbelege ohne Konflikt voraus; unsichere Rückfälle und Auffangpositionen zählen ausdrücklich nicht als qualifizierte Belege. Strukturelle Aktenplanänderungen (neue Sachgruppen, Untergruppen, Einzelakten, Hinweise) bleiben manuell im Datenrepository und werden nicht automatisch veröffentlicht.

## Konfigurationsbedarf der Installation

Falls eine Auffangposition fachlich freigegeben ist, wird deren Aktenzeichen ausschließlich in der geschützten `.env` als `CLASSIFIER_FALLBACK_CODE` gesetzt und muss im aktiven Snapshot vorhanden sein. Ohne gültige Auffangposition bleibt bei fehlenden Treffern der explizite Prüfstatus sichtbar; die Anwendung erzeugt keine Ersatzposition.
