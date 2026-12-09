import { afterEach, describe, expect, it, vi } from 'vitest';

const calls = vi.hoisted(() => [] as string[]);

vi.mock('@tauri-apps/plugin-updater', () => ({
  check: async () => ({
    version: '9.9.9',
    body: '',
    downloadAndInstall: async () => {
      calls.push('install');
    },
  }),
}));
vi.mock('@tauri-apps/api/app', () => ({ getVersion: async () => '1.0.0' }));
vi.mock('@tauri-apps/plugin-process', () => ({
  relaunch: async () => {
    calls.push('relaunch');
  },
}));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
  calls.length = 0;
});

describe('installing an update', () => {
  it('saves pending edits before it relaunches', async () => {
    vi.stubGlobal('window', { __TAURI_INTERNALS__: {} });
    const { checkForUpdates } = await import('./updater');
    const result = await checkForUpdates();
    if (result.kind !== 'available') throw new Error(`expected an update, got ${result.kind}`);

    await result.update.install(() => {}, async () => {
      calls.push('save');
    });

    expect(calls).toEqual(['install', 'save', 'relaunch']);
  });

  it('does not relaunch when saving fails', async () => {
    vi.stubGlobal('window', { __TAURI_INTERNALS__: {} });
    const { checkForUpdates } = await import('./updater');
    const result = await checkForUpdates();
    if (result.kind !== 'available') throw new Error(`expected an update, got ${result.kind}`);

    await expect(
      result.update.install(() => {}, async () => {
        throw new Error('disk full');
      })
    ).rejects.toThrow('disk full');

    expect(calls).toEqual(['install']);
  });
});
