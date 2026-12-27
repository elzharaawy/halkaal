/*
 * Secrets that travel in addresses: an online order's status link (`/public/online-orders/<token>` on the API,
 * `/<slug>/orders/<token>` on the storefront) is the only key to the guest's order page, so it never reaches a log or an
 * error report (phase 7 slice 9). A token is 43 characters of base64url; ids (UUIDs, 36 characters) are left alone.
 * `apps/storefront/server/redact.mjs` repeats this for the storefront's own server (a test keeps them equal).
 */
const TOKEN_IN_TEXT = /(?<=\/|%2F)[A-Za-z0-9_-]{43}(?=$|[/?#&%\s"'`)<>,;])/gi;
/** A table's code in its QR address (`/<slug>/t/<code>`, 22 characters): whoever has it can order for that table. */
const TABLE_CODE_IN_TEXT = /(?<=\/t\/|%2Ft%2F)[A-Za-z0-9_-]{22}(?![A-Za-z0-9_-])/gi;

/** `text` with every status-link token and table code replaced by `[redacted]`. */
export const redactStatusLinks = (text: string): string =>
  text.replace(TOKEN_IN_TEXT, '[redacted]').replace(TABLE_CODE_IN_TEXT, '[redacted]');

/** An error as a log or report may show it: message and stack with status links redacted. */
export function redactError(error: unknown): unknown {
  if (!(error instanceof Error))
    return typeof error === 'string' ? redactStatusLinks(error) : error;
  const copy = new Error(redactStatusLinks(error.message));
  copy.name = error.name;
  copy.stack = error.stack ? redactStatusLinks(error.stack) : undefined;
  return copy;
}
