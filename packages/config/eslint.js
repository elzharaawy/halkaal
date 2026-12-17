// Shared ESLint flat config for every Tably package.
import js from '@eslint/js';
import prettier from 'eslint-config-prettier';
import reactHooks from 'eslint-plugin-react-hooks';
import globals from 'globals';
import tseslint from 'typescript-eslint';

const ignores = {
  ignores: [
    '**/dist/**',
    '**/build/**',
    '**/.react-router/**',
    '**/coverage/**',
    '**/playwright-report/**',
    '**/test-results/**',
    '**/dev-dist/**',
  ],
};

const typescriptRules = {
  rules: {
    '@typescript-eslint/no-unused-vars': [
      'error',
      { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrorsIgnorePattern: '^_' },
    ],
    '@typescript-eslint/consistent-type-imports': ['error', { fixStyle: 'inline-type-imports' }],
    'no-console': ['warn', { allow: ['warn', 'error', 'info'] }],
    eqeqeq: ['error', 'always', { null: 'ignore' }],
  },
};

/** Base config for Node / framework-agnostic TypeScript packages. */
export const node = [
  ignores,
  js.configs.recommended,
  ...tseslint.configs.recommended,
  { languageOptions: { globals: { ...globals.node } } },
  typescriptRules,
  prettier,
];

/** Config for React packages and apps (browser globals + hooks rules). */
export const react = [
  ignores,
  js.configs.recommended,
  ...tseslint.configs.recommended,
  { languageOptions: { globals: { ...globals.browser } } },
  reactHooks.configs.flat.recommended,
  typescriptRules,
  prettier,
];

export default node;
