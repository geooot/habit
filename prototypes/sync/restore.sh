#!/usr/bin/env bash
set -euo pipefail
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
bash local.sh node restore.ts "$tmp" backup
bash local.sh --restore "$tmp/source.dump" node restore.ts "$tmp" reconnect
