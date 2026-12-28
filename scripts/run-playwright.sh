#!/usr/bin/env bash
set -euo pipefail

# Moon runs this in the package directory, after building the library. Passing
# the shard through the task's inputs keeps each part independently cacheable.
args=(test -c test/e2e/playwright.config.ts "$@")
if [[ -n ${PIERRE_PLAYWRIGHT_SHARD:-} ]]; then
  args+=("--shard=$PIERRE_PLAYWRIGHT_SHARD")
fi

if [[ -n ${PIERRE_PLAYWRIGHT_IMAGE:-} ]]; then
  version=$(node -p 'require("@playwright/test/package.json").version')
  if [[ $PIERRE_PLAYWRIGHT_IMAGE != *":v$version-"* ]]; then
    echo "Update the CI browser image to match Playwright $version." >&2
    exit 1
  fi

  # Blacksmith caches Docker pulls. Only a cache miss in Moon reaches Docker.
  # Keep the checkout and pinned Node binary from the runner. The image
  # supplies browsers and Linux libraries, with no host package installation.
  root=$(cd ../.. && pwd)
  exec docker run --rm --init --shm-size=2g \
    --user "$(id -u):$(id -g)" --env HOME=/tmp \
    --env CI --env NO_COLOR --env TREES_CROSS_BROWSER \
    --volume "$root:$root" --workdir "$PWD" \
    --volume "$(node -p 'process.execPath'):/usr/local/bin/node:ro" \
    "$PIERRE_PLAYWRIGHT_IMAGE" \
    node node_modules/@playwright/test/cli.js "${args[@]}"
fi

# Local development uses the existing Playwright cache and worktree ports.
if [[ ${PWD##*/} == trees && ${TREES_CROSS_BROWSER:-} == 1 ]]; then
  pnpm exec playwright install chromium webkit firefox
elif ! bun ./test/e2e/check-playwright-binary.ts; then
  pnpm exec playwright install chromium
fi
exec pnpm exec playwright "${args[@]}"
