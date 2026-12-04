# MusicMash project context

## Goal

Web app (styled like Lidarr) to browse the music library via the Lidarr API and download tracks/albums as the original file or transcoded with FFmpeg to any standard format/bitrate. Transcodes are temporary and never touch the library. Shipped as a Docker image (amd64 only) for TrueNAS via Portainer. Development happens in the devcontainer.

## Decisions (confirmed)

- **Lidarr plugin not viable**: plugins can only add indexers, download clients, import lists, notifications and metadata; they cannot add UI pages. MusicMash is a standalone companion app.
- **Stack**: TypeScript pnpm monorepo
  - `shared/`: API types, TypeScript source bundled into consumers
  - `server/`: Fastify 5, zod 4, tsup bundle, vitest
  - `web/`: React 19, Vite 7, Mantine 8, TanStack Query
- **No authentication**; access limited by IP allowlist `ALLOWED_NETWORKS` (CIDR csv, default RFC1918 + `fc00::/7`; loopback always allowed). `TRUST_PROXY` (CIDR csv) for reverse proxies. A `/0` range allows everything and logs a warning.
- **Transcode cache**: keep 24 hours then delete (`CACHE_TTL_HOURS`).
- **Input formats** must include Ogg and Opus containers.
- **Images**: amd64 only, published to GHCR by GitHub Actions.

## Done (milestone 1: foundation)

- Root: pnpm workspace, shared tsconfig (Bundler resolution), ESLint, Prettier, ignore files (`.pnpm-store` ignored).
- `server/src`: `config.ts` (env via zod; empty strings treated as unset), `ipAllowlist.ts` (`net.BlockList`), `ffmpeg.ts` (version probe), `app.ts` (helmet without HSTS/upgrade-insecure-requests because it runs over plain HTTP, `/api/health`, `/api/system`, SPA fallback when `WEB_DIST` is set), `index.ts`.
- `web/src`: Mantine AppShell with a System status page; Vite proxies `/api` to `:8787`.
- `.devcontainer`: typescript-node:24 + FFmpeg + pnpm, Lidarr sidecar, `./data/music` mounted at `/music` (read-only in dev), `.env.example` for `LIDARR_API_KEY`.
- `Dockerfile`: multi-stage, node:24-slim (bookworm, FFmpeg 5.1), tini, runs as `node`, port 8787, healthcheck.
- `deploy/portainer-stack.yml`: user `568:568`, library mounted `/music:ro`.
- `.github/workflows/ci.yml`: format, lint, typecheck, test, build, then image push.
- Verified: lint, typecheck, 20 tests, build, Docker build and smoke test.

## Done (milestone 2: browse, pending visual review)

- `server/src/lidarr.ts`: Lidarr v1 client (`X-Api-Key`, 15s timeout, zod-validated responses, `LidarrError` with HTTP status).
- `server/src/library.ts`: `/api/artists`, `/api/artists/:id`, `/api/albums/:id` (tracks merged with track files; file paths never sent to clients), `/api/media/:entity/:id/:file` image proxy (filename regex allowlist, `?v=lastWrite` makes responses immutable). Lidarr 404 maps to 404, other failures to 502, not configured to 503.
- Image URLs are only emitted when Lidarr's `url` has `lastWrite` (meaning Lidarr holds a local copy). Lidarr only resizes artist images; album `cover-500` falls back to full size.
- `server/src/pathMapping.ts`: `PATH_MAPPINGS` (`/lidarr/path=/local/path` csv, longest prefix wins); results outside `MUSIC_ROOT` are rejected. Not used until milestone 3.
- `buildApp(config, { lidarr })` accepts a stub client for tests.
- Web: TanStack Router (code-based, `web/src/router.tsx`), pages under `web/src/pages/` (Artists grid with search, Artist with fanart header and discography grouped by type with "show without files" toggle, Album with track table, System).
- Dev Lidarr: `https://lidarr.cjparish.uk` (v3.2.1); credentials in gitignored `.devcontainer/.env`. Lidarr paths are `/mnt/media/music/...`; the devcontainer mounts `${MEDIA_HOST_PATH:-/Volumes/media}` read-only at `/mnt/media` with `MUSIC_ROOT=/mnt/media/music` (needs a container rebuild).
- Verified: lint, typecheck, 52 tests, build, live endpoints through the Vite proxy.

## Done (milestone 3: direct download, pending visual review)

- `server/src/errors.ts`: shared API error handler (zod 400, not configured 503, Lidarr 404/502, `FileUnavailableError` 404 with paths only logged). `app.ts` registers library and download routes in one scope with it.
- `server/src/httpRange.ts`: single-range `Range` parsing (multi-range and malformed headers fall back to 200), `If-Range` by strong ETag, 416, RFC 5987 `Content-Disposition`, `sendDownload` helper. Routes use explicit GET+HEAD with `exposeHeadRoute: false` because Fastify's implicit HEAD route drains stream bodies.
- `server/src/zip.ts`: store-mode ZIP with data descriptors (bit 3) and UTF-8 names; exact size known before streaming so `Content-Length` and ranges work. CRCs are computed while streaming and kept in an LRU `CrcCache` (path+size+mtime); a ranged request reads earlier file data only when a needed CRC is unknown. ZIP64 extra fields/EOCD are emitted only when sizes, offsets or entry count need them.
- `server/src/download.ts`: `/api/download/track/:id` (Lidarr track-file ID) and `/api/download/album/:id` (ZIP named `Artist - Album (Year).zip`, entries `AlbumFolder/[disc folder/]file` in natural path order). Paths go through `createPathResolver(PATH_MAPPINGS, MUSIC_ROOT)` and must be regular files.
- Web: album page has a "Download ZIP" button and a per-track download icon.
- Verified: lint, typecheck, format, 94 tests; real album ZIPs pass `unzip -t` and Python `zipfile`; cold-cache ranged album download matches the full archive; ZIP64 central directory parsed by `unzip -l` and Python (sparse 5 GiB test).

## Pending

- Visual review of the browse pages and download buttons in a browser.
- Lidarr sidecar in the devcontainer is probably redundant now that a real Lidarr is used.
- Portainer stack: set `PATH_MAPPINGS` or mount the library at Lidarr's path (`/mnt/media/music`).
- Git repo initialized (`main`) with no commits yet; git user identity is not configured in the container.
- Consider a newer FFmpeg build (jellyfin-ffmpeg or static) than bookworm's 5.1.

## Milestones

1. ~~Foundation~~
2. ~~Browse~~
3. ~~**Direct download**: original files and album ZIP (store mode, HTTP range support).~~
4. **Transcoding**: presets (MP3 CBR/VBR, AAC, Opus, Vorbis, FLAC, ALAC, WAV, AIFF, WavPack), worker pool, `ffmpeg -progress pipe:1`, SSE progress, cancellation.
5. **Cache**: content-hash keys, 24h TTL cleanup, Lidarr webhook invalidation.
6. **Polish**: responsive layout, accessibility, size estimates, preview player, v1.0 release.
