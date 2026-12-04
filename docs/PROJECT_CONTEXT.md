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
- **Images**: amd64 only, built and pushed to `container.cjparish.uk/musicmash` with `make build` / `make push` (tags: git describe + `latest`).
- **No GitHub CI**: checks (`pnpm format:check`, `lint`, `typecheck`, `test`) are run locally.
- **User docs**: `README.md` (features, Docker setup, library paths, security, env vars, development, API) and `deploy/docker-compose.example.yml`; keep both in sync with config and routes.

## Done (milestone 1: foundation)

- Root: pnpm workspace, shared tsconfig (Bundler resolution), ESLint, Prettier, ignore files (`.pnpm-store` ignored).
- `server/src`: `config.ts` (env via zod; empty strings treated as unset), `ipAllowlist.ts` (`net.BlockList`), `ffmpeg.ts` (version probe), `app.ts` (helmet without HSTS/upgrade-insecure-requests because it runs over plain HTTP, `/api/health`, `/api/system`, SPA fallback when `WEB_DIST` is set), `index.ts`.
- `web/src`: Mantine AppShell with a System status page; Vite proxies `/api` to `:8787`.
- `.devcontainer`: typescript-node:24 + FFmpeg + pnpm, Lidarr sidecar, `./data/music` mounted at `/music` (read-only in dev), `.env.example` for `LIDARR_API_KEY`.
- `Dockerfile`: multi-stage, node:24-slim (bookworm, FFmpeg 5.1), tini, runs as `node`, port 8787, healthcheck.
- `deploy/portainer-stack.yml`: user `568:568`, library mounted `/music:ro`.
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

## Done (milestone 4: transcoding, pending visual review)

- `server/src/files.ts`: shared helpers (track file resolution + stat, archive entry names, `Artist - Album (Year)` names, `sendLocalFile`).
- `server/src/presets.ts`: 23 fixed presets (MP3 320/V0/V2/192/128, AAC 256/192/128, Opus 192/128/96, Vorbis q8/q6/q4, FLAC, FLAC 16/44.1, ALAC, ALAC 16/44.1, WAV 16/24, AIFF 16/24, WavPack). Lossy presets cap the rate at 44.1/48 kHz via `aformat`; 16-bit presets dither (`aresample` triangular, soxr for 44.1 kHz). Paths are passed as `file:` URLs and must be absolute. `/api/presets` exposes only id/group/label/extension/lossless.
- Two FFmpeg steps per file: audio-only encode (`-map 0:a:0 -map_metadata 0`, `-progress pipe:1`) then, for containers with cover art (MP3, M4A, FLAC, AIFF), a stream-copy remux adding the source's first picture. An attached picture stream makes FFmpeg report `out_time` as N/A, which is why art is not copied in the encode. If the remux fails, the audio-only file is kept and a warning logged. Opus/Vorbis/WAV/WavPack get no art.
- `server/src/ffmpeg.ts` `runFfmpeg`: `spawn` without a shell, AbortSignal kills with SIGKILL, last 4 KB of stderr kept for logs (`FfmpegError`).
- `server/src/jobs.ts`: `WorkerPool` (`TRANSCODE_CONCURRENCY`, default half the cores capped at 4; aborted queued tasks leave the queue), `Job` (progress from Lidarr track durations, emits throttled to 250 ms), `JobManager` (in memory; outputs in `CACHE_DIR/jobs/<uuid>/`, wiped at startup; max 50 active jobs -> 429; first file failure aborts the rest; failed/cancelled output deleted at once; jobs and output expire after `CACHE_TTL_HOURS`).
- `server/src/transcode.ts`: `GET /api/presets`, `GET/POST /api/jobs` (`{kind: 'track'|'album', id, preset}`), `GET/DELETE /api/jobs/:id` (DELETE cancels an active job or dismisses a finished one), `GET /api/jobs/events` (one SSE stream for all jobs, `snapshot`/`update`/`remove` events, 15 s keep-alive, ended in `preClose` so shutdown is not blocked), `GET|HEAD /api/jobs/:id/download` (track file, or ranged ZIP named `Artist - Album (Year) [Preset].zip`). Errors shown to clients name only the file, never paths.
- `errors.ts` gained `HttpError` (safe message + status) and passes through Fastify 4xx errors such as malformed JSON.
- Web: `web/src/jobs.ts` mirrors the SSE stream into the `['jobs']` query and auto-downloads jobs started in the current tab when they finish. Album page: "Convert to" preset select (remembered in localStorage), "Convert album" button, per-track menu (original or convert), job cards for that album. Activity page lists all jobs; nav badge counts active jobs. System page shows concurrency.
- Real-FFmpeg preset tests are skipped when FFmpeg is missing.
- Verified: lint, typecheck, format, 142 tests; live album job (13 FLAC -> MP3 V0 in 16 s, tags + art kept, ZIP passes `unzip -t`); live ALAC 16/44.1 track; SSE through the Vite proxy; every preset checked on bookworm's FFmpeg 5.1 (the image's version) as well as 7.1.

