# syntax=docker/dockerfile:1.7
ARG NODE_VERSION=24.24.0
FROM node:${NODE_VERSION}-slim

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

# `kanbai serve` binds 127.0.0.1 only and checks Host/Origin against its own port, so the relay
# listens on the container interface with the same port number, and the host must publish that
# same port (e.g. 127.0.0.1:4242:4242).
# Run it with an init as PID 1 (`init: true` in compose.yaml, `docker run --init`): node ignores
# SIGTERM as PID 1, and nothing would reap the relay.
COPY --chmod=755 <<'EOF' /usr/local/bin/kanbai-docker
#!/bin/sh
set -e
ip="$(hostname -i | cut -d' ' -f1)"
socat TCP-LISTEN:"$KANBAI_PORT",bind="$ip",fork,reuseaddr TCP:127.0.0.1:"$KANBAI_PORT" &
exec node /app/packages/cli/dist/bin.js serve --no-open --port "$KANBAI_PORT" "$@"
EOF

ENV KANBAI_PORT=4242
EXPOSE 4242
ENTRYPOINT ["kanbai-docker"]
