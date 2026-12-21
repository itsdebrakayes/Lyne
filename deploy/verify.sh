#!/usr/bin/env bash
#
# verify.sh — check the hardening checklist in docs/HOSTING.md, on the box, out
# loud. Run on the droplet after deploy/deploy.sh:
#
#     bash deploy/verify.sh
#
# A checklist nobody re-runs is a checklist that was true once. This is the same
# list, executable, so it can be run again after every change to the server.

set -uo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# `set -e` is deliberately not on in this script — a failing check must report
# and carry on — so this cd needs its own guard. Several checks below read
# relative paths (secrets/mysql-ca.crt, deploy/backup-managed-db.sh); from the
# wrong directory they would report absent files as real failures.
cd "$ROOT" || { echo "could not cd to $ROOT" >&2; exit 1; }
# shellcheck disable=SC1091
[ -f .env ] && set -a && . ./.env && set +a

PASS=0; FAIL=0; WARN=0
ok()   { printf '  \033[1;32m✓\033[0m %s\n' "$*"; PASS=$((PASS+1)); }
no()   { printf '  \033[1;31m✗\033[0m %s\n' "$*"; FAIL=$((FAIL+1)); }
hmm()  { printf '  \033[1;33m!\033[0m %s\n' "$*"; WARN=$((WARN+1)); }
head_() { printf '\n\033[1;34m%s\033[0m\n' "$*"; }

# ── Checks that need root ────────────────────────────────────────────────────
# ufw and sshd both refuse to report to an ordinary user. This script is meant
# to be run as the deploy user, and run that way these checks used to print
# confident FAILURES for a firewall and an sshd that were correctly configured —
# which is worse than not checking them, because it teaches you to skim past the
# red. provision.sh grants a narrow NOPASSWD rule for exactly these two
# read-only commands, so the normal case reads them properly; where it cannot,
# this says so rather than guessing.
#
# Deliberately NOT `sudo -n true` to detect privilege: under the narrow rule
# `true` is not permitted, so that probe reports no access on exactly the box
# where the real commands work.
if [ "$(id -u)" -eq 0 ]; then
  as_root() { "$@"; }
else
  as_root() { sudo -n "$@" 2>/dev/null; }
fi
NEED_ROOT_HINT="needs root: re-run as 'sudo bash deploy/verify.sh', or check it from the DigitalOcean console"

head_ "Firewall"
if ! command -v ufw >/dev/null; then
  no "ufw is not installed"
else
  UFW_STATUS="$(as_root ufw status || true)"
  if [ -z "$UFW_STATUS" ]; then
    hmm "could not read ufw status — ${NEED_ROOT_HINT}"
  elif printf '%s\n' "$UFW_STATUS" | grep -q "Status: active"; then
    ok "ufw is active"
    printf '%s\n' "$UFW_STATUS" | grep -qE '^3306' && no "3306 is open to the world — close it" || ok "MySQL is not exposed"
    printf '%s\n' "$UFW_STATUS" | grep -qE '^4000' && no "4000 is open — the API should only be reachable through Caddy" || ok "the API port is not exposed"
  else
    no "ufw is not active"
  fi
fi

head_ "SSH"
SSHD_CONF="$(as_root sshd -T || true)"
if [ -z "$SSHD_CONF" ]; then
  hmm "could not read the effective sshd config — ${NEED_ROOT_HINT}"
else
  printf '%s\n' "$SSHD_CONF" | grep -q '^permitrootlogin no' && ok "root login disabled" || no "root login is still permitted"
  printf '%s\n' "$SSHD_CONF" | grep -q '^passwordauthentication no' && ok "password authentication disabled" || no "password authentication is still on"
fi

head_ "Automatic updates and fail2ban"
systemctl is-active --quiet fail2ban && ok "fail2ban is running" || no "fail2ban is not running"
systemctl is-enabled --quiet unattended-upgrades && ok "unattended security upgrades enabled" || no "unattended upgrades are off"

head_ "Containers"
# --project-directory $ROOT for the same reason as deploy.sh: the compose file's
# paths are relative to the repo root, not to deploy/. ROOT is set at the top.
COMPOSE="docker compose --project-directory $ROOT -f deploy/docker-compose.prod.yml"
for svc in caddy api model-worker; do
  state="$($COMPOSE ps --format '{{.Service}} {{.State}}' 2>/dev/null | awk -v s="$svc" '$1==s{print $2}')"
  [ "$state" = "running" ] && ok "$svc is running" || no "$svc is ${state:-absent}"
