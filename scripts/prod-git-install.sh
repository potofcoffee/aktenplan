#!/usr/bin/env bash
set -Eeuo pipefail

container=private-aktenplan-web-1
app_dir="$(docker inspect --format '{{index .Config.Labels "com.docker.compose.project.working_dir"}}' "$container")"
[[ -d "$app_dir" ]] || { echo "Der laufende Container verweist auf kein erreichbares Installationsverzeichnis." >&2; exit 1; }
site_dir="$(dirname "$app_dir")"
site_name="$(basename "$app_dir")"
repo_url=https://github.com/potofcoffee/aktenplan.git
timestamp="$(date -u +%Y%m%dT%H%M%SZ)"
stage="$site_dir/.$site_name-git-stage-$timestamp-$$"
backup="$site_dir/$site_name-pre-git-$timestamp-$$"
failed="$site_dir/$site_name-git-failed-$timestamp-$$"
cutover_started=false
stage_created=false

rollback() {
  result=$?
  trap - ERR
  if [[ "$cutover_started" == true && -d "$backup" ]]; then
    printf 'Git-Deployment fehlgeschlagen; stelle die vorherige Installation wieder her.\n' >&2
    if [[ -d "$app_dir" ]]; then mv "$app_dir" "$failed"; fi
    mv "$backup" "$app_dir"
    (cd "$app_dir" && ./aktenplan prod update) || {
      printf 'Automatischer Rollback-Build schlug fehl. Alte Installation liegt unter %s.\n' "$app_dir" >&2
      exit 1
    }
  fi
  [[ "$stage_created" != true || ! -d "$stage" ]] || rm -rf -- "$stage"
  exit "$result"
}
trap rollback ERR

[[ ! -e "$backup" && ! -e "$failed" && ! -e "$stage" ]] || {
  echo "Ein Migrationspfad existiert bereits; kein Wechsel durchgeführt." >&2
  exit 1
}

[[ -d "$app_dir" && -f "$app_dir/.env" && -f "$app_dir/compose.production.yaml" ]] || {
  echo "Bestehende Installation, .env oder Produktions-Compose-Datei fehlt." >&2
  exit 1
}
for file in secrets/git_deploy_key secrets/known_hosts secrets/backup_identity; do
  [[ -f "$app_dir/$file" ]] || { printf 'Erforderliche Konfigurationsdatei fehlt: %s\n' "$file" >&2; exit 1; }
done
[[ -f "$app_dir/secrets/learning_deploy_key" ]] || install -m 600 /dev/null "$app_dir/secrets/learning_deploy_key"

[[ "$(docker inspect --format '{{.State.Health.Status}}' "$container")" == healthy ]] || {
  echo "Der aktuelle Prod-Container ist nicht gesund; kein Wechsel durchgeführt." >&2
  exit 1
}
volume="$(docker inspect --format '{{range .Mounts}}{{if eq .Destination "/var/lib/aktenplan"}}{{.Name}}{{end}}{{end}}' "$container")"
[[ "$volume" == private-aktenplan_aktenplan-data ]] || {
  printf 'Unerwartetes Datenvolume (%s); kein Wechsel durchgeführt.\n' "$volume" >&2
  exit 1
}

archive_name="pre-git-deploy-$timestamp.tar.gz.age"
compose=(docker compose --env-file "$app_dir/.env" -f "$app_dir/compose.production.yaml")
printf 'Erstelle verschlüsseltes SQLite- und Anwendungsbackup im bestehenden Datenvolume.\n'
"${compose[@]}" exec -T web node dist/cli.js backup --name "$archive_name" </dev/null
"${compose[@]}" exec -T web sh -lc "age -d -i /run/secrets/backup_identity /var/lib/aktenplan/backups/$archive_name >/dev/null" </dev/null

mkdir -m 700 "$stage"
stage_created=true
git clone --branch main --single-branch "$repo_url" "$stage"
cp -a "$app_dir/.env" "$stage/.env"
cp -a "$app_dir/secrets" "$stage/secrets"
cmp -s "$app_dir/.env" "$stage/.env"
for file in secrets/git_deploy_key secrets/known_hosts secrets/backup_identity secrets/learning_deploy_key; do
  cmp -s "$app_dir/$file" "$stage/$file"
done
[[ -z "$(git -C "$stage" status --porcelain)" ]] || {
  echo "Der neue Checkout enthält unerwartete Änderungen." >&2
  exit 1
}
volumes="$(docker compose --project-name private-aktenplan --env-file "$stage/.env" -f "$stage/compose.production.yaml" config --volumes)"
[[ "$volumes" == aktenplan-data ]] || {
  printf 'Der neue Compose-Stand würde unerwartete Volumes verwenden: %s\n' "$volumes" >&2
  exit 1
}

mv "$app_dir" "$backup"
chmod 700 "$backup"
cutover_started=true
mv "$stage" "$app_dir"
printf 'Aktualisiere Produktionscontainer aus Git-Checkout %s.\n' "$(git -C "$app_dir" rev-parse --short HEAD)"
(cd "$app_dir" && ./aktenplan prod update)
[[ "$(docker inspect --format '{{.State.Health.Status}}' "$container")" == healthy ]]
[[ "$(docker inspect --format '{{range .Mounts}}{{if eq .Destination "/var/lib/aktenplan"}}{{.Name}}{{end}}{{end}}' "$container")" == "$volume" ]]
cmp -s "$app_dir/.env" "$backup/.env"
for file in secrets/git_deploy_key secrets/known_hosts secrets/backup_identity secrets/learning_deploy_key; do
  cmp -s "$app_dir/$file" "$backup/$file"
done

git -C "$app_dir" status --short --branch
printf 'Prod ist Git-basiert. Datenvolume unverändert: %s. Rollback-Kopie: %s\n' "$volume" "$backup"
cutover_started=false
trap - ERR
