# syntax=docker/dockerfile:1

FROM node:24-slim AS build
RUN npm install -g pnpm@10
WORKDIR /src

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY shared/package.json shared/
COPY server/package.json server/
COPY web/package.json web/
RUN pnpm install --frozen-lockfile

COPY . .
RUN pnpm build \
  && pnpm --filter @musicmash/server deploy --prod --legacy /out

FROM node:24-slim
ARG APP_VERSION=dev

RUN apt-get update \
  && apt-get install -y --no-install-recommends ffmpeg tini \
  && rm -rf /var/lib/apt/lists/*

ENV NODE_ENV=production \
    APP_VERSION=${APP_VERSION} \
    PORT=8787 \
    MUSIC_ROOT=/music \
    CACHE_DIR=/cache \
    CONFIG_DIR=/config \
    WEB_DIST=/app/web

WORKDIR /app
COPY --from=build /out ./
COPY --from=build /src/web/dist ./web
RUN mkdir -p /config /cache /music && chown node:node /config /cache

USER node
EXPOSE 8787
VOLUME ["/config", "/cache"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+process.env.PORT+'/api/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]

ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["node", "dist/index.js"]
