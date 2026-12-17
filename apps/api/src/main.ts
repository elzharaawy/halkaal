import { existsSync } from 'node:fs';
import { buildApp } from './app';
import { loadConfig } from './config';

for (const file of ['.env', '../../.env']) {
  if (existsSync(file)) {
    process.loadEnvFile(file);
    break;
  }
}

const config = loadConfig();
const { app } = await buildApp(config);

const shutdown = async (signal: string) => {
  app.log.info({ signal }, 'shutting down');
  await app.close();
  process.exit(0);
};
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));

try {
  await app.listen({ host: config.API_HOST, port: config.API_PORT });
  app.log.info(`API docs at http://localhost:${config.API_PORT}/api/v1/docs`);
} catch (err) {
  app.log.error(err);
  process.exit(1);
}
