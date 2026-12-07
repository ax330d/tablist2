/**
 * Creates test state through the real `chrome.tabs`, `chrome.tabGroups` and `chrome.windows` APIs, called from the
 * session's driver page. Creates nothing fake and does not assert anything.
 */
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Session } from './session';

/**
 * The URL of a seeded tab: a `file:` page in the session's fixture folder, so no request leaves the browser and the
 * page has a real title. Not `data:` or `about:blank`: TabList logs an error for those (known bug B1, pageOpen.test.ts).
 * `title` is also the file name, so it must be unique and contain no `/`.
 */
export async function pageUrl(s: Session, title: string, body = ''): Promise<string> {
  const file = join(s.fixtureDir, `${encodeURIComponent(title)}.html`);
  await writeFile(file, `<!doctype html><meta charset="utf-8"><title>${title}</title>${body}`);
  return pathToFileURL(file).href;
}

/**
 * Opens one background tab per title in the window of the driver page, resolves when all have loaded.
 * https://developer.chrome.com/docs/extensions/reference/api/tabs#method-create
 */
export async function seedTabs(s: Session, titles: string[], windowId?: number): Promise<number[]> {
  const urls = await Promise.all(titles.map((t) => pageUrl(s, t)));
  return s.run(
    async (urls, windowId) => {
      const ids: number[] = [];
      for (const url of urls) {
        // Order matters (tab positions), so the creates are sequential.
        const tab = await chrome.tabs.create({ url, active: false, ...(windowId === undefined ? {} : { windowId }) });
        if (tab.id !== undefined) ids.push(tab.id);
      }
      await Promise.all(
        ids.map(
          (id) =>
            new Promise<void>((resolve) => {
              const done = (tab: chrome.tabs.Tab) => tab.status === 'complete';
              const check = async () => {
                if (done(await chrome.tabs.get(id))) {
                  chrome.tabs.onUpdated.removeListener(listener);
                  resolve();
                }
              };
              const listener = (tabId: number) => {
                if (tabId === id) void check();
              };
              chrome.tabs.onUpdated.addListener(listener);
              void check();
            }),
        ),
      );
      return ids;
    },
    urls,
    windowId,
  );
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
