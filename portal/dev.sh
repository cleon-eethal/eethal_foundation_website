#!/bin/bash
# Run the site and portal on this computer only.
#   npm run dev                 sample database
#   npm run dev -- real-2025    portal/data/real-2025
#   PORT=8788 npm run dev       another port, to run two worktrees at once
#   npm run dev -- --login ...  ask for Google sign-in, as online
set -euo pipefail
cd "$(dirname "$0")"
export NODE_USE_SYSTEM_CA=1 # trust what this computer trusts, such as a company network filter

ADMIN=(--var LOCAL_ADMIN:local-developer)
if [ "${1:-}" = --login ]; then
  ADMIN=() # needs GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET in portal/.dev.vars
  shift
fi

PORT=${PORT:-8787}
STATE=.wrangler/state
if [ $# -gt 0 ]; then
  STATE="data/$1"
  [ -d "$STATE/v3/d1" ] || { echo "No database in portal/$STATE" >&2; exit 1; }
fi

HUGO=$(command -v hugo || echo "$HOME/.local/hugo-0.154.2/hugo")
[ -x "$HUGO" ] || { echo "Hugo 0.154.2 is needed" >&2; exit 1; }

# Built separately from public/, because drafts such as the portal are included.
(cd .. && "$HUGO" -D --quiet --cleanDestinationDir -d portal/.site)
(cd .. && exec "$HUGO" -D --quiet --watch -d portal/.site) &
trap 'kill $! 2>/dev/null || true' EXIT

CI=1 npx wrangler d1 migrations apply eethal-portal --local --persist-to "$STATE" >/dev/null
echo "Using database: portal/$STATE"
echo "Open http://localhost:$PORT/portal/"
npx wrangler dev --ip 127.0.0.1 --port "$PORT" --assets .site --persist-to "$STATE" ${ADMIN[@]+"${ADMIN[@]}"}
