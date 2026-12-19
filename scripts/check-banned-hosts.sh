#!/usr/bin/env bash
#
# Fails when a tracked file names a host the wallet must never use.
#
# Leather's own mempool instance is the enterprise endpoint mempool runs for
# Leather. HQ CLAUDE.md, rule "No mainnet dependency on mempool.space": it is
# used on no network. The wallet's bitcoin API is api.ordpool.space on mainnet
# and mempool.space's public paths on the test networks. The ban holds for
# every tracked file without an exception: code, tests, fixtures, docs and
# commented-out upstream code, where the host is written as
# <leather-mempool-host>.
#
# The host is assembled from two parts so this script does not name it.
#
# Usage: scripts/check-banned-hosts.sh [repo-root]   (default: this repo)

set -euo pipefail

ROOT="${1:-$(cd "$(dirname "$0")/.." && pwd)}"

BANNED_HOSTS=(
  "leather.""mempool.space"
)

status=0
for host in "${BANNED_HOSTS[@]}"; do
  # git grep exits 1 for no match, 0 for a match, above 1 for an error.
  set +e
  hits="$(git -C "$ROOT" grep -n -I -F -e "$host" -- . 2>&1)"
  rc=$?
  set -e
  if [ "$rc" -eq 0 ]; then
    echo "Banned host found in tracked files:" >&2
    echo "$hits" >&2
    status=1
  elif [ "$rc" -ne 1 ]; then
    echo "git grep failed ($rc): $hits" >&2
    exit 2
  fi
done

if [ "$status" -eq 0 ]; then
  echo "No banned host in tracked files."
fi
exit "$status"
