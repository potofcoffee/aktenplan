"""Nur lesende Prüfung in der Django-Shell der Paperless-Instanz 3.6.1."""

import json
import os
from collections import Counter
from pathlib import Path

from django.conf import settings
from documents.file_handling import format_filename
from documents.models import CustomFieldInstance, Document

template = Path(os.environ["PAPERLESS_PREVIEW_TEMPLATE"]).read_text(encoding="utf-8").strip()
prefix = "{% set aktenplan = "
if not template.startswith(prefix):
    raise RuntimeError("Exportformat unbekannt.")
mapping, _ = json.JSONDecoder().raw_decode(template[len(prefix):])
if not isinstance(mapping, dict) or not mapping:
    raise RuntimeError("Leere oder ungültige Aktenplan-Zuordnung.")

stats = Counter()
failures = []
paths = set()
root_cache = {}


def mark_error(document, reason):
    failures.append((document.pk, reason))


def root_data(root):
    if root.pk not in root_cache:
        instance = CustomFieldInstance.global_objects.filter(
            document=root, field__name="Aktenzeichen"
        ).first()
        code = str(instance.value or "").strip() if instance else ""
        if not code:
            stats["ohne_aktenzeichen"] += 1
        elif code not in mapping:
            stats["unbekanntes_aktenzeichen"] += 1
        else:
            stats["gueltiges_aktenzeichen"] += 1
        root_cache[root.pk] = format_filename(root, template)
    return root_cache[root.pk]


def check_target(document, filename, category, root_dir, existing_name):
    if len(str(filename)) > Document.MAX_STORED_FILENAME_LENGTH:
        mark_error(document, "Datenbank-Pfadlimit")
    if any(len(part.encode("utf-8")) > 255 for part in filename.parts):
        mark_error(document, "Dateisystem-Namenslimit")
    target = (root_dir / filename).resolve()
    if not target.is_relative_to(root_dir.resolve()):
        mark_error(document, "Pfad außerhalb des Medienverzeichnisses")
    key = (category, str(target))
    if key in paths:
        mark_error(document, "Doppelter Zielpfad")
    paths.add(key)
    if target.exists() and (
        not existing_name or target != (root_dir / existing_name).resolve()
    ):
        mark_error(document, "Ziel bereits belegt")


for doc in Document.objects.select_related("root_document").iterator():
    stats["dateidatensaetze"] += 1
    root = doc.root_document or doc
    base = root_data(root)
    if not base:
        mark_error(doc, "Vorlage erzeugt keinen Dateinamen")
        continue
    suffix = f"_v{doc.version_index}" if doc.root_document_id else ""
    target = Path(base)
    original = target.with_name(target.name + suffix + doc.file_type)
    check_target(doc, original, "original", settings.ORIGINALS_DIR, doc.filename)
    if doc.has_archive_version:
        archive = target.with_name(target.name + suffix + ".pdf")
        check_target(doc, archive, "archive", settings.ARCHIVE_DIR, doc.archive_filename)

print(json.dumps({"statistik": dict(stats), "fehler": failures}, ensure_ascii=False))
if failures:
    raise SystemExit(1)
