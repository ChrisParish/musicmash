import { describe, expect, it } from 'vitest';
import { loadConfig } from './config';

describe('loadConfig', () => {
  it('applies defaults', () => {
    const config = loadConfig({});
    expect(config.port).toBe(8787);
    expect(config.cacheTtlHours).toBe(24);
    expect(config.lidarr).toBeNull();
    expect(config.allowedNetworks).toContain('192.168.0.0/16');
  });

  it('requires both Lidarr URL and API key', () => {
    expect(loadConfig({ LIDARR_URL: 'http://lidarr:8686' }).lidarr).toBeNull();
    expect(loadConfig({ LIDARR_URL: 'http://lidarr:8686/', LIDARR_API_KEY: 'abc' }).lidarr).toEqual(
      { url: 'http://lidarr:8686', apiKey: 'abc' },
    );
  });

  it('treats empty strings as unset', () => {
    expect(loadConfig({ LIDARR_URL: '', PORT: '' }).port).toBe(8787);
  });

  it('parses network lists', () => {
    const config = loadConfig({ ALLOWED_NETWORKS: ' 10.0.0.0/8, 192.168.1.0/24 ' });
    expect(config.allowedNetworks).toEqual(['10.0.0.0/8', '192.168.1.0/24']);
  });

  it('rejects invalid networks and URLs', () => {
    expect(() => loadConfig({ ALLOWED_NETWORKS: '192.168.0.0/99' })).toThrow();
    expect(() => loadConfig({ LIDARR_URL: 'ftp://lidarr' })).toThrow();
  });

  it('parses path mappings', () => {
    expect(loadConfig({ PATH_MAPPINGS: '/mnt/media/music=/music' }).pathMappings).toEqual([
      { from: '/mnt/media/music', to: '/music' },
    ]);
    expect(() => loadConfig({ PATH_MAPPINGS: 'music=/music' })).toThrow();
  });
});
