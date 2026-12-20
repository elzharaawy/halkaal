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
const { app, consoleServer } = await buildRelay(config);

const shutdown = async () => {
  await app.close();
  process.exit(0);
};
process.on('SIGINT', () => void shutdown());
process.on('SIGTERM', () => void shutdown());
// The Windows service wrapper (service/TablyRelayService.cs) stops the Relay by closing its stdin: Windows has
// no SIGTERM to send to a child process, and this lets SQLite and the sync worker finish cleanly.
if (process.env.RELAY_STOP_ON_STDIN_END === '1') {
  process.stdin.on('end', () => void shutdown());
  process.stdin.resume();
}

try {
  await app.listen({ host: config.RELAY_HOST, port: config.RELAY_PORT });
  if (consoleServer) {
    // HTTPS on the LAN; the venue PC also reaches its console over plain HTTP on loopback only.
    await new Promise<void>((resolve, reject) => {
      consoleServer.once('error', reject);
      consoleServer.listen(config.RELAY_CONSOLE_PORT, '127.0.0.1', resolve);
    });
    app.log.info(
      `Relay serving https on port ${config.RELAY_PORT} (tablets) and http://127.0.0.1:${config.RELAY_CONSOLE_PORT}/console/ (this PC)`,
    );
  } else {
    app.log.info(
      `Relay serving http://localhost:${config.RELAY_PORT}/terminal/ and /kds/ (plain HTTP: development only)`,
    );
  }
} catch (err) {
  app.log.error(err);
  process.exit(1);
}
