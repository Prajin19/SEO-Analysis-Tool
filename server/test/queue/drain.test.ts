import type { Worker } from 'bullmq';
import { describe, expect, it, vi } from 'vitest';
import { createDrainer } from '../../src/queue/drain.js';

/** A queue whose job count the test controls, and a worker that records how it was closed. */
function setup(options: { budgetMs?: number; graceMs?: number; pauseNever?: boolean } = {}) {
  const state = { jobs: 0, open: 0, mostOpen: 0 };
  const close = vi.fn(async (_force?: boolean) => void state.open--);
  const openWorker = vi.fn(() => {
    state.mostOpen = Math.max(state.mostOpen, ++state.open);
    return {
      name: 'test',
      waitUntilReady: async () => {},
      pause: () => (options.pauseNever ? new Promise(() => {}) : Promise.resolve()),
      close,
    } as unknown as Worker;
  });
  const log = vi.fn();
  const drain = createDrainer({
    queue: { getJobCounts: async () => ({ waiting: state.jobs }) },
    openWorker,
    log,
    pollMs: 5,
    ...options,
  });
  return { state, close, openWorker, log, drain };
}

describe('createDrainer', () => {
  it('opens no worker when the queue is empty', async () => {
    const { drain, openWorker } = setup();
    await drain();
    expect(openWorker).not.toHaveBeenCalled();
  });

  it('keeps the worker open until the queue is empty, then closes it gracefully', async () => {
    const { drain, state, close } = setup();
    state.jobs = 1;
    const done = drain();
    await vi.waitFor(() => expect(state.open).toBe(1));
    expect(close).not.toHaveBeenCalled();
    state.jobs = 0;
    await done;
    expect(close).toHaveBeenCalledExactlyOnceWith(false);
  });

  it('stops at its time budget and leaves the rest for the next run', async () => {
    const { drain, state, close, log } = setup({ budgetMs: 30 });
    state.jobs = 2;
    await drain();
    expect(close).toHaveBeenCalledOnce();
    expect(log).toHaveBeenCalledWith('test: 2 job(s) left for the next run');
  });

  it('cuts off a job that is still active after the grace period', async () => {
    const { drain, state, close } = setup({ budgetMs: 10, graceMs: 10, pauseNever: true });
    state.jobs = 1;
    await drain();
    expect(close).toHaveBeenCalledExactlyOnceWith(true);
  });

  it('calls during a run share one more run after it, never two workers at once', async () => {
    const { drain, state, openWorker } = setup();
    state.jobs = 1;
    const first = drain();
    const second = drain();
    const third = drain();
    expect(third).toBe(second);
    await vi.waitFor(() => expect(openWorker).toHaveBeenCalledOnce());
    state.jobs = 0;
    await first;
    state.jobs = 1; // added as the first run was closing: the second run must pick it up
    await vi.waitFor(() => expect(openWorker).toHaveBeenCalledTimes(2));
    state.jobs = 0;
    await second;
    expect(state).toMatchObject({ open: 0, mostOpen: 1 });
  });

  it('a failed run does not block the next one', async () => {
    const { drain, state, openWorker } = setup();
    state.jobs = 1;
    openWorker.mockImplementationOnce(() => {
      throw new Error('redis down');
    });
    await expect(drain()).rejects.toThrow('redis down');
    const done = drain();
    await vi.waitFor(() => expect(state.open).toBe(1));
    state.jobs = 0;
    await done;
  });
});
