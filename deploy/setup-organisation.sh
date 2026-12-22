#!/usr/bin/env bash
#
# setup-organisation.sh — set up an organisation from one file. Run on the server:
#
#     bash deploy/setup-organisation.sh court.json            # practise, saves nothing
#     bash deploy/setup-organisation.sh court.json --apply    # saves it
#
# What the file holds and every option: apps/backend/scripts/setup-organisation.js

set -euo pipefail
file="${1:?Name the file, for example court.json}"
shift
docker exec -i lyne_api node scripts/setup-organisation.js - "$@" < "$file"
