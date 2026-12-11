import { buildApp } from './app';
import { loadConfig } from './config';

function readConfig() {
  try {
    return loadConfig(process.env);
  } catch (error) {
    console.error('Invalid configuration:', error instanceof Error ? error.message : error);
    process.exit(1);
  }
}

const config = readConfig();
const app = await buildApp(config);

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, async () => {
    app.log.info({ signal }, 'Shutting down');
    await app.close();
    process.exit(0);
  });
}

await app.listen({ port: config.port, host: config.host });
// Build the search index now rather than on the first search; failures are logged and retried then.
if (config.lidarr) void app.searchIndex.refresh().catch(() => undefined);