done
# `ps --format {{.Publishers}}` also lists ports that are only EXPOSED to the
# compose network (PublishedPort 0), which made this check fail on a correct
# box. `docker port` prints only ports actually bound on the host.
api_ctr="$($COMPOSE ps -q api 2>/dev/null)"
[ -n "$api_ctr" ] && [ -n "$(docker port "$api_ctr" 2>/dev/null)" ] \
  && no "the API is publishing a host port — it should be reachable only via Caddy" \
  || ok "the API publishes no host port"

head_ "TLS"
if [ -n "${API_DOMAIN:-}" ]; then
  if curl -fsS --max-time 15 "https://${API_DOMAIN}/health" >/dev/null 2>&1; then
    ok "https://${API_DOMAIN}/health answers"
    expiry="$(echo | openssl s_client -servername "$API_DOMAIN" -connect "${API_DOMAIN}:443" 2>/dev/null \
              | openssl x509 -noout -enddate 2>/dev/null | cut -d= -f2)"
    [ -n "$expiry" ] && ok "certificate valid until ${expiry}" || hmm "could not read the certificate expiry"
  else
    no "https://${API_DOMAIN}/health does not answer"
  fi
  curl -s -o /dev/null -w '%{http_code}' --max-time 10 "http://${API_DOMAIN}/health" 2>/dev/null | grep -qE '30[128]' \
    && ok "plain HTTP redirects to HTTPS" || hmm "HTTP did not redirect (check separately)"
else
  hmm "API_DOMAIN is not set — skipping the TLS checks"
fi

head_ "Kiosk"
if [ -n "${ADMIN_DOMAIN:-}" ] && [ -n "${API_DOMAIN:-}" ]; then
  kiosk_page="$(curl -fsS --max-time 15 "https://${ADMIN_DOMAIN}/kiosk/" 2>/dev/null)"
  kiosk_js="$(printf '%s' "$kiosk_page" | grep -oE '/kiosk/_expo/static/js/web/[^"]+\.js' | head -n 1)"
  if [ -z "$kiosk_js" ]; then
    no "https://${ADMIN_DOMAIN}/kiosk/ is not the kiosk build — every Lyne Station kiosk shows Reconnecting (deploy.sh build_kiosk)"
  elif [ "$(curl -fsS --max-time 30 "https://${ADMIN_DOMAIN}${kiosk_js}" 2>/dev/null | grep -cF "https://${API_DOMAIN}/api")" -gt 0 ]; then
    ok "the kiosk at https://${ADMIN_DOMAIN}/kiosk/ is built for https://${API_DOMAIN}/api"
  else
    no "the kiosk build does not point at https://${API_DOMAIN}/api — rebuild it (deploy.sh build_kiosk, which clears Metro's cache)"
  fi
else
  hmm "ADMIN_DOMAIN or API_DOMAIN is not set — skipping the kiosk check"
fi

head_ "Database"
if [ -f secrets/mysql-ca.crt ] && [ -n "${MYSQL_HOST:-}" ]; then
  ok "the CA certificate is present"
  GRANTS="$(mysql --host="$MYSQL_HOST" --port="${MYSQL_PORT:-25060}" --user="${MYSQL_USER:-lyne}" \
                  --password="${MYSQL_PASSWORD:-}" --ssl-ca=secrets/mysql-ca.crt --ssl-mode=VERIFY_CA \
                  -N -B -e 'SHOW GRANTS FOR CURRENT_USER();' 2>/dev/null)"
  if [ -n "$GRANTS" ]; then
    ok "the application login connects over verified TLS"
    echo "$GRANTS" | grep -qiE 'ALL PRIVILEGES|\bDROP\b|\bALTER\b|GRANT OPTION' \
      && no "the application login holds DDL — run deploy/init-managed-db.sh's hardening step again" \
      || ok "the application login holds DML only"
  else
    no "the application login could not connect over TLS"
  fi
  case "${MYSQL_HOST}" in
    private-*) ok "using the private (VPC) database host" ;;
    *) hmm "MYSQL_HOST is not the private- host; traffic is crossing the public internet" ;;
  esac
else
  no "secrets/mysql-ca.crt or MYSQL_HOST is missing"
fi

