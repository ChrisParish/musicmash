import { availableParallelism } from 'node:os';
import { z } from 'zod';
import { parseCidr } from './ipAllowlist';
import { parsePathMappings, type PathMapping } from './pathMapping';

const DEFAULT_ALLOWED_NETWORKS = '10.0.0.0/8,172.16.0.0/12,192.168.0.0/16,fc00::/7';

const envSchema = z.object({
  PORT: z.coerce.number().int().min(1).max(65535).default(8787),
  HOST: z.string().default('0.0.0.0'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  APP_VERSION: z.string().default('dev'),
  LIDARR_URL: z.url({ protocol: /^https?$/ }).optional(),
  LIDARR_API_KEY: z.string().optional(),
  MUSIC_ROOT: z.string().default('/music'),
  PATH_MAPPINGS: z.string().default(''),
  CACHE_DIR: z.string().default('/cache'),
  CONFIG_DIR: z.string().default('/config'),
  CACHE_TTL_HOURS: z.coerce.number().positive().default(24),
  TRANSCODE_CONCURRENCY: z.coerce.number().int().min(1).max(64).optional(),
  ALLOWED_NETWORKS: z.string().default(DEFAULT_ALLOWED_NETWORKS),
  TRUST_PROXY: z.string().default(''),
  WEB_DIST: z.string().optional(),
});

export interface Config {
  port: number;
  host: string;
  logLevel: string;
  version: string;
  lidarr: { url: string; apiKey: string } | null;
  musicRoot: string;
  pathMappings: PathMapping[];
  cacheDir: string;
  configDir: string;
  cacheTtlHours: number;
  transcodeConcurrency: number;
  allowedNetworks: string[];
  trustProxy: string[];
  webDist: string | null;
}

const splitList = (value: string) =>
  value
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);

export function loadConfig(env: Record<string, string | undefined>): Config {
  // Compose files often set unused variables to an empty string; treat those as unset.
  const defined = Object.fromEntries(Object.entries(env).filter(([, value]) => value !== ''));
  const parsed = envSchema.parse(defined);

  const allowedNetworks = splitList(parsed.ALLOWED_NETWORKS);
  const trustProxy = splitList(parsed.TRUST_PROXY);
  [...allowedNetworks, ...trustProxy].forEach(parseCidr);

  return {
    port: parsed.PORT,
    host: parsed.HOST,
    logLevel: parsed.LOG_LEVEL,
    version: parsed.APP_VERSION,
    lidarr:
      parsed.LIDARR_URL && parsed.LIDARR_API_KEY
        ? { url: parsed.LIDARR_URL.replace(/\/+$/, ''), apiKey: parsed.LIDARR_API_KEY }
        : null,
    musicRoot: parsed.MUSIC_ROOT,
    pathMappings: parsePathMappings(parsed.PATH_MAPPINGS),
    cacheDir: parsed.CACHE_DIR,
    configDir: parsed.CONFIG_DIR,
    cacheTtlHours: parsed.CACHE_TTL_HOURS,
    transcodeConcurrency:
      parsed.TRANSCODE_CONCURRENCY ?? Math.min(4, Math.max(1, availableParallelism() >> 1)),
    allowedNetworks,
    trustProxy,
    webDist: parsed.WEB_DIST ?? null,
  };
}