## Pending

- Visual review of the browse pages, download buttons and conversion UI in a browser.
- Lidarr sidecar in the devcontainer is probably redundant now that a real Lidarr is used.
- Portainer stack: set `PATH_MAPPINGS` or mount the library at Lidarr's path (`/mnt/media/music`).
- Consider a newer FFmpeg build (jellyfin-ffmpeg or static) than bookworm's 5.1 (all presets work on 5.1).
- WavPack output from 24-bit sources is reported as 32-bit by ffprobe (still lossless).
- Commits are local only; no remote has been pushed.

## Milestones

1. ~~Foundation~~
2. ~~Browse~~
3. ~~**Direct download**: original files and album ZIP (store mode, HTTP range support).~~
4. ~~**Transcoding**: presets (MP3 CBR/VBR, AAC, Opus, Vorbis, FLAC, ALAC, WAV, AIFF, WavPack), worker pool, `ffmpeg -progress pipe:1`, SSE progress, cancellation.~~
5. **Player** (planned below): persistent in-browser player, plus the content-hash track cache it needs.
6. **Cache**: move job outputs onto the content-hash cache so identical track+preset transcodes are reused, TTL cleanup, Lidarr webhook invalidation.
7. **Polish**: responsive layout, accessibility, size estimates, v1.0 release.

## Plan: milestone 5, in-browser player

Decisions (confirmed): persistent player bar with a queue; MP3 320 kbps as the fallback/listening format; stream originals by default with a "data saver" toggle that always uses MP3.

1. **Content-hash track cache** (`server/src/trackCache.ts`): output for (source path, size, mtime, preset id, FFmpeg version) stored at `CACHE_DIR/tracks/<sha256>.<ext>`; in-flight requests for the same key share one FFmpeg run; written to a temp name and renamed on success; hourly sweep deletes files unused for `CACHE_TTL_HOURS` (touch on read). A source change gives a new key, so stale output is never served.
2. **Stream routes** (track-file ID only, inline `Content-Disposition`, ranges, GET+HEAD):
   - `/api/stream/track/:fileId`: the original file.
   - `/api/stream/track/:fileId/mp3`: MP3 320 from the track cache (audio only, no art remux), waiting for the encode before the first byte so seeking and `Content-Length` work. HEAD warms the cache without sending a body.
   - Listening encodes run in a separate 2-slot pool so they never wait behind bulk conversion jobs, and they are not shown in Activity.
   - `sendDownload` gains an inline/attachment option.
3. **Player store** (`web/src/player.ts`): one `HTMLAudioElement` owned by a small external store (`useSyncExternalStore`); queue items carry file ID, title, artist, album, album ID, cover URL, duration, extension. Source choice: original if `canPlayType` accepts the file's MIME type (e.g. `audio/flac`, `audio/mp4; codecs="alac"`, `audio/ogg; codecs="opus"`) and data saver is off, else MP3; on a media `error` with the original, retry the MP3 at the same position. Volume and data saver persist in localStorage. Prefetch: HEAD the next item's MP3 when it will need one.
4. **Player bar** (`AppShell.Footer`): artwork, title/artist (links to the album), previous/play-pause/next, seek slider with elapsed/total, volume, data-saver toggle, badge showing what is playing (e.g. "FLAC" or "MP3 320"). Compact layout on mobile. Media Session API for OS media keys and lock-screen controls; space bar toggles play when focus is not in an input.
5. **Album page**: "Play album" button, play button on each track row, highlight of the playing track; missing tracks are skipped in the queue.
6. **Tests and docs**: route tests (inline disposition, ranges, HEAD, cache reuse and invalidation on mtime/size change, in-flight dedupe), a real-FFmpeg MP3 test, browser check of the player in Chrome, Firefox and Safari; README features/API updated. Commit after each step.
