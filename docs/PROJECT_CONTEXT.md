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
- **Images**: amd64 only, `ghcr.io/chrisparish/musicmash`. Published by `.github/workflows/release.yml` when a GitHub release is published (tag `vX.Y.Z` -> `X.Y.Z`, `X.Y`, `latest`; pre-releases only their version; logs in with `GITHUB_TOKEN`, `packages: write`). The package must be made public after the first push for unauthenticated pulls. `make build` / `make push` for local builds (git describe without `v`, plus `latest`).
- **CI**: `.github/workflows/test.yml` runs format, lint, typecheck, test (with FFmpeg installed) and build on every push; the release workflow calls it before building the image.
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

## Done (track artist credits, pending browser check)

- Investigation: Lidarr's v1 API has no per-track artist (track/trackfile resources only carry the album artist's `artistId`; every track on a Various Artists release has the same ID). Lidarr's tag writer puts a single primary track artist in `ARTIST` (`Performers = [track.ArtistMetadata.Name]`), so files lose "feat." credits. MusicBrainz release lookups give full per-track artist credits and matched Lidarr's `foreignTrackId` for 87/87 tracks on _Now That's What I Call Christmas_.
- Decision (option C): MusicBrainz credits first, file tags as fallback, then the album artist; all cached.
- `server/src/musicbrainz.ts`: release lookup (`inc=recordings+artist-credits`), zod-validated, UUID-checked IDs, requests serialised at ≥1.1 s apart, 15 s timeout, User-Agent `MusicMash/<version> ( https://github.com/ChrisParish/musicmash )`. Each credited artist keeps its credited name, MBID and join phrase.
- `server/src/tags.ts`: ffprobe (no shell, `file:` path) reads format and stream tags; `ARTISTS` values (joined with `;` by FFmpeg) become individual artists, else `ARTIST`.
- `server/src/credits.ts`: `CreditsService` uses the monitored release (else the first). Credits are cached as `CONFIG_DIR/musicbrainz/<releaseId>.json` (written atomically), refreshed after 30 days, and a stale copy is used if a refresh fails. Failed lookups are not retried for 10 minutes; concurrent lookups are shared. Tag reads go through a 4-slot pool and are cached in memory by path+size+mtime. Credited artists are linked to Lidarr artists by MBID (MusicBrainz) or name (tags). `GET /api/albums/:id/credits` returns `{ tracks: { [lidarrTrackId]: { credit, artists[{name, joinPhrase, mbid, artistId}], source } } }`. `AppDependencies` accepts `musicBrainz` (or `null` to disable) and `readTags`.
- Web: `albumCreditsQuery` loads separately from the album (10 min stale time). Tracks whose credit differs from the album artist show it under the title via `CreditLine` (artists in the library are links). A caption names the credit source. Player queue items and Media Session use the track credit.
- Verified: 160 tests (client, cache reuse, stale-on-failure with back-off, tag and Lidarr fallbacks, MusicBrainz disabled, real ffprobe FLAC/Opus tags); live: compilation 291 all 87 from MusicBrainz, compilation 171 links The Pogues/The Waitresses/Frank Sinatra to their Lidarr pages, folklore "exile" shows "Taylor Swift featuring Bon Iver"; cached repeat in 90 ms. File-tag fallback not checked live (the `/mnt/media` mount was stale).
- Possible follow-up: write the full credit (`ARTIST`, `ARTISTS`) into converted files' tags.

## Done (search, pending browser check)

Decisions (confirmed): free text plus optional `artist:`/`album:`/`title:` filters and quoted phrases; fuzzy, prefix and accent-insensitive matching; featured artists searchable via background MusicBrainz fetching for all albums; header box with instant results plus a full results page; albums/tracks without files hidden by default ("Only with files").

- `server/src/searchQuery.ts`: `parseQuery` (unknown prefixes stay plain text; unterminated quotes run to the end) and `normalize` (NFKD accent stripping, typographic quotes/dashes folded, lower case).
- `server/src/search.ts`: `SearchIndex` holds one MiniSearch index of artist, album and track documents (fields `title`, `album`, `artist`; track `artist` = MusicBrainz credit when cached plus the album artist). Data: `getArtists`, `getAllAlbums`, and per artist `getArtistTracks` + `getArtistTrackFiles` (4 at a time); credits read cache-only (`releaseCredits(id, { network: false })`). Clauses are ANDed; filtered clauses use only their field; phrases disable fuzzy/prefix and are post-filtered on the normalised stored field text. Fuzzy 0.2 for words of 4+ characters, prefix matching, title boost 1.5. Built on first use (and at startup by `index.ts` via `app.searchIndex`), refreshed every 15 minutes; results grouped per type with totals. `GET /api/search?q=&limit=&files=with|all` (q 1-200 chars, limit 1-100).
- Credit warming: after each build, `CreditsService.warm` fetches uncached or stale releases one at a time (compilations and Various Artists first) in batches of 25, rebuilding the index after any batch that fetched something. A pass stops at the first failure and resumes at the next refresh. MusicBrainz 404s are cached as empty. The MusicBrainz client retries 503 (its rate-limit response) up to 3 times, honouring `Retry-After` or backing off from 2 s, inside the request queue so all callers slow down.
- Lidarr client gained `getAllAlbums`, `getArtistTracks`, `getArtistTrackFiles`; `toArtistSummary`/`toAlbumSummary`/`toTrackFileInfo` are exported from `library.ts`.
- Web: `SearchBox` (Mantine Combobox in the header; `/` or mod+K focuses; 200 ms debounce; 5 results per type; selecting an artist/album navigates, a track plays; Enter with nothing highlighted opens the results page). `/search?q=&files=all` page (`SearchPage`): input synced to the URL (300 ms), "Only with files" switch, syntax help, artist/album cards (`ArtistCard`, `AlbumCard` now exported) and a playable track table (queue = playable results). `searchQuery` keeps previous results while typing; `queueFromSearch` in `player.ts`.
- Verified: 182 tests (parser, fuzzy/prefix/accent, AND semantics, field filters, phrases, files filter, limits/totals, featured artists after warming, validation, 503 retry, warm stop-on-failure, 404 caching); live (291 albums, 4,432 tracks): index build ~5 s at startup, searches ~2-30 ms; `kirsty`, `ed sheeran`, `bon iver`, `artist:pogues christmas`, `title:"last christmas"`, `ramstein sonne` all return the expected tracks.

