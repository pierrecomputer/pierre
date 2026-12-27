#!/usr/bin/env bash
set -euo pipefail

browsers=(chromium)
if [[ $1 == trees && ${TREES_CROSS_BROWSER:-} == 1 ]]; then
  browsers+=(webkit firefox)
fi

if [[ -z ${PIERRE_PLAYWRIGHT_INSTALL_DIR:-} ]]; then
  # Local runs don't install system packages. Keep the common Chromium
  # path cheap when the browser is already present.
  if [[ ${#browsers[@]} == 1 ]] && bun ./test/e2e/check-playwright-binary.ts; then
    exit 0
  fi
  exec pnpm exec playwright install "${browsers[@]}"
fi

# Moon can start both suites at once. Serialize apt on the Linux runner and
# remember which browsers have their libraries in this job, even on a warm
# browser cache. A failed install must never mark a browser ready.
mkdir -p "$PIERRE_PLAYWRIGHT_INSTALL_DIR"
exec 9>"$PIERRE_PLAYWRIGHT_INSTALL_DIR/lock"
flock 9
pending=()
for browser in "${browsers[@]}"; do
  if [[ ! -f "$PIERRE_PLAYWRIGHT_INSTALL_DIR/$browser" ]]; then
    pending+=("$browser")
  fi
done
if (( ${#pending[@]} )); then
  pnpm exec playwright install --with-deps "${pending[@]}"
  for browser in "${pending[@]}"; do
    touch "$PIERRE_PLAYWRIGHT_INSTALL_DIR/$browser"
  done
fi
