#!/usr/bin/env bash
# Lädt ausschließlich eine Kandidatenvorlage; ändert Paperless nicht.
set -Eeuo pipefail
umask 077
if [[ $# != 3 ]]; then
  echo "Benutzung: bash paperless-format-fetch.sh HTTPS-EXPORT-URL HEADER-DATEI ZIELDATEI" >&2
  exit 2
fi
url=$1
header_file=$2
dest=$3
if [[ "$url" != https://*/api/exports/paperless/filename-format ]]; then
  echo "HTTPS-Export-URL ohne Query erforderlich." >&2
  exit 2
fi
if [[ ! -f "$header_file" || -L "$header_file" ]]; then
  echo "Geschützte Header-Datei fehlt." >&2
  exit 2
fi
mode=$(stat -c '%a' "$header_file")
if [[ "$mode" != 600 && "$mode" != 400 ]]; then
  echo "Header-Datei muss Modus 600 oder 400 haben." >&2
  exit 2
fi
temp=$(mktemp "$(dirname "$dest")/.paperless-format.XXXXXX")
headers=$(mktemp "$(dirname "$dest")/.paperless-headers.XXXXXX")
trap 'rm -f -- "$temp" "$headers"' EXIT
status=$(curl --disable --proto '=https' --tlsv1.2 --silent --show-error --fail \
  --max-time 60 --max-filesize 60000 --header "@$header_file" \
  --dump-header "$headers" --output "$temp" --write-out '%{http_code}' -- "$url")
if [[ "$status" != 200 ]] || ! grep -qF '{% set aktenplan = ' "$temp"; then
  echo "Kein gültiger Paperless-Export." >&2
  exit 1
fi
digest=$(sha256sum "$temp" | awk '{print $1}')
etag=$(awk 'tolower($1) == "etag:" {gsub(/\r/, "", $2); print $2}' "$headers" | tail -n 1)
if [[ "$etag" != "\"$digest\"" ]]; then
  echo "Prüfsumme der Vorlage stimmt nicht überein." >&2
  exit 1
fi
if cmp -s -- "$temp" "$dest"; then
  echo "Kandidatenvorlage unverändert."
else
  mv -f -- "$temp" "$dest"
  echo "Neue Kandidatenvorlage bereit. Keine Produktivkonfiguration geändert."
fi
