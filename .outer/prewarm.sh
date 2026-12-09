#!/usr/bin/env bash
set -euo pipefail

export ELECTRON_SKIP_BINARY_DOWNLOAD=1

if ! node --version >/dev/null 2>&1; then
  node_shim="$PWD/.cache/prewarm-bin"
  mkdir -p "$node_shim"
  ln -sf "$(command -v bun)" "$node_shim/node"
  export PATH="$node_shim:$PATH"
fi

bun install --frozen-lockfile
bunx --bun turbo run build --filter='@outer/product-outer...' --filter=@outer/web

if ! bun run --cwd products/outer prepare:plugins; then
  echo "prewarm: plugin preparation failed, so a Task prepares the plugins it needs itself" >&2
fi

if ! bunx --bun turbo run typecheck; then
  echo "prewarm: the typecheck failed on this version, so its cache holds only the packages that passed" >&2
fi
