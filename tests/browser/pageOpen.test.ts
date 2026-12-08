/**
 * The page opens: the list matches the window, favicons come from the extension's own `_favicon` endpoint and load, and
 * `chrome_url_overrides` really serves newtab.html. That nothing is logged as an error and nothing remote is requested
 * is checked after every browser test (helpers/afterEachTest.ts), here as everywhere.
 */
import { CHROME_MAJOR, type Session, startSession } from './helpers/session';
import { seedGroup, seedTabs } from './helpers/seed';
import { driverWindow, rowIds, windowTabIds } from './helpers/tabs';
import { waitUntil, waitForElement } from './helpers/wait';

let s: Session;
beforeAll(async () => {
  s = await startSession();
});
afterAll(async () => {
  await s?.close();
});
beforeEach(() => s.reset());

test('runs on the Chrome that was asked for', async () => {
  // `Chrome/132.0.6834.159` etc.: the 132 run (npm run test:browser:132) must really be on 132.
  const version = await s.browser.version();
  if (CHROME_MAJOR !== undefined) expect(version).toContain(`/${CHROME_MAJOR}.`);
  expect(version).toMatch(/Chrome\/\d+\./);
});

test("the list is the tabs and groups of the window, with the extension's own favicons loaded", async () => {
  const ids = await seedTabs(s, ['Alpha', 'Beta', 'Gamma', 'Delta']);
  const groupId = await seedGroup(s, [ids[1]!, ids[2]!], 'Pair', 'green');
  const { page } = await s.openPage();
  const windowId = await driverWindow(s);
  await waitUntil(
    page,
    (n) => document.querySelectorAll('.data-container').length === n,
    (await windowTabIds(s, windowId)).length,
  );

  expect((await rowIds(page)).sort()).toEqual((await windowTabIds(s, windowId)).sort());
  const titles = await page.$$eval('.text-container-title', (e) => e.map((t) => t.textContent));
  expect(titles).toEqual(expect.arrayContaining(['Alpha', 'Beta', 'Gamma', 'Delta']));

  // The group: one header with its name, holding exactly the two tabs in order.
  const group = await page.$eval(`[data-group-id="${groupId}"]`, (g) => ({
    title: g.querySelector('.tab-group-header-title')?.textContent,
    tabs: [...g.querySelectorAll('.data-container')].map((r) => Number((r as HTMLElement).dataset['tabId'])),
  }));
  expect(group).toEqual({ title: 'Pair', tabs: [ids[1], ids[2]] });

  // Favicons: every line shows a decoded image. The seeded `file:` tabs must show the extension's `_favicon` URL (the
  // `favicon` permission, Favicons.faviconURL), not the fallback icon the page shows when it fails to build one.
  const favicons = await page.$$eval('.favicon-container-image', (imgs) =>
    imgs.map((i) => {
      const img = i as HTMLImageElement;
      return {
        tabId: Number(img.closest<HTMLElement>('[data-tab-id]')?.dataset['tabId']),
        src: img.src,
        decoded: img.complete && img.naturalWidth > 0,
      };
    }),
  );
  expect(favicons.filter((f) => !f.decoded)).toEqual([]);
  const own = `chrome-extension://${s.extensionId}/_favicon/?pageUrl=file`;
  for (const id of ids) {
    expect({ id, src: favicons.find((f) => f.tabId === id)?.src.slice(0, own.length) }).toEqual({ id, src: own });
  }
});

test('chrome_url_overrides serves newtab.html for a new tab', async () => {
  await s.run(async () => {
    await chrome.tabs.create({});
  });
  // Chrome keeps reporting chrome://newtab/ as the URL of an overridden new tab page, so the proof is the content.
  // https://developer.chrome.com/docs/extensions/develop/ui/override-chrome-pages
  const target = await s.browser.waitForTarget((t) => t.type() === 'page' && t.url() === 'chrome://newtab/');
  const page = await target.asPage();
  await waitForElement(page, '#tabs-container .data-container');
  expect(await page.evaluate(() => location.href)).toBe(s.extensionUrl('newtab.html'));
});

// B1 (fixed in M4): Favicons.faviconURL used to put `https://` in front of any URL without `//`, so a `data:` or
// `about:blank` tab made `new URL` throw and TabList logged an error (the fallback icon was shown all the time).
test('a data: tab and an about:blank tab cause no console error and show the fallback icon', async () => {
  const created = (await s.run(async () => [
    (await chrome.tabs.create({ url: 'data:text/html,<title>D</title>', active: false })).id,
    (await chrome.tabs.create({ url: 'about:blank', active: false })).id,
  ])) as number[];
  const { page, log } = await s.openPage();
  await waitUntil(page, (ids) => ids.every((id) => !!document.querySelector(`[data-tab-id="${id}"]`)), created);
  // The fallback icon is the bundled picture, inlined as a `data:` URL, not an address of the `_favicon` endpoint.
  const sources = await page.$$eval(
    '.data-container',
    (rows, ids) =>
      rows
        .filter((row) => ids.includes(Number((row as HTMLElement).dataset['tabId'])))
        .map((row) => row.querySelector('.favicon-container-image')?.getAttribute('src')?.slice(0, 15)),
    created,
  );
  expect(sources).toEqual(['data:image/png;', 'data:image/png;']);
  expect(log.consoleErrors).toEqual([]);
});
