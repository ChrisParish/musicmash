# MusicMash

Read [docs/PROJECT_CONTEXT.md](../docs/PROJECT_CONTEXT.md) for goals, decisions, progress and next steps, and keep it updated as work completes.

- pnpm monorepo: `shared/`, `server/` (Fastify), `web/` (React + Mantine). Run `pnpm dev`, `pnpm test`, `pnpm lint`, `pnpm typecheck`, `pnpm format:check`.
- The music library is mounted read-only; never write to it. Transcodes go to `CACHE_DIR`.
- Build FFmpeg arguments only from fixed presets and spawn without a shell.
- Look up files by Lidarr track-file ID, never by client-supplied paths.