head_ "Configuration"
[ -z "${ALLOW_DEMO_DATA_REFRESH:-}" ] && ok "ALLOW_DEMO_DATA_REFRESH is unset" || no "ALLOW_DEMO_DATA_REFRESH is SET — unset it"
case "${ALLOWED_ORIGINS:-}" in
  *localhost*|*127.0.0.1*|*'*'*) no "ALLOWED_ORIGINS contains localhost or a wildcard" ;;
  '') no "ALLOWED_ORIGINS is empty" ;;
  *) ok "ALLOWED_ORIGINS is public origins only" ;;
esac
: "${PORTAL_HANDOFF_SECRET:=}"
[ "${#PORTAL_HANDOFF_SECRET}" -ge 32 ] && ok "PORTAL_HANDOFF_SECRET looks generated" || no "PORTAL_HANDOFF_SECRET is short or missing"
if git -C "$ROOT" ls-files --error-unmatch .env >/dev/null 2>&1; then
  no ".env is TRACKED BY GIT — remove it from the index immediately"
else
  ok ".env is not tracked by git"
fi

head_ "Backups"
# The MANAGED script, not scripts/backup-database.sh. That one shells into a
# local `lyne_db` container as root, which production does not have — pointed at
# the managed database it fails every night into a log nobody opens.
if [ -r deploy/backup-managed-db.sh ]; then
  ok "deploy/backup-managed-db.sh is present"
else
  no "deploy/backup-managed-db.sh is missing — the managed database has no backup script"
fi

if [ -r secrets/backup.env ]; then
  ok "secrets/backup.env exists (backups run as their own login)"
  perms="$(stat -c '%a' secrets/backup.env 2>/dev/null || stat -f '%Lp' secrets/backup.env 2>/dev/null || echo '')"
  case "$perms" in
    600|400) ok "secrets/backup.env is ${perms}" ;;
    '')      hmm "could not read the mode of secrets/backup.env" ;;
    *)       no "secrets/backup.env is mode ${perms} — it holds a password; chmod 600 it" ;;
  esac
else
  hmm "secrets/backup.env is absent — backups are falling back to the admin login (see deploy/README.md §5)"
fi

BACKUP_GLOB="${LYNE_BACKUP_DIR:-/srv/lyne/backups}"
latest="$(ls -t "$BACKUP_GLOB"/*.sql.gz 2>/dev/null | head -1)"
if [ -n "$latest" ]; then
  age=$(( ( $(date +%s) - $(date -r "$latest" +%s) ) / 86400 ))
  [ "$age" -le 2 ] && ok "most recent backup is ${age} day(s) old" || no "most recent backup is ${age} days old"
else
  no "no backup has ever been taken"
fi

# Match the managed script specifically. A cron line still calling the
# development script is WORSE than no cron line, because it looks scheduled and
# produces nothing — so it is called out rather than counted as a pass.
CRON="$(crontab -l 2>/dev/null || true)"
if printf '%s\n' "$CRON" | grep -q 'backup-managed-db'; then
  ok "a nightly managed-database backup is scheduled"
elif printf '%s\n' "$CRON" | grep -q 'backup-database'; then
  no "cron still calls scripts/backup-database.sh, which cannot back up a managed database — it fails nightly. Use deploy/backup-managed-db.sh"
else
  no "backups are not scheduled"
fi

# Off-site copy (deploy/offsite-backup.sh). A backup only on this disk does not
# survive losing the droplet, and the security overview says there is a copy
# elsewhere — so its absence is a failure, not a note.
if [ -s secrets/backup-passphrase ]; then
  pperms="$(stat -c '%a' secrets/backup-passphrase 2>/dev/null || stat -f '%Lp' secrets/backup-passphrase 2>/dev/null || echo '')"
  [ "$pperms" = 600 ] && ok "backup encryption passphrase is present and mode 600" || no "secrets/backup-passphrase is mode ${pperms}; chmod 600 it"
  # Ask the bucket itself, not a log: manual backups log elsewhere.
  if [ -n "$latest" ] && bash deploy/offsite-backup.sh list 2>/dev/null | grep -q "/$(basename "$latest").gpg"; then
    ok "the most recent backup was copied off the droplet, encrypted"
  else
    no "the most recent backup has no off-site copy in backup.log — run: bash deploy/offsite-backup.sh latest"
  fi
else
  no "no off-site backups: secrets/backup-passphrase is missing (deploy/README.md, Backups)"
fi

printf '\n\033[1m%d passed, %d failed, %d to look at\033[0m\n\n' "$PASS" "$FAIL" "$WARN"
[ "$FAIL" -eq 0 ] || exit 1
