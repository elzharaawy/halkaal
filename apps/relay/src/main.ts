import { existsSync } from 'node:fs';
import { loadRelayConfig } from './config';
import { buildRelay } from './server';

for (const file of ['.env', '../../.env']) {
  if (existsSync(file)) {
    process.loadEnvFile(file);
    break;
  }
}

const config = loadRelayConfig();
const { app } = await buildRelay(config);

const shutdown = async () => {
  await app.close();
  process.exit(0);
};
process.on('SIGINT', () => void shutdown());
process.on('SIGTERM', () => void shutdown());

try {
  await app.listen({ host: config.RELAY_HOST, port: config.RELAY_PORT });
  app.log.info(`Relay serving http://localhost:${config.RELAY_PORT}/terminal/ and /kds/`);
} catch (err) {
  app.log.error(err);
  process.exit(1);
}
