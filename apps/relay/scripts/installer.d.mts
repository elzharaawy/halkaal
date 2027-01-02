/** Types for installer.mjs (the test builds a setup with it). */
export function findCsc(): string;
export function buildInstaller(opts: {
  release: string;
  out: string;
  node: string;
  version: string;
  apiUrl?: string;
}): { setup: string; signed: string[] };
