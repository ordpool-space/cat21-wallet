#!/bin/bash
# Fails unless the parts of the chain lane together hold each of its tests
# exactly once: check-chain-parts.sh <number of parts>, in apps/extension.
set -euo pipefail
parts=$1
out=$(mktemp -d)
trap 'rm -rf "$out"' EXIT

tests_of() {
  pnpm exec playwright test --config playwright.config.chain.ts --list --reporter=list "$@" |
    awk '/ › /'
}

tests_of | sort >"$out/whole"
for part in $(seq 1 "$parts"); do
  tests_of "--shard=$part/$parts" >"$out/part-$part"
  echo "part $part of $parts: $(awk 'END { print NR }' "$out/part-$part") tests"
  [ -s "$out/part-$part" ] || { echo "::error::part $part holds no test"; exit 1; }
done
cat "$out"/part-* | sort >"$out/parts"
if ! diff "$out/whole" "$out/parts"; then
  echo "::error::the parts do not hold each test exactly once"
  exit 1
fi
echo "whole lane: $(awk 'END { print NR }' "$out/whole") tests, each in one part"
