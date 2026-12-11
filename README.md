# MusicMash

A web app for browsing a [Lidarr](https://lidarr.audio) music library and downloading tracks or whole albums, either as the original files or converted with FFmpeg to another format and bitrate.

MusicMash is a standalone companion to Lidarr. Lidarr plugins can't add UI pages, so this isn't a plugin. It reads the library through Lidarr's API and serves files from a read-only mount of the same library.

## Features

- Browse artists, albums and tracks with artwork, quality, bitrate and sample rate details.
- Search titles, artists and albums from the header (press `/` or Ctrl/⌘+K). Results appear as you type; Enter opens a full results page where tracks can be played.
  - Every word must match somewhere. Matching ignores case and accents, tolerates small typos and matches word beginnings, so `buble chris` finds Michael Bublé's _Christmas_.
  - Narrow a word to one field with `artist:`, `album:` or `title:`, and quote exact phrases: `artist:pogues "new york"`.
  - Featured artists are searchable too (`kirsty` finds "The Pogues feat. Kirsty MacColl" on a compilation). Their credits are fetched from MusicBrainz in the background, compilations first, at most one request per second.
  - Albums and tracks without files are hidden unless you switch off **Only with files**.
  - The index is built at startup and refreshed from Lidarr every 15 minutes.
- See each track's own artists, not just the album artist, e.g. "The Pogues feat. Kirsty MacColl" on a Various Artists compilation. Credited artists that are in your library link to their artist page, and the player shows the track's artists.
  - Credits come from MusicBrainz, using the release Lidarr has matched. Each album is looked up once and cached in `CONFIG_DIR` for 30 days.
  - If MusicBrainz can't be reached, the file's own `ARTIST`/`ARTISTS` tags are used, then the album artist.
- Listen in the browser before downloading. A player bar stays at the bottom of every page with a queue, seeking, volume, media keys and lock-screen controls.
  - The original file is streamed when the browser can play it. Otherwise (e.g. ALAC or AIFF in Chrome, WavPack), or with **Data saver** switched on, it's converted to MP3 320 kbps.
  - The first play of a converted track waits for its conversion; the next track in the queue is converted in advance.
  - Space toggles play/pause.
- Download original files, or a whole album as a ZIP. Downloads can be resumed because HTTP range requests are supported.
- Convert a track or album to any of these presets:

  | Group   | Presets                                  |
  | ------- | ---------------------------------------- |
  | MP3     | 320 kbps CBR, V0, V2, 192 kbps, 128 kbps |
  | AAC     | 256, 192, 128 kbps (`.m4a`)              |
  | Opus    | 192, 128, 96 kbps                        |
  | Vorbis  | q8, q6, q4                               |
  | FLAC    | original resolution, 16-bit / 44.1 kHz   |
  | ALAC    | original resolution, 16-bit / 44.1 kHz   |
  | WAV     | 16-bit, 24-bit                           |
  | AIFF    | 16-bit, 24-bit                           |
  | WavPack | original resolution                      |

  Tags are always kept. Cover art is embedded in MP3, AAC, FLAC, ALAC and AIFF output. Lossy presets are capped at 48 kHz, and 16-bit presets are dithered.

- Progress is shown live, and conversions can be cancelled. The Activity page lists every conversion, and a finished conversion downloads automatically in the tab that started it.
- Converted files, including those made for listening, are kept in the cache for `CACHE_TTL_HOURS` and then deleted. The music library is never written to.

## Running with Docker

The image is built for `linux/amd64`. It includes FFmpeg and runs as the unprivileged `node` user on port 8787.

1. Copy [deploy/docker-compose.example.yml](deploy/docker-compose.example.yml) to `docker-compose.yml`.
2. Create a `.env` file next to it containing `LIDARR_API_KEY=...`. You'll find the key in Lidarr under Settings > General > Security.
3. Set `LIDARR_URL` and the library volume. Then make sure MusicMash can open the paths Lidarr reports (see [Library paths](#library-paths)).
4. Run `docker compose up -d` and open `http://<host>:8787`.

For TrueNAS with Portainer, see [deploy/portainer-stack.yml](deploy/portainer-stack.yml).

### Library paths

Lidarr reports where each file lives on its own filesystem, for example `/data/music/Artist/Album/01 Track.flac`. MusicMash looks files up by Lidarr's track-file ID and then opens that path. So the library has to be reachable inside the container, either:

- at the same path Lidarr uses, with `MUSIC_ROOT` set to that path (simplest), or
- at a different path, with `PATH_MAPPINGS` translating Lidarr's path prefix into it, e.g. `PATH_MAPPINGS=/data/music=/music`.

MusicMash refuses to serve anything that resolves outside `MUSIC_ROOT`.

### Security

There is no login. Access is restricted by client IP address:

- `ALLOWED_NETWORKS` defaults to the private ranges (`10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`, `fc00::/7`). Loopback is always allowed.
- Behind a reverse proxy, set `TRUST_PROXY` to the proxy's address range so the real client address is taken from `X-Forwarded-For`.
- Don't expose MusicMash directly to the internet.

The Lidarr API key stays on the server. Artwork is fetched through MusicMash, and file paths are never sent to the browser.

The only request MusicMash makes to the internet is to `musicbrainz.org`, for track artist credits. These lookups are made from the server, limited to one per second, and identify themselves with a MusicMash User-Agent. To make search cover featured artists, every album is looked up once in the background and then cached for 30 days.

## Configuration

| Variable                | Default                       | Description                                                                                    |
| ----------------------- | ----------------------------- | ---------------------------------------------------------------------------------------------- |
| `LIDARR_URL`            |                               | Lidarr base URL, e.g. `http://192.168.1.10:8686`. Required along with the API key.             |
| `LIDARR_API_KEY`        |                               | Lidarr API key.                                                                                |
| `MUSIC_ROOT`            | `/music`                      | Library mount inside the container. Only files under this path are served.                     |
| `PATH_MAPPINGS`         |                               | Comma-separated `lidarrPath=localPath` prefixes. The longest match wins.                       |
| `CACHE_DIR`             | `/cache`                      | Where converted files are written. Must be writable.                                           |
| `CONFIG_DIR`            | `/config`                     | Persistent data: cached MusicBrainz credits (`musicbrainz/`). Should be writable.              |
| `CACHE_TTL_HOURS`       | `24`                          | How long finished conversions and their files are kept.                                        |
| `TRANSCODE_CONCURRENCY` | half the CPU cores, at most 4 | Number of FFmpeg processes run in parallel.                                                    |
| `ALLOWED_NETWORKS`      | private ranges                | Comma-separated CIDR ranges allowed to connect. A `/0` range allows everyone (with a warning). |
| `TRUST_PROXY`           |                               | Comma-separated CIDR ranges of trusted reverse proxies.                                        |
| `PORT` / `HOST`         | `8787` / `0.0.0.0`            | Listen address.                                                                                |
| `LOG_LEVEL`             | `info`                        | `fatal`, `error`, `warn`, `info`, `debug`, `trace` or `silent`.                                |

Conversions are held in memory. They are lost when the container restarts, and their leftover files are removed at startup.

## Building the image

Publishing a GitHub release tagged `vX.Y.Z` runs the tests, then builds the image and pushes `X.Y.Z`, `X.Y` and `latest` to `ghcr.io/chrisparish/musicmash`, using the workflow's own `GITHUB_TOKEN`. Pre-releases (e.g. `v1.0.0-rc.1`) push only their own version. GHCR packages start out private, so make the package public after the first release (or log in to `ghcr.io` on the Docker host). Every push also runs the tests ([.github/workflows](.github/workflows)).

To build locally:

```sh
make build                 # build into the local Docker engine
docker login ghcr.io       # with a personal access token that has write:packages
make push                  # build and push :<git describe, without the v> and :latest
```

Override `REGISTRY`, `IMAGE`, `VERSION` or `PLATFORM` as needed, e.g. `make push VERSION=1.0.0`.

## Development

The repository includes a dev container with Node 24, pnpm and FFmpeg.

1. Copy `.devcontainer/.env.example` to `.devcontainer/.env`. Fill in `LIDARR_URL` and `LIDARR_API_KEY`, and set `MEDIA_HOST_PATH` to the host folder that contains the library. That folder is mounted read-only at `/mnt/media`, and `MUSIC_ROOT` is `/mnt/media/music`.
2. Open the folder in the dev container. Dependencies are installed automatically.
3. Run `pnpm dev`. The web UI is served on port 5173 and proxies `/api` to the server on port 8787.

| Command             | Purpose                                                       |
| ------------------- | ------------------------------------------------------------- |
| `pnpm dev`          | Server (tsx watch) and web (Vite) together                    |
| `pnpm test`         | Vitest. FFmpeg preset tests are skipped if FFmpeg is missing. |
| `pnpm lint`         | ESLint                                                        |
| `pnpm typecheck`    | TypeScript across all packages                                |
| `pnpm format:check` | Prettier (`pnpm format` to fix)                               |
| `pnpm build`        | Production build of all packages                              |

### Layout

- `shared/` holds the API types shared by server and web.
- `server/` is the Fastify 5 API. It contains the Lidarr client, downloads, ZIP streaming, FFmpeg presets and the job manager.
- `web/` is the React 19 UI, built with Mantine 8, TanStack Router and TanStack Query.
- `deploy/` holds the Compose and Portainer examples.
- [docs/PROJECT_CONTEXT.md](docs/PROJECT_CONTEXT.md) records decisions, progress and next steps.

### API

| Method       | Path                                                  | Description                                                                                          |
| ------------ | ----------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| GET          | `/api/health`, `/api/system`                          | Health check; version, FFmpeg and Lidarr status                                                      |
| GET          | `/api/artists`, `/api/artists/:id`, `/api/albums/:id` | Library browsing                                                                                     |
| GET          | `/api/albums/:id/credits`                             | Per-track artist credits (MusicBrainz, file tags or album artist), keyed by Lidarr track ID          |
| GET          | `/api/search?q=&limit=20&files=with`                  | Artists, albums and tracks matching `q` (filters and phrases as above); `files=all` includes missing |
| GET          | `/api/media/:entity/:id/:file`                        | Artwork proxied from Lidarr                                                                          |
| GET / HEAD   | `/api/download/track/:fileId`                         | Original track file, by Lidarr track-file ID                                                         |
| GET / HEAD   | `/api/download/album/:albumId`                        | Album as an uncompressed ZIP                                                                         |
| GET / HEAD   | `/api/stream/track/:fileId`                           | Original track for playback (inline, ranges)                                                         |
| GET / HEAD   | `/api/stream/track/:fileId/mp3`                       | MP3 320 kbps for playback, converted and cached on first request; HEAD only warms the cache          |
| GET          | `/api/presets`                                        | Conversion presets                                                                                   |
| GET / POST   | `/api/jobs`                                           | List conversions, or start one with `{ "kind": "track" \| "album", "id": 1, "preset": "mp3-320" }`   |
| GET          | `/api/jobs/events`                                    | Server-sent events (`snapshot`, `update`, `remove`) for all conversions                              |
| GET / DELETE | `/api/jobs/:id`                                       | Conversion status; DELETE cancels an active one or dismisses a finished one                          |
| GET / HEAD   | `/api/jobs/:id/download`                              | Converted track, or album ZIP                                                                        |
