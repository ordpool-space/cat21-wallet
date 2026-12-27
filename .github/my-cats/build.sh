#!/usr/bin/env bash
# Checks one commit out and builds its extension the way the browser lane does.
set -euo pipefail
sha=$(git rev-parse "$1")
git checkout --quiet --force --detach "$sha"
git log -1 --format='%H %s'
pnpm install --frozen-lockfile
rm -rf apps/extension/dist
pnpm turbo run build --filter=@leather.io/extension^... --output-logs=errors-only
cd apps/extension
pnpm run prepare:build
pnpm build:test
