#!/usr/bin/env bash
#
# Proves scripts/check-banned-hosts.sh can fail: a scratch repository with the
# banned host in a tracked file must make it exit 1, the same repository
# without it must make it exit 0, and an untracked file is not its concern.

set -euo pipefail

GUARD="$(cd "$(dirname "$0")" && pwd)/check-banned-hosts.sh"
SCRATCH="$(mktemp -d)"
trap 'rm -rf "$SCRATCH"' EXIT

git -C "$SCRATCH" init -q
echo "const api = 'https://api.ordpool.space/api';" > "$SCRATCH/clean.ts"
git -C "$SCRATCH" add clean.ts

if ! "$GUARD" "$SCRATCH" > /dev/null; then
  echo "selftest: the guard failed a repository without the banned host" >&2
  exit 1
fi

echo "// <leather-mempool-host> stays allowed" >> "$SCRATCH/clean.ts"
echo "const ws = 'wss://leather.""mempool.space/api/v1/ws';" > "$SCRATCH/untracked.ts"
if ! "$GUARD" "$SCRATCH" > /dev/null; then
  echo "selftest: the guard failed on the placeholder or an untracked file" >&2
  exit 1
fi

git -C "$SCRATCH" add untracked.ts
set +e
"$GUARD" "$SCRATCH" > /dev/null 2>&1
rc=$?
set -e
if [ "$rc" -ne 1 ]; then
  echo "selftest: the guard exited $rc for a tracked banned host, expected 1" >&2
  exit 1
fi

echo "check-banned-hosts selftest passed."
