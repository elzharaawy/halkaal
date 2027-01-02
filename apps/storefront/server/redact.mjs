// The storefront server's copy of `redactStatusLinks` (@tably/domain `privacy.ts`; plain JS, as this file runs without a
// build). `test/redact.test.ts` keeps the two equal.
const TOKEN_IN_TEXT = /(?<=\/|%2F)[A-Za-z0-9_-]{43}(?=$|[/?#&%\s"'`)<>,;])/gi;
/** A table's code in its QR address (`/<slug>/t/<code>`, 22 characters): whoever has it can order for that table. */
const TABLE_CODE_IN_TEXT = /(?<=\/t\/|%2Ft%2F)[A-Za-z0-9_-]{22}(?![A-Za-z0-9_-])/gi;

/** @param {string} text */
export const redactStatusLinks = (text) =>
  text.replace(TOKEN_IN_TEXT, '[redacted]').replace(TABLE_CODE_IN_TEXT, '[redacted]');
