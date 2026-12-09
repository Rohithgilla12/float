import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const host = vi.hoisted(() => ({ tauri: true }));
vi.mock('./updater', () => ({
  get isTauri() {
    return host.tauri;
  },
}));

import { activateDodoLicense, canActivateHere, deactivateDodoLicense, getStoredLicense } from './license';

const fetchMock = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>();

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

function html(status: number): Response {
  return new Response('<html><body>Bad gateway</body></html>', { status, headers: { 'Content-Type': 'text/html' } });
}

async function activateOnThisMac() {
  fetchMock.mockResolvedValueOnce(json(201, { id: 'lki_1' }));
  const result = await activateDodoLicense('KEY-1234-5678');
  expect(result.success).toBe(true);
  fetchMock.mockReset();
}

beforeEach(() => {
  const store = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  });
  vi.stubGlobal('fetch', fetchMock);
  vi.stubEnv('DEV', false);
  host.tauri = true;
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  fetchMock.mockReset();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('deactivateDodoLicense', () => {
  it('releases the seat on Dodo and clears the licence when Dodo confirms', async () => {
    await activateOnThisMac();
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 200 }));

    const result = await deactivateDodoLicense();

    expect(result.success).toBe(true);
    expect(getStoredLicense().isPro).toBe(false);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://live.dodopayments.com/licenses/deactivate');
    expect(JSON.parse(String(init?.body))).toEqual({ license_key: 'KEY-1234-5678', license_key_instance_id: 'lki_1' });
  });

  it('keeps the licence and says so when Dodo cannot be reached', async () => {
    await activateOnThisMac();
    fetchMock.mockRejectedValueOnce(new TypeError('Load failed'));

    const result = await deactivateDodoLicense();

    expect(result.success).toBe(false);
    expect(result.message).toMatch(/still active on this Mac/);
    expect(getStoredLicense()).toMatchObject({ isPro: true, licenseKey: 'KEY-1234-5678', instanceId: 'lki_1' });
  });

  it.each([429, 500, 503])('keeps the licence when Dodo answers %i', async status => {
    await activateOnThisMac();
    fetchMock.mockResolvedValueOnce(json(status, { message: 'oops' }));

    const result = await deactivateDodoLicense();

    expect(result.success).toBe(false);
    expect(result.message).toMatch(/still active on this Mac/);
    expect(getStoredLicense().instanceId).toBe('lki_1');
  });

  it.each([403, 404])('clears the licence when Dodo answers %i, since there is no seat left to free', async status => {
    await activateOnThisMac();
    fetchMock.mockResolvedValueOnce(json(status, { message: 'not found' }));

    const result = await deactivateDodoLicense();

    expect(result.success).toBe(true);
    expect(getStoredLicense().isPro).toBe(false);
  });

  it('clears a licence with no instance ID without calling Dodo', async () => {
    fetchMock.mockResolvedValueOnce(json(201, {}));
    await activateDodoLicense('KEY-1234-5678');
    fetchMock.mockReset();

    const result = await deactivateDodoLicense();

    expect(result.success).toBe(true);
    expect(getStoredLicense().isPro).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('activateDodoLicense', () => {
  it('stores the licence when Dodo accepts the key', async () => {
    fetchMock.mockResolvedValueOnce(json(201, { id: 'lki_9' }));

    const result = await activateDodoLicense('  KEY-9  ');

    expect(result.success).toBe(true);
    expect(getStoredLicense()).toMatchObject({ isPro: true, licenseKey: 'KEY-9', instanceId: 'lki_9', source: 'dodo_live' });
  });

  it.each([
    ['500 with a JSON message', json(500, { message: 'Internal server error' })],
    ['503 with an HTML page', html(503)],
    ['429 rate limit', json(429, { message: 'Too many requests' })],
  ])('reports an outage, not a bad key, on %s', async (_label, response) => {
    fetchMock.mockResolvedValueOnce(response);

    const result = await activateDodoLicense('KEY-1');

    expect(result.success).toBe(false);
    expect(result.message).toMatch(/not responding/);
    expect(result.message).toMatch(/not checked/);
    expect(getStoredLicense().isPro).toBe(false);
  });

  it('reports a network failure as a connection problem', async () => {
    fetchMock.mockRejectedValueOnce(new TypeError('Load failed'));

    const result = await activateDodoLicense('KEY-1');

    expect(result.success).toBe(false);
    expect(result.message).toMatch(/Could not reach Dodo Payments/);
  });

  it('gives the activation limit a way out', async () => {
    fetchMock.mockResolvedValueOnce(json(422, { message: 'limit reached' }));

    const result = await activateDodoLicense('KEY-1');

    expect(result.success).toBe(false);
    expect(result.message).toMatch(/Release it/);
    expect(result.message).toContain('github.com/Rohithgilla12/float/issues');
  });

  it('does not activate in a production build outside the desktop app', async () => {
    host.tauri = false;

    const result = await activateDodoLicense('KEY-1');

    expect(canActivateHere()).toBe(false);
    expect(result.success).toBe(false);
    expect(result.message).toBe('Activate your key in the Mac app.');
    expect(fetchMock).not.toHaveBeenCalled();
    expect(getStoredLicense().isPro).toBe(false);
  });

  it('still activates in the browser during development', async () => {
    host.tauri = false;
    vi.stubEnv('DEV', true);
    fetchMock.mockResolvedValueOnce(json(201, { id: 'lki_dev' }));

    const result = await activateDodoLicense('KEY-1');

    expect(canActivateHere()).toBe(true);
    expect(result.success).toBe(true);
  });
});
