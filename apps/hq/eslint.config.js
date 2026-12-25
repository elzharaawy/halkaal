import { react } from '@tably/config/eslint';

export default [
  ...react,
  // The production server (server/*.mjs) runs on Node and logs to the console.
  {
    files: ['server/**/*.mjs'],
    languageOptions: { globals: { process: 'readonly' } },
    rules: { 'no-console': 'off' },
  },
];
