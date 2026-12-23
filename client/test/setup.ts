import '@testing-library/jest-dom/vitest';
import { cleanup, configure } from '@testing-library/react';
import { afterAll, afterEach, beforeAll } from 'vitest';
import { setUnauthorizedHandler } from '../src/api/client';
import { server } from './msw';

// jsdom has no ResizeObserver, which Recharts' ResponsiveContainer needs. A no-op stub is
// enough: tests check the chart's accessible summary and data table, not pixels.
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
};

// findBy… / waitFor wait up to 10 s (default 1 s). jsdom is slow when the machine is busy, e.g.
// during the full monorepo test run: typing with user-event, and the first render of a Recharts
// chart in a file (~1.4 s idle, measured 3–4× slower under load). Passing tests don't wait
// longer; this only decides how long a broken test takes to fail. Keep it below testTimeout.
configure({ asyncUtilTimeout: 10_000 });

// Mock Service Worker intercepts fetch at the network layer, so the real API client runs.
// An unmatched request fails the test: no test can reach a real server by accident.
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => {
  cleanup();
  server.resetHandlers();
  setUnauthorizedHandler(null);
});
afterAll(() => server.close());
