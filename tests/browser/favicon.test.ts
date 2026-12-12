/**
 * The icon a row shows after a site changes its favicon (M5 Performance step 3, P9; found by the step 1 re-check): the row
 * must show the new icon, keep it after later updates that do not change the icon, follow further changes, and show the
 * icon of another site after a navigation. Read from the decoded pixels of the row's image, not from attributes.
 * The sites are pages of a server on 127.0.0.1 inside this process (faviconServer.ts); the browser may reach that one
 * port and nothing else (`onlyLoopbackPort`), so no request leaves the machine. `file:` pages cannot serve this: TabList
 * asks the endpoint differently for them (src/js/lib/Favicons.ts).
 */
import type { Page } from 'puppeteer';
import { type FaviconServer, iconColor, startFaviconServer } from './helpers/faviconServer';
import { opaque, rowIconPixels } from './helpers/icons';
import { type Session, startSession } from './helpers/session';
import { rowSelector } from './helpers/tabs';
import { waitForElement, waitForValue, waitUntil } from './helpers/wait';

let server: FaviconServer;
let s: Session;
beforeAll(async () => {
  server = await startFaviconServer();
  s = await startSession(undefined, { onlyLoopbackPort: Number(new URL(server.origin).port) });
});
afterAll(async () => {
  await s?.close();
  await server?.close();
});
beforeEach(() => s.reset());

/** Sites to open; each of them changes its icon in turn. */
const SITES = 3;
/**
 * One more site, whose title changes after the others. Chrome sends the events of its tabs in the order the changes
 * were made, so when the canary's row shows its title, the title updates before it have been handled.
 */
const CANARY_SITE = SITES;

/** Opens one background tab per site and the canary, and waits until each has loaded with the icon Chrome reports. The canary's id is last. */
async function openSites(): Promise<number[]> {
  const urls = Array.from({ length: SITES + 1 }, (_, n) => server.pageUrl(n));
  const ids = await s.run(
    async (urls) =>
      Promise.all(urls.map(async (url) => (await chrome.tabs.create({ url, active: false })).id as number)),
    urls,
  );
  await waitUntil(
    s.driver,
    async (ids) => {
      const tabs = await Promise.all(ids.map((id) => chrome.tabs.get(id)));
      return tabs.every((t) => t.status === 'complete' && t.favIconUrl);
    },
    ids,
  );
  return ids;
}

/** The browser's page for a site of the server (the test drives it like a user's site would change itself). */
async function sitePage(n: number): Promise<Page> {
  const url = server.pageUrl(n);
  await waitUntil(s.driver, async (url) => (await chrome.tabs.query({ url })).length > 0, url);
  const found = (await s.browser.pages()).filter((p) => p.url() === url);
  if (found.length !== 1) throw new Error(`${found.length} pages show ${url}`);
  return found[0] as Page;
}

/** The site's page points its `<link rel=icon>` to icon version `version`, as a site that changes its favicon does. */
async function changeIcon(n: number, version: number): Promise<void> {
  const page = await sitePage(n);
  await page.evaluate(
    (href) => {
      (document.querySelector('link[rel~=icon]') as HTMLLinkElement).href = href;
    },
    server.iconPath(n, version),
  );
}

/** Waits until row `ids[i]` shows icon version `versions[i]` of site `sites[i]`; on timeout the error lists both. */
async function expectIcons(page: Page, ids: number[], sites: number[], versions: number[]): Promise<void> {
  await waitForValue(
    () => rowIconPixels(page, ids),
    ids.map((_, i) => opaque(iconColor(sites[i] as number, versions[i] as number))),
  );
}

test('a changed icon shows, stays after a title change, follows later changes, and a navigation shows the other site', async () => {
  const opened = await openSites();
  const ids = opened.slice(0, SITES);
  const canary = opened[CANARY_SITE] as number;
  const sites = ids.map((_, n) => n);
  const { page } = await s.openPage();
  for (const id of opened) await waitForElement(page, rowSelector(id));
  await expectIcons(page, ids, sites, [0, 0, 0]);

  for (const n of sites) await changeIcon(n, 1);
  await expectIcons(page, ids, sites, [1, 1, 1]);

  // An update that does not change the icon must not bring back the old one (the bug: it did, in 2.0.3), and must not
  // assign the image again: not even to the address it already has, which changes neither the attribute nor the pixels
  // (the review of 2.0.4 added such a write on a title update and the test did not notice). A MutationObserver records
  // every write of `src`, also one of the same value, from before the titles change until the canary's title shows.
  const sources = () => page.$$eval('.favicon-container-image', (images) => images.map((i) => i.getAttribute('src')));
  const before = await sources();
  // The same image elements must stay in their rows: a replacement with the same `src` is no attribute change on the
  // observed element, so the observer cannot see it (the re-check of 2.0.4 replaced the image on a title update).
  const imageOf = async (id: number) => {
    const handle = await page.evaluateHandle(
      (selector) => document.querySelector(selector)?.querySelector('.favicon-container-image') ?? null,
      rowSelector(id),
    );
    const element = handle.asElement();
    if (!element) throw new Error(`row ${id} has no icon image`);
    return element;
  };
  const images = await Promise.all(ids.map(imageOf));
  await page.evaluate(() => {
    const writes: string[] = [];
    (window as unknown as { __srcWrites: string[] }).__srcWrites = writes;
    new MutationObserver((records) => {
      for (const r of records)
        writes.push((r.target as HTMLElement).closest('.data-container')?.getAttribute('data-tab-id') ?? '?');
    }).observe(document.body, { attributes: true, attributeFilter: ['src'], subtree: true });
  });
  for (const n of sites) {
    const site = await sitePage(n);
    await site.evaluate((title) => {
      document.title = title;
    }, `renamed ${n}`);
  }
  await (
    await sitePage(CANARY_SITE)
  ).evaluate(() => {
    document.title = 'renamed canary';
  });
  await waitUntil(
    page,
    (ids, canary) =>
      ids.every(
        (id, n) =>
          document.querySelector(`${id}`)?.querySelector('.text-container-title')?.textContent === `renamed ${n}`,
      ) && document.querySelector(canary)?.querySelector('.text-container-title')?.textContent === 'renamed canary',
    ids.map(rowSelector),
    rowSelector(canary),
  );
  // Two frames after the canary: an image assignment that followed a title update would have been made by now.
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await expectIcons(page, ids, sites, [1, 1, 1]);
  expect(await sources()).toEqual(before);
  for (const [n, image] of images.entries()) {
    expect(await (await imageOf(ids[n] as number)).evaluate((now, original) => now === original, image)).toBe(true);
  }
  expect(await page.evaluate(() => (window as unknown as { __srcWrites: string[] }).__srcWrites)).toEqual([]);

  for (const version of [2, 3]) {
    for (const n of sites) await changeIcon(n, version);
    await expectIcons(page, ids, sites, [version, version, version]);
  }

  // The new site's icon is asked for twice while the page loads (no icon reported yet, then the reported one); the first
  // request may be cancelled by the second. That is the only cancelled request this test accepts.
  s.expectCancelledRequest(/\/_favicon\/\?pageUrl=http%3A%2F%2F127\.0\.0\.1%3A\d+%2Fpage%2F5&size=32$/);
  // A tab that goes to another site shows that site's icon (the page of site 5 starts with its icon version 0).
  const first = await sitePage(0);
  await first.evaluate((href) => {
    location.href = href;
  }, server.pageUrl(5));
  await expectIcons(page, ids, [5, 1, 2], [0, 3, 3]);
});
