// ESLint "flat config". Lints every TypeScript file in the monorepo.
import js from '@eslint/js';
import { defineConfig } from 'eslint/config';
import tseslint from 'typescript-eslint';

export default defineConfig(
  { ignores: ['**/node_modules/**', '**/dist/**', '**/coverage/**'] },
  js.configs.recommended,
  tseslint.configs.recommended,
  {
    files: ['**/*.ts'],
    rules: {
      // `_unused` arguments are allowed (common in Express handlers later).
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_' }],
      '@typescript-eslint/consistent-type-imports': 'error',
    },
  },
  // From Milestone 2 on, an extra block here will forbid scanner code from importing
  // `undici`/`fetch` directly, so every user-supplied URL goes through net/safeHttp.ts.
);
