#!/bin/bash
# Look after the portal's databases. Laptop databases are folders in portal/data;
# "production" is the real one on Cloudflare.
#   npm run backup                          production, to portal/data/backups
#   npm run backup -- real-2025             a laptop database
#   npm run copy-down                       replace portal/data/production-copy with production
#   npm run restore -- FILE.sql NEW-NAME    load a backup into a new laptop database
#   npm run add-admin -- EMAIL NAME         NAME is a laptop database, or production
set -euo pipefail
umask 077 # these files hold students' names and emails
cd "$(dirname "$0")"
export WRANGLER_SEND_METRICS=false WRANGLER_HIDE_BANNER=true
export NODE_USE_SYSTEM_CA=1 # trust what this computer trusts, such as a company network filter

COPY=production-copy
SCRATCH=$(mktemp -d)
trap 'rm -rf "$SCRATCH"' EXIT

fail() { echo "$*" >&2; exit 1; }
d1() { CI=1 npx wrangler d1 "$@"; }

need_production() {
  ! grep -q '"database_id": "00000000-' wrangler.jsonc || fail "The production database has not been created yet."
}

need_laptop() {
  [[ "$1" =~ ^[A-Za-z0-9_-]+$ ]] || fail "'$1' is not a usable database name."
  [ -d "data/$1/v3/d1" ] || fail "No database in portal/data/$1"
}

confirm() {
  read -r -p "$1 Type yes to continue: " answer
  [ "$answer" = yes ] || fail "Nothing was changed."
}

# Prints the name of the file it wrote.
backup() {
  mkdir -p data/backups
  local file="data/backups/$1-$(date +%Y-%m-%d-%H%M%S).sql"
  if [ "$1" = production ]; then
    need_production
    d1 export eethal-portal --remote --skip-confirmation --output "$PWD/$file.part" >&2
  else
    need_laptop "$1"
    # wrangler can only export from its default folder, so point one at this database.
    mkdir -p "$SCRATCH/.wrangler"
    ln -sfn "$PWD/data/$1" "$SCRATCH/.wrangler/state"
    cp wrangler.jsonc "$SCRATCH/"
    d1 export eethal-portal --local --config "$SCRATCH/wrangler.jsonc" --output "$PWD/$file.part" >&2
  fi
  grep -q 'CREATE TABLE.*volunteers' "$file.part" || fail "The backup looks incomplete: portal/$file.part"
  mv "$file.part" "$file"
  echo "$file"
}

restore() {
  [ -f "$1" ] || fail "No such file: $1"
  [[ "$2" =~ ^[A-Za-z0-9_-]+$ ]] && [ "$2" != production ] || fail "'$2' is not a usable name for a laptop database."
  [ ! -e "data/$2" ] || fail "portal/data/$2 already exists. Choose a new name."
  # Built to one side, so a failure cannot leave half a database.
  local new="data/.new-$2"
  rm -rf "$new"
  d1 execute eethal-portal --local --persist-to "$new" --yes --file "$1" >&2
  d1 execute eethal-portal --local --persist-to "$new" --yes --command "DELETE FROM sessions" >&2
  mv "$new" "data/$2"
}

case "${1:-}" in
  backup)
    file=$(backup "${2:-production}") # on its own line, so a failure stops here
    echo "Saved portal/$file"
    ;;
  restore)
    [ $# -eq 3 ] || fail "Use: npm run restore -- FILE.sql NEW-NAME"
    restore "$2" "$3"
    echo "Ready. See it with: npm run dev -- $3"
    ;;
  copy-down)
    need_production
    if [ -d "data/$COPY" ]; then
      ! lsof +D "data/$COPY" >/dev/null 2>&1 || fail "The dev server is using that copy. Stop it first."
      confirm "This replaces portal/data/$COPY, including any changes made in it."
    fi
    file=$(backup production)
    rm -rf "data/$COPY"
    restore "$file" "$COPY"
    echo "Ready. See it with: npm run dev -- $COPY"
    ;;
  add-admin)
    [ $# -eq 3 ] || fail "Use: npm run add-admin -- EMAIL NAME (a laptop database, or production)"
    email=$(printf %s "$2" | tr '[:upper:]' '[:lower:]')
    [[ "$email" =~ ^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]+$ ]] || fail "'$2' is not a usable email address."
    if [ "$3" = production ]; then
      need_production
      confirm "$email will be able to see and change everything in the real portal."
      where=(--remote)
    else
      need_laptop "$3"
      where=(--local --persist-to "data/$3")
    fi
    d1 execute eethal-portal "${where[@]}" --yes --command \
      "INSERT INTO admins (id, email, added_at, added_by) VALUES (lower(hex(randomblob(16))), '$email', datetime('now'), 'command line') ON CONFLICT (email) DO NOTHING" >/dev/null
    echo "$email can now sign in to $3."
    ;;
  *) sed -n '2,8p' "$0"; exit 1 ;;
esac
