// ESLint "flat config". Lints every TypeScript file in the monorepo.
import js from '@eslint/js';
import { defineConfig } from 'eslint/config';
import reactHooks from 'eslint-plugin-react-hooks';
import tseslint from 'typescript-eslint';

export default defineConfig(
  { ignores: ['**/node_modules/**', '**/dist/**', '**/coverage/**'] },
  js.configs.recommended,
  tseslint.configs.recommended,
  {
    files: ['**/*.{ts,tsx}'],
    rules: {
      // `_unused` arguments are allowed (common in Express handlers later).
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_' }],
      '@typescript-eslint/consistent-type-imports': 'error',
    },
  },
  {
    // SSRF rule: code that handles user-supplied URLs must not open network connections
    // itself. Every such request goes through server/src/net/safeHttp.ts, the only place
    // allowed to use undici. (Tests are excluded: their local test server needs node:http.)
    files: ['server/src/scanner/**/*.ts', 'server/scripts/**/*.ts', 'action/src/**/*.ts'],
    // Calls GitHub's own API, at the address GitHub's runner gives it.
    ignores: ['action/src/comment.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: ['undici', 'node:http', 'http', 'node:https', 'https', 'node:http2', 'http2'].map(
            (name) => ({
              name,
              message: 'Use server/src/net/safeHttp.ts for requests to user-supplied URLs.',
            }),
          ),
        },
      ],
      'no-restricted-globals': [
        'error',
        {
          name: 'fetch',
          message: 'Use server/src/net/safeHttp.ts for requests to user-supplied URLs.',
        },
      ],
    },
  },
  {
    // React: the rules of hooks (and the related checks in the plugin's recommended set).
    files: ['client/**/*.{ts,tsx}'],
    ...reactHooks.configs.flat.recommended,
  },
  {
    // API calls live in one module: client code may only reach the API through
    // client/src/api/, which applies the shared request rules (credentials, JSON, errors).
    files: ['client/src/**/*.{ts,tsx}'],
    ignores: ['client/src/api/**'],
    rules: {
      'no-restricted-globals': [
        'error',
        { name: 'fetch', message: 'Call the API through client/src/api/ instead.' },
      ],
    },
  },
);
