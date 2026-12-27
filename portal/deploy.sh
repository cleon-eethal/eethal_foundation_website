#!/bin/bash
# Publish the site and portal to Cloudflare. The live site on Vercel is not touched.
#   npm run deploy -- --dry-run    build and check everything, publish nothing
#   npm run deploy
set -euo pipefail
cd "$(dirname "$0")"
export WRANGLER_SEND_METRICS=false
export NODE_USE_SYSTEM_CA=1 # trust what this computer trusts, such as a company network filter
fail() { echo "$*" >&2; exit 1; }

DRY_RUN=
[ "${1:-}" != --dry-run ] || DRY_RUN=1
if [ -z "$DRY_RUN" ]; then
  # What is online should always match a commit, so that it can be found again.
  [ -z "$(git status --porcelain)" ] || fail "Commit your changes first."
  ! grep -q '"database_id": "00000000-' wrangler.jsonc || fail "The production database has not been created yet."
fi

HUGO=$(command -v hugo || echo "$HOME/.local/hugo-0.154.2/hugo")
[ -x "$HUGO" ] || fail "Hugo 0.154.2 is needed"

echo "Checking..."
npm run -s check
npm run -s test:sync & sync=$!
npm run -s test:worker & worker=$!
wait $sync || { wait $worker || true; fail "The sync tests failed."; }
wait $worker || fail "The portal tests failed."

# The portal is a draft so that Vercel leaves it out. Any other draft must not be published by accident.
drafts=$(cd .. && "$HUGO" list drafts | tail -n +2 | cut -d, -f1 | grep -v '^content/portal/_index.md$' || true)
[ -z "$drafts" ] || fail "These drafts would be published too: $drafts"
(cd .. && npm run -s build:css && "$HUGO" -D --quiet --minify --cleanDestinationDir -d portal/.publish)
[ -n "$DRY_RUN" ] || [ -z "$(git status --porcelain)" ] || fail "The styles were out of date and have been rebuilt. Commit them first."
cat > .publish/_headers <<'H'
/*
  X-Robots-Tag: noindex
  Strict-Transport-Security: max-age=31536000
/portal/*
  X-Frame-Options: DENY
  Referrer-Policy: no-referrer
H

if [ -n "$DRY_RUN" ]; then
  npx wrangler deploy --dry-run --assets .publish
  echo "Everything is ready. Nothing was published."
  exit 0
fi

read -r -p "Publish $(git rev-parse --short HEAD) to Cloudflare? Type yes to continue: " answer
[ "$answer" = yes ] || fail "Nothing was published."
./database.sh backup production
CI=1 npx wrangler d1 migrations apply eethal-portal --remote
npx wrangler deploy --assets .publish --message "$(git log -1 --format='%h %s')"
echo "To go back to the previous version: npx wrangler rollback (this does not undo database changes)"
