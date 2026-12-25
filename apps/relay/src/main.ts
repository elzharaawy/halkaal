import pkg from '../package.json' with { type: 'json' };
import { loadRelayConfig } from './config';
import { loadEnvFile } from './env-file';
import { buildRelay } from './server';
import { UPDATE_EXIT_CODE } from './updates';

// Under the Windows service (its wrapper sets RELAY_UPDATE_DIR) the settings file is required; say plainly in
// relay.log what is wrong with it instead of a bare ENOENT.
const settings = loadEnvFile(process.cwd(), { required: Boolean(process.env.RELAY_UPDATE_DIR) });
if (!settings.ok) {
  console.error(`Tably Relay cannot start: ${settings.message}`);
  process.exit(1);
}

const config = loadRelayConfig();
const { app, consoleServer, updates } = await buildRelay(config);

const shutdown = async (code = 0) => {
  await app.close();
  process.exit(code);
};
// An update is installed: the service wrapper starts this Relay again, in the new version.
updates.onRestart = () => shutdown(UPDATE_EXIT_CODE);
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
  // Just updated: check this version answers over the network with its database before telling the service wrapper
  // it is good (else the wrapper restores the backup and starts the previous version).
  const healthUrl = `http://127.0.0.1:${consoleServer ? config.RELAY_CONSOLE_PORT : config.RELAY_PORT}/health`;
  const trial = await updates.confirm(async () => {
    try {
      const res = await fetch(healthUrl, { signal: AbortSignal.timeout(5_000) });
      const h = (await res.json()) as {
        service?: string;
        version?: string;
        checks?: { sqlite?: { status?: string } };
      };
      return (
        res.ok &&
        h.service === 'tably-relay' &&
        h.version === pkg.version &&
        h.checks?.sqlite?.status === 'ok'
      );
    } catch {
      return false;
    }
  });
  if (trial === 'unhealthy') process.exit(1);
} catch (err) {
  app.log.error(err);
  process.exit(1);
}
