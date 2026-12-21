# syntax=docker/dockerfile:1.7
ARG NODE_VERSION=24.24.0
FROM node:${NODE_VERSION}-slim AS app

RUN apt-get update \
  && apt-get install -y --no-install-recommends socat \
  && rm -rf /var/lib/apt/lists/* \
  && corepack enable

WORKDIR /app
RUN chown node:node /app
USER node

COPY --chown=node:node . .
RUN --mount=type=cache,id=kanbai-pnpm-store,target=/home/node/.pnpm-store,uid=1000,gid=1000 \
    corepack install \
 && pnpm install --frozen-lockfile --store-dir /home/node/.pnpm-store \
 && pnpm build

# KanbAI checks Host and Origin against its listening port, so publish that same port on loopback.
# Docker's published ports reach the container from the gateway of its network (docker-proxy, or
# its NAT), so the relay accepts that source only: a container on the same network, or a LAN host
# that routes to the container's address, is refused before it reaches KanbAI. Containers of other
# networks reach published ports through that gateway too, so they pass (docs/architecture.md).
# Run it with an init as PID 1 (`init: true` in compose.yaml, `docker run --init`): node ignores
# SIGTERM as PID 1, and nothing would reap the relay.
COPY --chmod=755 <<'SCRIPT' /usr/local/bin/kanbai-docker
#!/bin/sh
set -e
ip="$(hostname -i | cut -d' ' -f1)"
[ -n "$ip" ] || { echo "kanbai-docker: the container has no address to relay on" >&2; exit 1; }
# /proc/net/route gives the gateway as 8 hex digits, least significant byte first.
route="$(awk '$2 == "00000000" && $3 != "00000000" { print $3; exit }' /proc/net/route)"
case "$route" in
  [0-9A-F][0-9A-F][0-9A-F][0-9A-F][0-9A-F][0-9A-F][0-9A-F][0-9A-F]) ;;
  *) echo "kanbai-docker: no default gateway, so no source the relay could accept" >&2; exit 1 ;;
esac
byte() { printf '%d' "0x$(printf '%s' "$route" | cut -c"$1")"; }
gateway="$(byte 7-8).$(byte 5-6).$(byte 3-4).$(byte 1-2)"
socat "TCP-LISTEN:$KANBAI_PORT,bind=$ip,range=$gateway/32,fork,reuseaddr" "TCP:127.0.0.1:$KANBAI_PORT" &
exec node /app/packages/cli/dist/bin.js serve --no-open --port "$KANBAI_PORT" "$@"
SCRIPT

# The image has neither gh nor glab: tokens come from the KANBAI_TOKEN_<HOST> that docker-up.sh passes.
ENV KANBAI_PORT=4242 KANBAI_DOCKER=1
EXPOSE 4242
ENTRYPOINT ["kanbai-docker"]

FROM scratch AS docker-up
COPY --from=app /app/packages/docker-up/dist/docker-up.mjs /

# The default target: the KanbAI image.
FROM app
