#!/usr/bin/env bash
# Builds and starts KanbAI and the scrum poker room in Docker (compose.yaml), then prints the links.
# Forge tokens come from gh / glab for the hosts in KanbAI's config and are passed to the container,
# never written.
# The facilitator key is kept in ~/.config/kanbai-poker/host-key, so its link survives restarts.
set -euo pipefail
cd "$(dirname "$0")"

poker_port="${POKER_PORT:-4343}"
poker_dir="${XDG_CONFIG_HOME:-$HOME/.config}/kanbai-poker"
config_dir="${KANBAI_CONFIG_DIR:-$HOME/.config/kanbai}"
mkdir -p "$poker_dir" "$config_dir"
export KANBAI_CONFIG_DIR="$config_dir"

# One KANBAI_TOKEN_<HOST> for github.com and each forge host followed in KanbAI's config. The override file lists only
# the variable names: compose takes their values from this shell.
token_compose="$poker_dir/compose.tokens.yaml"
token_vars=()
while IFS=' ' read -r forge host; do
  [ -n "$host" ] || continue
  var="KANBAI_TOKEN_$(printf '%s' "$host" | tr '[:lower:]' '[:upper:]' | sed 's/[^A-Z0-9]/_/g')"
  case "$forge" in
    github) token="$(gh auth token --hostname "$host" 2>/dev/null || true)" ;;
    gitlab) token="$(glab config get token --host "$host" 2>/dev/null || true)" ;;
    *) continue ;;
  esac
  [ -n "$token" ] || { echo "warning: no token for $host ($forge auth login)" >&2; continue; }
  export "$var=$token"
  token_vars+=("$var")
done < <(node -e '
  const fs = require("fs");
  // No configuration yet (first start): github.com still gets its token.
  const { repos = [] } = fs.existsSync(process.argv[1])
    ? JSON.parse(fs.readFileSync(process.argv[1], "utf8"))
    : {};
  const seen = new Set();
  for (const { forge, host } of [{ forge: "github", host: "github.com" }, ...repos]) {
    const line = `${forge} ${host.trim().toLowerCase().replace(/\/+$/, "")}`;
    if (!seen.has(line)) { seen.add(line); console.log(line); }
  }' "$HOME/.config/kanbai/config.json" 2>/dev/null || true)
{
  printf 'services:\n  kanbai:\n    environment:'
  if [ ${#token_vars[@]} -eq 0 ]; then printf ' []\n'; else printf '\n'; printf '      - %s\n' "${token_vars[@]}"; fi
} > "$token_compose"

key_file="$poker_dir/host-key"
if [ ! -s "$key_file" ]; then
  (umask 077 && head -c 18 /dev/urandom | base64 | tr '+/' '-_' | tr -d '=\n' > "$key_file")
fi
POKER_HOST_KEY="$(cat "$key_file")"
export POKER_HOST_KEY
export KANBAI_POKER_URL="http://localhost:${poker_port}/#host=${POKER_HOST_KEY}"

# Docker Desktop on WSL publishes ports on Windows, so the team reaches the Windows LAN address.
if [ -z "${POKER_PUBLIC_URL:-}" ]; then
  if command -v powershell.exe >/dev/null; then
    lan_ip="$(powershell.exe -NoProfile -Command '(Get-NetIPConfiguration | Where-Object { $_.IPv4DefaultGateway -ne $null -and $_.NetAdapter.Status -eq "Up" } | Select-Object -First 1).IPv4Address.IPAddress' | tr -d '\r')"
  else
    lan_ip="$(hostname -I | cut -d' ' -f1)"
  fi
  POKER_PUBLIC_URL="http://${lan_ip}:${poker_port}"
fi
export POKER_PUBLIC_URL

docker compose -f compose.yaml -f "$token_compose" up -d --build

echo
echo "KanbAI:            http://localhost:${KANBAI_PORT:-4242}"
echo "Poker team link:   $POKER_PUBLIC_URL"
echo "Facilitator link:  $KANBAI_POKER_URL  (keep it to yourself; also in KanbAI's sidebar)"
