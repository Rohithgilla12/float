import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPoller } from './poller';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('createPoller', () => {
  it('runs the task on every interval while the window is visible', async () => {
    const task = vi.fn();
    const poller = createPoller({ intervalMs: 2000, visible: async () => true, task });
    poller.start();
    await vi.advanceTimersByTimeAsync(6000);
    expect(task).toHaveBeenCalledTimes(3);
  });

  it('stops asking once the window is hidden, until it is started again', async () => {
    const task = vi.fn();
    let shown = true;
    const visible = vi.fn(async () => shown);
    const poller = createPoller({ intervalMs: 2000, visible, task });
    poller.start();
    await vi.advanceTimersByTimeAsync(2000);
    shown = false;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(task).toHaveBeenCalledTimes(1);
    expect(visible).toHaveBeenCalledTimes(2);

    shown = true;
    poller.start();
    await vi.advanceTimersByTimeAsync(2000);
    expect(task).toHaveBeenCalledTimes(2);
  });

  it('keeps one timer when started twice, and none after stop', async () => {
    const task = vi.fn();
    const poller = createPoller({ intervalMs: 2000, visible: async () => true, task });
    poller.start();
    poller.start();
    await vi.advanceTimersByTimeAsync(2000);
    expect(task).toHaveBeenCalledTimes(1);
    poller.stop();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(task).toHaveBeenCalledTimes(1);
  });

  it('keeps running when it is started while an older check still says hidden', async () => {
    const task = vi.fn();
    let answer: (shown: boolean) => void = () => {};
    let shown = false;
    const visible = () => (shown ? Promise.resolve(true) : new Promise<boolean>(resolve => (answer = resolve)));
    const poller = createPoller({ intervalMs: 2000, visible, task });
    poller.start();
    await vi.advanceTimersByTimeAsync(2000);
    shown = true;
    poller.start();
    answer(false);
    await vi.advanceTimersByTimeAsync(4000);
    expect(task).toHaveBeenCalledTimes(2);
  });
});
