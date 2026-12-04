FROM mcr.microsoft.com/devcontainers/typescript-node:24

RUN apt-get update \
  && export DEBIAN_FRONTEND=noninteractive \
  && apt-get install -y --no-install-recommends ffmpeg sqlite3 \
  && rm -rf /var/lib/apt/lists/*

RUN npm install -g pnpm@10
