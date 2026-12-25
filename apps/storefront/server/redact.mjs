// The storefront server's copy of `redactStatusLinks` (@tably/domain `privacy.ts`; plain JS, as this file runs without a
// build). `test/redact.test.ts` keeps the two equal.
const TOKEN_IN_TEXT = /(?<=\/)[A-Za-z0-9_-]{43}(?=$|[/?#\s"'`)<>,;])/g;

/** @param {string} text */
export const redactStatusLinks = (text) => text.replace(TOKEN_IN_TEXT, '[redacted]');