## Pending

- Visual review of the browse pages, download buttons, conversion UI and player in a browser (Chrome, Firefox, Safari).
- Live check of the player against the real library once the `/mnt/media` host mount is reconnected.
- Lidarr sidecar in the devcontainer is probably redundant now that a real Lidarr is used.
- Portainer stack: set `PATH_MAPPINGS` or mount the library at Lidarr's path (`/mnt/media/music`).
- Consider a newer FFmpeg build (jellyfin-ffmpeg or static) than bookworm's 5.1 (all presets work on 5.1).
- WavPack output from 24-bit sources is reported as 32-bit by ffprobe (still lossless).
- Repository: https://github.com/ChrisParish/musicmash (`main`); first CI run on GitHub still to be checked.

## Milestones

1. ~~Foundation~~
2. ~~Browse~~
3. ~~**Direct download**: original files and album ZIP (store mode, HTTP range support).~~
4. ~~**Transcoding**: presets (MP3 CBR/VBR, AAC, Opus, Vorbis, FLAC, ALAC, WAV, AIFF, WavPack), worker pool, `ffmpeg -progress pipe:1`, SSE progress, cancellation.~~
5. ~~**Player**: persistent in-browser player, plus the content-hash track cache it needs.~~
6. **Cache**: move job outputs onto the content-hash cache so identical track+preset transcodes are reused, TTL cleanup, Lidarr webhook invalidation.
7. **Polish**: responsive layout, accessibility, size estimates, v1.0 release.

## Done (milestone 5: player, pending browser check)

Decisions (confirmed): persistent player bar with a queue; MP3 320 kbps as the fallback/listening format; stream originals by default with a "data saver" toggle that always uses MP3.

- `server/src/trackCache.ts`: `TrackCache` stores output at `CACHE_DIR/tracks/<sha256>.<ext>`, keyed on source path, size, mtime, the preset's encode/muxer options, the cover-art flag and the FFmpeg version (so preset or FFmpeg changes also invalidate). Concurrent requests share one encode; output is written to a `.part.` file and renamed. Reads touch only atime so ETag/Last-Modified stay stable; an hourly sweep (and one at startup) deletes files whose atime and mtime are both older than `CACHE_TTL_HOURS`. Encodes time out after 10 minutes and are aborted on shutdown.
- `server/src/stream.ts`: `GET|HEAD /api/stream/track/:id` (original, inline) and `/api/stream/track/:id/mp3` (MP3 320 from the track cache, audio only, waits for the encode; HEAD warms the cache). Listening encodes use their own 2-slot `WorkerPool`, separate from conversion jobs, and do not appear in Activity. `sendDownload`/`sendLocalFile` take an `inline` disposition.
- `web/src/player.ts`: singleton `Player` around one `HTMLAudioElement`, exposed through `usePlayer(selector)` (`useSyncExternalStore`). Chooses the original when `canPlayType` accepts the file's MIME type and data saver is off; a media error on the original retries the MP3 at the same position. Volume and data saver persist in localStorage. Loading a track HEADs the next track's MP3 when it will need one. Media Session metadata, position state and play/pause/previous/next/seek handlers. Previous restarts the track after 3 s.
- `web/src/components/PlayerBar.tsx` in `AppShell.Footer` (collapsed when nothing is loaded): artwork, title, artist/album link, previous/play-pause/next, seek and volume sliders, source badge ("FLAC" or "MP3 320"), data-saver switch, close. Volume and data saver hidden on small screens; space toggles playback unless focus is on an interactive element.
- Album page: "Play album", per-track play/pause buttons, highlight of the playing track; tracks without files are left out of the queue.
- Verified: lint, typecheck, format, web build, 150 tests (stream routes, cache reuse, invalidation on mtime change, in-flight dedupe, HEAD warm-up, failure cleanup, sweep, real-FFmpeg MP3 320 stream). Not yet checked in a browser or against the live library (the `/mnt/media` mount had gone stale: "Bad file descriptor").
