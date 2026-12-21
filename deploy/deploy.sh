#!/usr/bin/env bash
#
# deploy.sh — build, start and prove it. Run from the repository root on the
# droplet, as the deploy user:
#
#     bash deploy/deploy.sh
#
# The API is a BUILT image: backend source changes do nothing until it is
# rebuilt, which is the single most common way a deploy appears to succeed and
# ships nothing. So the build is unconditional here rather than clever.

set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

# --project-directory is not cosmetic. Every path inside the compose file is
# written relative to the REPOSITORY ROOT (./apps/backend, ./secrets/mysql-ca.crt,
# ./deploy/Caddyfile), but Compose resolves relative paths against the directory
# the compose FILE lives in — deploy/ — so without this the build looks for
# /srv/lyne/deploy/apps/model and dies with "path not found". Running from $ROOT
# is not enough; the compose file's own location is what Compose uses.
#
# This does not rename anything: the compose file sets `name: lyne-prod` and every
# service sets container_name explicitly, so the project and containers are
# identified the same way before and after.
COMPOSE="docker compose --project-directory $ROOT -f deploy/docker-compose.prod.yml"

# The API image copies this checkout and runs as a non-root user, so every
# tracked file must be readable by others. A shell with `umask 077` (as a
# secrets-handling script once had on 9 Nov 2026) makes git write changed files
# as 600, and the container then dies with EACCES on /app/src/index.js. Force
# the normal mode back before anything is built, on deploy and on rollback.
umask 022
fix_modes() {
  git -C "$ROOT" ls-files -z | (cd "$ROOT" && xargs -0 chmod go+r)
  git -C "$ROOT" ls-files -z | (cd "$ROOT" && xargs -0 -n1 dirname | sort -u | xargs chmod go+rx)
}

log()  { printf '\n\033[1;34m==>\033[0m %s\n' "$*"; }
die()  { printf '\n\033[1;31mERROR:\033[0m %s\n' "$*" >&2; exit 1; }
warn() { printf '\n\033[1;33mWARNING:\033[0m %s\n' "$*" >&2; }

# ── Rollback ─────────────────────────────────────────────────────────────────
# The commit of the last deploy that actually answered a health check. Written
# only on success, so it can never point at a version that failed to start.
#
# CODE ONLY — this never touches the database, and that is safe for one specific
# reason: every migration in database/migrations is additive. Nothing drops or
# renames a column, so yesterday's code still understands today's schema. If
# anyone ever writes a destructive migration that stops being true and this
# becomes a way to break production quietly. Keep migrations additive; expand
# now, contract in a much later release, or not at all.
LAST_GOOD_FILE="$ROOT/.deploy-last-good"
CURRENT_SHA="$(git -C "$ROOT" rev-parse HEAD 2>/dev/null || echo '')"

# The admin app signs in through Supabase, so its bundle must carry the
# project's public address and publishable key. Vite only reads VITE_ names,
# and .env holds these two under the API's names, so they are passed across
# here; without them admin.uselyne.com loads a blank page. Read from the file
# because `deploy.sh rollback` never sources .env. NODE_ENV is unset for the
# reason given further down, before the main build. assert-production-bundle.mjs fails the
# build if the bundle could not sign in or points anywhere but production.
build_admin() {
  local url key
  url="$(sed -n 's/^SUPABASE_URL=//p' "$ROOT/.env" | tr -d "\"'")"
  key="$(sed -n 's/^SUPABASE_PUBLISHABLE_KEY=//p' "$ROOT/.env" | tr -d "\"'")"
  ( unset NODE_ENV; cd "$ROOT/apps/admin-desktop" && npm ci --silent \
      && VITE_SUPABASE_URL="$url" VITE_SUPABASE_ANON_KEY="$key" npx vite build \
      && node scripts/assert-production-bundle.mjs )
}

