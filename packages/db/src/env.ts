import { existsSync } from 'node:fs';
import path from 'node:path';

/** Load the nearest .env (this package, then the repo root) into process.env if present. */
export function loadEnv(fromDir: string = process.cwd()): void {
  for (const candidate of [path.join(fromDir, '.env'), path.join(fromDir, '../../.env')]) {
    if (existsSync(candidate)) {
      process.loadEnvFile(candidate);
      return;
    }
  }
}
