# Kurumi sync server. Build from the repository root (it needs worker/src):
#   docker build -f server/Dockerfile -t kurumi-server .
FROM node:24-alpine

WORKDIR /app
COPY worker/src/index.ts worker/src/index.ts
COPY server/kurumi-server.mjs server/package.json server/

# /data holds everything worth keeping. Owned by the unprivileged user the
# server runs as, so a named volume mounted there is writable.
RUN mkdir /data && chown node:node /data
VOLUME /data
USER node

ENV NODE_ENV=production HOST=0.0.0.0 PORT=8787 DATA_DIR=/data
EXPOSE 8787
HEALTHCHECK --interval=30s --timeout=3s --start-period=5s CMD wget -qO- http://127.0.0.1:8787/health || exit 1

CMD ["node", "--disable-warning=ExperimentalWarning", "server/kurumi-server.mjs"]
