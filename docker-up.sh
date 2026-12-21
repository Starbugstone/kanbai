#!/usr/bin/env bash
set -euo pipefail

repo="$(cd "$(dirname "$0")" && pwd)"
state_dir="${XDG_CONFIG_HOME:-$HOME/.config}/kanbai-poker"

if ! node -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 20 ? 0 : 1)' 2>/dev/null; then
  echo "docker-up.sh needs Node.js 20 or later on this machine." >&2
  exit 1
fi

docker build --target docker-up --output "$state_dir/launcher" "$repo"
exec node "$state_dir/launcher/docker-up.mjs" --compose-file "$repo/compose.yaml" --state-dir "$state_dir"
