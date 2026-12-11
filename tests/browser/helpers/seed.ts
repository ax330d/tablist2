/**
 * Creates test state through the real `chrome.tabs`, `chrome.tabGroups` and `chrome.windows` APIs, called from the
 * session's driver page. Creates nothing fake and does not assert anything.
 */
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Session } from './session';
import { waitForValue } from './wait';

/**
 * The URL of a seeded tab: a `file:` page in the session's fixture folder, so no request leaves the browser and the
 * page has a real title.
 * `title` is also the file name, so it must be unique and contain no `/`. `head` is more markup for the page's
 * `<head>` (the benchmark puts a `data:` favicon there, which makes no request).
 */
export async function pageUrl(s: Session, title: string, head = ''): Promise<string> {
  const file = join(s.fixtureDir, `${encodeURIComponent(title)}.html`);
  await writeFile(file, `<!doctype html><meta charset="utf-8"><title>${title}</title>${head}`);
  return pathToFileURL(file).href;
}

/**
 * Opens one background tab per title in the window of the driver page, resolves when all have loaded.
 * https://developer.chrome.com/docs/extensions/reference/api/tabs#method-create
 */
export async function seedTabs(s: Session, titles: string[], windowId?: number): Promise<number[]> {
  const urls = await Promise.all(titles.map((t) => pageUrl(s, t)));
  const ids = await s.run(
    async (urls, windowId) => {
      const ids: number[] = [];
      for (const url of urls) {
        // Order matters (tab positions), so the creates are sequential.
        const tab = await chrome.tabs.create({ url, active: false, ...(windowId === undefined ? {} : { windowId }) });
        if (tab.id !== undefined) ids.push(tab.id);
      }
      return ids;
    },
    urls,
    windowId,
  );
  // Waited for from the test process, with a deadline. A wait inside the page (a `tabs.onUpdated` listener plus one
  // first `tabs.get`) hung in CI for 20 s ("Runtime.callFunctionOn timed out"; one run, two failures, this stack) and
  // was reproduced locally: when the first listener is registered after a file navigation has committed, Chrome may
  // never send the final update (tests/browser/seed.test.ts). The CI cause itself is not proven. On a timeout the
  // message shows each tab that had not loaded; a rejected `tabs.get` (the tab is gone) fails at once with its id.
  // https://developer.chrome.com/docs/extensions/reference/api/tabs#type-Tab (`status`, `discarded`, `frozen`)
  await waitForValue(
    () =>
      s.run(
        async (ids) =>
          Promise.all(
            ids.map(async (id) => {
              try {
                const t = await chrome.tabs.get(id);
                if (t.status === 'complete') return 'complete';
                return `tab ${id}: status ${t.status}, discarded ${t.discarded}, frozen ${t.frozen}, url ${t.url}, pendingUrl ${t.pendingUrl}`;
              } catch (err) {
                throw new Error(`seedTabs: tabs.get(${id}): ${String(err)}`);
              }
            }),
          ),
        ids,
      ),
    ids.map(() => 'complete'),
  );
  return ids;
}

/** A tab group colour. https://developer.chrome.com/docs/extensions/reference/api/tabGroups#type-Color */
export type GroupColor = `${chrome.tabGroups.Color}`;

/** Puts tabs in a new group. https://developer.chrome.com/docs/extensions/reference/api/tabs#method-group */
export async function seedGroup(
  s: Session,
  tabIds: number[],
  title: string,
  color: GroupColor = 'blue',
  collapsed = false,
): Promise<number> {
  return s.run(
    async (tabIds, title, color, collapsed) => {
      const groupId = await chrome.tabs.group({ tabIds: tabIds as [number, ...number[]] });
      await chrome.tabGroups.update(groupId, { title, color, collapsed });
      return groupId;
    },
    tabIds,
    title,
    color,
    collapsed,
  );
}

/** Creates a window with one tab. https://developer.chrome.com/docs/extensions/reference/api/windows#method-create */
export async function seedWindow(s: Session, title: string): Promise<{ windowId: number; tabId: number }> {
  const url = await pageUrl(s, title);
  return s.run(async (url) => {
    const w = await chrome.windows.create({ url, focused: false });
    return { windowId: w?.id as number, tabId: w?.tabs?.[0]?.id as number };
  }, url);
}
