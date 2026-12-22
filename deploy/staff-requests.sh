#!/usr/bin/env bash
#
# staff-requests.sh — approve the staff accounts organisations ask for in
# Settings, People. Run on the server:
#
#     bash deploy/staff-requests.sh list
#     bash deploy/staff-requests.sh approve <request id>
#     bash deploy/staff-requests.sh decline <request id> "why"

set -euo pipefail
docker exec lyne_api node scripts/staff-requests.js "$@"