# The kiosk: apps/mobile's web build (App.web.tsx), which Lyne Station loads
# from https://ADMIN_DOMAIN/kiosk/. Built into the admin site after vite has
# emptied it. Its dependencies are React Native's and large, so the build is
# kept per version of apps/mobile (its git tree hash) and only made again when
# that changes; the dependencies are reinstalled only when the lockfile does.
# It takes its settings from here and app.json alone: Metro's cache kept an
# earlier build's API address (seen 21 Dec 2026), hence --clear, and no .env.
build_kiosk() {
  local tree cache lock
  tree="$(git -C "$ROOT" rev-parse HEAD:apps/mobile)" || return 1
  cache="$ROOT/.kiosk-build/$tree"
  if [ ! -f "$cache/index.html" ]; then
    lock="$(sha256sum "$ROOT/apps/mobile/package-lock.json" | cut -d' ' -f1)"
    ( unset NODE_ENV; cd "$ROOT/apps/mobile" \
        && { [ "$(cat node_modules/.lyne-lock 2>/dev/null)" = "$lock" ] \
             || { npm ci --silent --no-audit --no-fund && echo "$lock" > node_modules/.lyne-lock; }; } \
        && rm -rf "$cache.tmp" \
        && EXPO_NO_DOTENV=1 EXPO_PUBLIC_API_URL="https://${API_DOMAIN}/api" \
           npx expo export --platform web --output-dir "$cache.tmp" --max-workers 2 --clear ) || return 1
    [ -f "$cache.tmp/index.html" ] || return 1
    rm -rf "$cache" && mv "$cache.tmp" "$cache"
    ls -1dt "$ROOT"/.kiosk-build/*/ 2>/dev/null | tail -n +4 | xargs -r rm -rf
  fi
  rm -rf "$ROOT/apps/admin-desktop/dist/kiosk"
  cp -R "$cache" "$ROOT/apps/admin-desktop/dist/kiosk"
  chmod -R go+rX "$ROOT/apps/admin-desktop/dist/kiosk"
}

rollback_to() {
  local target="$1"
  warn "Rolling back to ${target}"
  git -C "$ROOT" checkout --quiet "$target" || die "could not check out ${target}. Roll back by hand."
  build_admin || warn "the admin app failed to rebuild on the rolled-back commit; the API is what matters here."
  build_kiosk || warn "the kiosk failed to rebuild on the rolled-back commit; Lyne Station kiosks show their reconnecting screen until it does."
  fix_modes
  $COMPOSE build --pull || die "the rolled-back image would not build. This droplet needs hands."
  $COMPOSE up -d --remove-orphans || die "the rolled-back containers would not start. This droplet needs hands."
  for attempt in $(seq 1 18); do
    if $COMPOSE exec -T api wget -qO- http://localhost:4000/health >/dev/null 2>&1; then
      log "Rolled back to ${target} and it is healthy."
      echo "    You are now running an OLDER commit than your branch. Fix forward, then deploy again."
      return 0
    fi
    sleep 10
  done
  die "rolled back to ${target} and it STILL will not come up. Check the database and Caddy before anything else."
}

# `bash deploy/deploy.sh rollback` — deliberate, manual, no deploy attempted.
if [ "${1:-}" = "rollback" ]; then
  [ -s "$LAST_GOOD_FILE" ] || die "no recorded last-good deploy, so there is nothing to roll back to."
  rollback_to "$(cat "$LAST_GOOD_FILE")"
  exit 0
fi

# ── Preflight ────────────────────────────────────────────────────────────────
[ -f .env ]                  || die ".env is missing. Copy deploy/env.production.example and fill it in."
[ -f secrets/mysql-ca.crt ]  || die "secrets/mysql-ca.crt is missing. Download the CA certificate from the database's Connection Details panel."

# shellcheck disable=SC1091
set -a && . ./.env && set +a

for required in MYSQL_HOST MYSQL_PASSWORD SUPABASE_URL SUPABASE_PUBLISHABLE_KEY SUPABASE_SERVICE_KEY PORTAL_HANDOFF_SECRET API_DOMAIN ADMIN_DOMAIN ALLOWED_ORIGINS; do
  [ -n "${!required:-}" ] || die "$required is empty in .env"
  [ "${!required}" != "REQUIRED" ] || die "$required is still the placeholder value"
done

case "${ALLOWED_ORIGINS}" in
  *localhost*|*127.0.0.1*|*'*'*) die "ALLOWED_ORIGINS contains localhost or a wildcard. Production takes exact public origins only." ;;
esac
[ -z "${ALLOW_DEMO_DATA_REFRESH:-}" ] || die "ALLOW_DEMO_DATA_REFRESH is set. Unset it — this is production."

# ── Which build is this? ─────────────────────────────────────────────────────
# Stamps the deployed commit onto every Sentry event, so an issue says which
# build it came from and "did the fix go out" is answerable without guessing.
# Exported (set -a is already off by here) so compose interpolates it.
#
# Entirely optional: an unset SENTRY_RELEASE groups everything under one
# release, which is less useful and not broken — and with no SENTRY_DSN none of
# this is read at all. Never fails the deploy, because a missing git history is
# not a reason to refuse to ship.
if [ -z "${SENTRY_RELEASE:-}" ]; then
  if SENTRY_RELEASE="$(git -C "$ROOT" rev-parse --short HEAD 2>/dev/null)"; then
    export SENTRY_RELEASE
    # A plain `[ ... ] && log ...` here would be the last command in this
    # branch, so under `set -e` an empty SENTRY_DSN would abort the deploy.
    if [ -n "${SENTRY_DSN:-}" ]; then
      log "Sentry release: $SENTRY_RELEASE"
    fi
  else
    unset SENTRY_RELEASE
  fi
else
  export SENTRY_RELEASE
fi

# NODE_ENV must not survive into the admin build.
#
# .env was just sourced into this shell. If it carries NODE_ENV=production, the
# `npm ci` below installs PRODUCTION DEPENDENCIES ONLY — so vite, which is a
# devDependency, is never installed, and `npx vite build` fails on a fresh
# droplet with nothing but a missing-binary error to go on.
#
# Unsetting it here is safe and is not a behaviour change for anything that
# matters: the API and the model worker get NODE_ENV from
# docker-compose.prod.yml, which sets it per-service, not from this shell. This
# runs before BOTH places that build the admin app — here and in rollback_to.
if [ -n "${NODE_ENV:-}" ]; then
  warn "NODE_ENV=${NODE_ENV} was set (almost certainly from .env) and is being unset for this run.
         With it set, npm ci skips devDependencies, vite is never installed, and the
         admin build fails. The containers take NODE_ENV from docker-compose.prod.yml,
         so nothing needs it here. Remove it from .env."
  unset NODE_ENV
fi

# ── Admin PWA ────────────────────────────────────────────────────────────────
# Caddy serves apps/admin-desktop/dist. `npm run build` there also runs
# electron-builder, which wants a desktop toolchain this droplet does not have,
# so the web build is invoked directly.
# Node is installed under ~/.local/node on the droplet, which a plain
# `ssh host 'bash deploy/deploy.sh'` does not put on PATH ("npm: command not
# found" on 4 Nov 2026). Add it here so the deploy never depends on the shell.
[ -d "$HOME/.local/node/bin" ] && export PATH="$HOME/.local/node/bin:$PATH"
log "Building the admin app"
build_admin || die "the admin app did not build into a bundle that can sign in; see the lines above."
[ -f apps/admin-desktop/dist/index.html ] || die "the admin build produced no index.html"
log "Building the kiosk (Lyne Station)"
build_kiosk || die "the kiosk did not build; see the lines above. Lyne Station kiosks load it from /kiosk/."

# ── Containers ───────────────────────────────────────────────────────────────
log "Building images"
fix_modes
$COMPOSE build --pull

log "Starting"
$COMPOSE up -d --remove-orphans

# ── The proxy's own config ───────────────────────────────────────────────────
# `up -d` leaves a running Caddy alone, and the Caddyfile is a single-file bind
# mount: git replaces the file on pull, so the running container still holds
# the OLD one and `caddy reload` would re-read that. If the file on disk differs
# from what the proxy is running, check the new one in a throwaway container,
# then restart the proxy (a second or two). A bad file stops the deploy here,
# with the old proxy still serving.
if ! $COMPOSE exec -T caddy cat /etc/caddy/Caddyfile 2>/dev/null | cmp -s - deploy/Caddyfile; then
  log "Caddyfile changed: checking it, then restarting the proxy"
  $COMPOSE run --rm --no-deps -T caddy caddy validate --config /etc/caddy/Caddyfile >/dev/null 2>&1 \
    || die "deploy/Caddyfile does not validate. The proxy was NOT restarted and is still running the previous config."
  $COMPOSE restart caddy
fi

# ── Prove it ─────────────────────────────────────────────────────────────────
log "Waiting for the API to answer"
for attempt in $(seq 1 30); do
  if $COMPOSE exec -T api wget -qO- http://localhost:4000/health >/dev/null 2>&1; then
    echo "    healthy after ${attempt}0s or less"
    break
  fi
  [ "$attempt" -lt 30 ] || {
    $COMPOSE logs --tail 60 api
    warn "the API never became healthy. Its last 60 log lines are above; a database refusing TLS is the usual cause."
    if [ -s "$LAST_GOOD_FILE" ] && [ "$(cat "$LAST_GOOD_FILE")" != "$CURRENT_SHA" ]; then
      rollback_to "$(cat "$LAST_GOOD_FILE")"
      die "deploy failed and was rolled back. Production is on the previous working commit."
    fi
    die "deploy failed, and there is no recorded last-good commit to fall back to (first deploy?). Fix it here."
  }
  sleep 10
done

# Past the health check, so this commit is known to start and answer. Record it
# as the thing to fall back to next time.
if [ -n "$CURRENT_SHA" ]; then
  printf '%s\n' "$CURRENT_SHA" > "$LAST_GOOD_FILE"
  echo "    recorded $CURRENT_SHA as the last good deploy"
fi

log "Checking the public endpoint"
if curl -fsS --max-time 15 "https://${API_DOMAIN}/health" >/dev/null; then
  echo "    https://${API_DOMAIN}/health is answering"
else
  echo "    NOT answering yet over HTTPS."
  echo "    If this is the first deploy, Caddy may still be getting its certificate;"
  echo "    give it a minute, then:  docker compose --project-directory . -f deploy/docker-compose.prod.yml logs caddy"
  echo "    If it persists, the usual cause is DNS: ${API_DOMAIN} must resolve to this droplet."
fi

log "Running state"
$COMPOSE ps

cat <<EOF

  Deployed.

    API      https://${API_DOMAIN}
    Admin    https://${ADMIN_DOMAIN}

  Worth doing now, not later:
    bash deploy/verify.sh          # the hardening checklist, checked
    bash deploy/deploy.sh rollback # if this release turns out bad — code only, never the database
    BACKUP_DIR=/srv/lyne/backups bash deploy/backup-managed-db.sh   # production backup (scripts/backup-database.sh is for local Docker only)

EOF
