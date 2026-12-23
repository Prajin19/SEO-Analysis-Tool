import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

/**
 * Dev server on http://localhost:5173 (the origin listed in APP_ORIGINS).
 *
 * The `/api` proxy forwards API calls to the server on port 4000, so the browser only ever
 * talks to one origin. The `seo_session` cookie is then first-party (SameSite=Lax works) and
 * there is no CORS to configure. The proxy passes the browser's Origin header through
 * unchanged, so the server's CSRF Origin check sees http://localhost:5173.
 *
 * `strictPort`: if 5173 is taken, fail instead of moving to another port, which would not be in
 * APP_ORIGINS and would make every state-changing request fail the CSRF check.
 */
export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    strictPort: true,
    proxy: {
      '/api': { target: 'http://localhost:4000' },
    },
  },
  test: {
    environment: 'jsdom',
    // Same origin as the dev server, so requests in tests look like the real ones.
    environmentOptions: { jsdom: { url: 'http://localhost:5173/' } },
    include: ['test/**/*.test.{ts,tsx}'],
    setupFiles: ['./test/setup.ts'],
    // Whole-app tests (render, type, navigate) can exceed the 5 s default under load.
    testTimeout: 20_000,
  },
});
