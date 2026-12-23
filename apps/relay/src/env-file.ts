import { readFileSync } from 'node:fs';
import path from 'node:path';

export type EnvFileResult =
  { ok: true; file: string | null } | { ok: false; file: string; message: string };

/**
 * Load the Relay's settings file. An installed Relay (the Windows service, `required`) runs in its data folder and
 * must find `.env` there: setup writes `RELAY_API_URL` into it. In development `.env` or the repo's `../../.env` is
 * optional. Read first with `readFileSync`, because `process.loadEnvFile` answers ENOENT for any failure, so a file
 * the service account may not read looked missing.
 */
export function loadEnvFile(
  cwd: string,
  options: { required: boolean },
  load: (file: string) => void = (file) => process.loadEnvFile(file),
): EnvFileResult {
  const candidates = options.required ? ['.env'] : ['.env', '../../.env'];
  for (const name of candidates) {
    const file = path.resolve(cwd, name);
    try {
      readFileSync(file);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === 'ENOENT' || code === 'ENOTDIR') continue;
      return {
        ok: false,
        file,
        message:
          `Cannot read the Relay settings file ${file} (${code ?? 'error'}). The TablyRelay service account ` +
          'needs read access to it: run the Tably Relay setup again to repair it.',
      };
    }
    load(file);
    return { ok: true, file };
  }
  if (!options.required) return { ok: true, file: null };
  const file = path.resolve(cwd, '.env');
  return {
    ok: false,
    file,
    message:
      `The Relay settings file ${file} is missing. Setup writes it (with RELAY_API_URL, the Tably cloud address): ` +
      'run the Tably Relay setup again.',
  };
}
