# syntax=docker/dockerfile:1.7
FROM node:24-slim

RUN apt-get update \
  && apt-get install -y --no-install-recommends socat \
  && rm -rf /var/lib/apt/lists/* \
  && corepack enable

WORKDIR /app
RUN chown node:node /app
USER node

COPY --chown=node:node . .
RUN corepack install && pnpm install --frozen-lockfile && pnpm build

# `kanbai serve` binds 127.0.0.1 only and checks Host/Origin against its own port, so the relay
# listens on the container interface with the same port number, and the host must publish that
# same port (e.g. 127.0.0.1:4242:4242).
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
