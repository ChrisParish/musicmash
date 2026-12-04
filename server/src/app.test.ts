import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from './app';
import { loadConfig } from './config';

describe('app', () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildApp(loadConfig({ LOG_LEVEL: 'silent', ALLOWED_NETWORKS: '192.168.1.0/24' }));
  });

  afterAll(() => app.close());

  it('serves health checks to allowed clients', async () => {
    const response = await app.inject({ url: '/api/health', remoteAddress: '192.168.1.20' });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ status: 'ok' });
  });

  it('rejects clients outside the allowed networks', async () => {
    const response = await app.inject({ url: '/api/health', remoteAddress: '10.0.0.5' });
    expect(response.statusCode).toBe(403);
  });

  it('reports system info', async () => {
    const response = await app.inject({ url: '/api/system' });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ lidarr: { configured: false }, cacheTtlHours: 24 });
  });

  it('returns JSON 404 for unknown API routes', async () => {
    const response = await app.inject({ url: '/api/nope' });
    expect(response.statusCode).toBe(404);
  });
});
