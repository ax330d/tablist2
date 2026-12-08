/**
 * `seedTabs` itself: it returns when Chrome has finished loading a tab whose load was still running when the helper
 * first looked, and it fails at once, naming the tab, when Chrome no longer knows a tab. The first case is the one that
 * hung (a `Runtime.callFunctionOn timed out` after Puppeteer's 20 s protocol timeout) when the helper waited inside the
 * driver page for `tabs.onUpdated`: a listener registered after a file navigation has committed may never get the final
 * update. Does not test any TabList page.
 */
import { once } from 'node:events';
import { writeFile } from 'node:fs/promises';
import { createServer, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { seedTabs } from './helpers/seed';
import { type Session, startSession } from './helpers/session';
import { waitUntil } from './helpers/wait';

let s: Session;
beforeAll(async () => {
  s = await startSession();
});
afterAll(async () => {
  await s?.close();
});
beforeEach(() => s.reset());

/** The title of the page the first test holds in `loading`. */
const HELD_TITLE = 'Held';

/**
 * A loopback HTTP server (127.0.0.1, an ephemeral port: nothing leaves the machine) whose one image request is
 * answered only when the test says so. A page that embeds the image stays in `status: 'loading'` until then.
 * https://nodejs.org/api/http.html#httpcreateserveroptions-requestlistener
 */
async function heldImageServer(): Promise<{
  server: Server;
  imageUrl: string;
  /** Resolves with the response of the first request for the image. */
  requested: Promise<ServerResponse>;
}> {
  const server = createServer();
  const requested = once(server, 'request').then(([, response]) => response as ServerResponse);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;
  return { server, imageUrl: `http://127.0.0.1:${port}/held.gif`, requested };
}

/**
 * Makes the driver page behave as Chrome does when it is busy, which the helper must survive. `create` returns only
 * once the new tab has committed its page and is still loading, so a listener registered after `create` is late, and
 * it opens `url` instead of the URL it is given. The first `tabs.get` that sees `loading` sets `window.sawLoading`.
 * `restore` puts the real functions back (the driver page lives as long as the session).
 */
async function slowCreate(url: string, title: string): Promise<{ restore(): Promise<void> }> {
  await s.driver.evaluate(
    (url, title) => {
      const w = window as unknown as { realTabs: Pick<typeof chrome.tabs, 'create' | 'get'>; sawLoading: boolean };
      const create = chrome.tabs.create.bind(chrome.tabs);
      const get = chrome.tabs.get.bind(chrome.tabs);
      w.realTabs = { create, get };
      w.sawLoading = false;
      Object.assign(chrome.tabs, {
        create: async (options: chrome.tabs.CreateProperties) => {
          const tab = await create({ ...options, url });
          // Not a wait for a page event: asks Chrome for the tab until it reports the page of the held URL as loading.
          for (;;) {
            const t = await get(tab.id as number);
            if (t.title === title && t.status === 'loading') return tab;
          }
        },
        get: async (id: number) => {
          const t = await get(id);
          if (t.status === 'loading') w.sawLoading = true;
          return t;
        },
      });
    },
    url,
    title,
  );
  return {
    restore: () =>
      s.driver.evaluate(() => {
        const w = window as unknown as { realTabs: Pick<typeof chrome.tabs, 'create' | 'get'> };
        Object.assign(chrome.tabs, w.realTabs);
      }),
  };
}

test('seedTabs returns when a tab that was still loading at its first look completes', async () => {
  const { server, imageUrl, requested } = await heldImageServer();
  const file = join(s.fixtureDir, `${HELD_TITLE}.html`);
  await writeFile(file, `<!doctype html><meta charset="utf-8"><title>${HELD_TITLE}</title><img src="${imageUrl}">`);
  const slow = await slowCreate(pathToFileURL(file).href, HELD_TITLE);
  try {
    const seeded = seedTabs(s, ['Unused']).then(
      (ids) => ({ ids }),
      (error: unknown) => ({ error: String(error) }),
    );
    // The page is loading, the helper has read that, and only now may the page finish.
    const response = await requested;
    await waitUntil(s.driver, () => (window as unknown as { sawLoading?: boolean }).sawLoading === true);
    response.writeHead(204).end();
    // Chrome itself says the tab is complete, so a helper that still waits is the one at fault.
    await waitUntil(
      s.driver,
      async (title: string) => (await chrome.tabs.query({ title }))[0]?.status === 'complete',
      HELD_TITLE,
    );
    expect(await seeded).toEqual({ ids: [expect.any(Number)] });
  } finally {
    await slow.restore();
    server.closeAllConnections();
    server.close();
  }
});

test('seedTabs fails at once, naming the tab, when Chrome no longer knows it', async () => {
  // A real lookup failure: the tab is closed right after it was created.
  // https://developer.chrome.com/docs/extensions/reference/api/tabs#method-remove
  await s.driver.evaluate(() => {
    const w = window as unknown as { realTabs: Pick<typeof chrome.tabs, 'create'> };
    const create = chrome.tabs.create.bind(chrome.tabs);
    w.realTabs = { create };
    Object.assign(chrome.tabs, {
      create: async (options: chrome.tabs.CreateProperties) => {
        const tab = await create(options);
        await chrome.tabs.remove(tab.id as number);
        return tab;
      },
    });
  });
  const started = Date.now();
  try {
    await expect(seedTabs(s, ['Gone'])).rejects.toThrow(/seedTabs: tabs\.get\((\d+)\): .*No tab with id: \1/);
    // The wait for a tab that never completes lasts 30 s; a lookup that failed must not be retried that long.
    expect(Date.now() - started).toBeLessThan(10_000);
  } finally {
    await s.driver.evaluate(() => {
      const w = window as unknown as { realTabs: Pick<typeof chrome.tabs, 'create'> };
      Object.assign(chrome.tabs, w.realTabs);
    });
  }
});
