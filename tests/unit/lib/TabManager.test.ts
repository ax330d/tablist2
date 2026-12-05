import type { Options } from '../../../src/js/lib/constants';
import { DEFAULT_OPTIONS } from '../../../src/js/lib/constants';
import { TabManager } from '../../../src/js/lib/TabManager';
// LINE_TEMPLATE is the real tab line template, so the tests fail when its class names and the code drift apart.
import { buildPage } from '../../helpers/page';
import { flushPromises } from '../../helpers/deferred';
import LINE_TEMPLATE from '../../../src/html/newtab-template.html';

jest.mock('../../../src/js/lib/logging', () => ({
  logError: jest.fn(),
  logInfo: jest.fn(),
}));

// The favicon handler needs a canvas, which jsdom does not have; these tests are about tab lines.
jest.mock('../../../src/js/lib/Favicons', () => ({
  FaviconHandler: jest.fn().mockImplementation(() => ({ faviconURL: jest.fn().mockResolvedValue('') })),
}));

const getManifest = chrome.runtime.getManifest as jest.Mock;

function manifestWithNewTab(page?: string) {
  return { manifest_version: 3, ...(page ? { chrome_url_overrides: { newtab: page } } : {}) };
}

function makeTab(id: number, url: string): chrome.tabs.Tab {
  return { id, index: id, url, title: `Tab ${id}`, active: false, groupId: -1 } as chrome.tabs.Tab;
}

function makeManager(options: Partial<Options>): TabManager {
  return new TabManager(document.createElement('div'), { ...DEFAULT_OPTIONS, ...options });
}

beforeEach(() => {
  document.body.innerHTML = LINE_TEMPLATE;
  getManifest.mockReset();
});

describe('TabManager hides its own new tab page (hide_tablist)', () => {
  it('takes the page URL from the manifest, whatever name the build gave the page', async () => {
    getManifest.mockReturnValue(manifestWithNewTab('newtab.3333cccc.html'));
    const manager = makeManager({ hide_tablist: true });

    const own = await manager.createTabLine(makeTab(1, chrome.runtime.getURL('newtab.3333cccc.html')));
    const other = await manager.createTabLine(makeTab(2, chrome.runtime.getURL('newtab.html')));

    expect(own?.classList.contains('hidden')).toBe(true);
    expect(other?.classList.contains('hidden')).toBe(false);
  });

  it('hides the browser new tab page chrome://newtab/ and keeps other pages', async () => {
    getManifest.mockReturnValue(manifestWithNewTab('newtab.html'));
    const manager = makeManager({ hide_tablist: true });

    const browserNewTab = await manager.createTabLine(makeTab(1, 'chrome://newtab/'));
    const web = await manager.createTabLine(makeTab(2, 'https://example.com/'));
    const noUrl = await manager.createTabLine({ ...makeTab(3, ''), url: undefined });

    expect(browserNewTab?.classList.contains('hidden')).toBe(true);
    expect(web?.classList.contains('hidden')).toBe(false);
    expect(noUrl?.classList.contains('hidden')).toBe(false);
  });

  it('does not hide its own page when hide_tablist is off', async () => {
    getManifest.mockReturnValue(manifestWithNewTab('newtab.html'));
    const manager = makeManager({ hide_tablist: false });

    const own = await manager.createTabLine(makeTab(1, chrome.runtime.getURL('newtab.html')));

    expect(own?.classList.contains('hidden')).toBe(false);
  });

  it('has no own page URL when the manifest has no new tab override', async () => {
    getManifest.mockReturnValue(manifestWithNewTab());
    const manager = makeManager({ hide_tablist: true });

    const line = await manager.createTabLine(makeTab(1, chrome.runtime.getURL('newtab.html')));

    expect(line?.classList.contains('hidden')).toBe(false);
  });

  it('reads the manifest once, when the manager is created, not once per tab', async () => {
    getManifest.mockReturnValue(manifestWithNewTab('newtab.html'));
    const manager = makeManager({ hide_tablist: true });
    expect(getManifest).toHaveBeenCalledTimes(1);

    for (let id = 1; id <= 20; id++) await manager.createTabLine(makeTab(id, `https://example.com/${id}`));

    expect(getManifest).toHaveBeenCalledTimes(1);
  });
});

describe('TabManager.resetActiveTabId (N1)', () => {
  const NEW_TAB = 'chrome://newtab/';

  async function setup(tabs: Array<Partial<chrome.tabs.Tab> & { id: number }>) {
    getManifest.mockReturnValue(manifestWithNewTab());
    const page = buildPage({ tabs });
    await page.tabManager.renderTabs(await chrome.tabs.query({ currentWindow: true }), page.groupManager);
    return page;
  }

  it('moves to the newest remaining tab when the most recent one is closed', async () => {
    const page = await setup([
      { id: 1, lastAccessed: 100 },
      { id: 2, lastAccessed: 300 },
      { id: 3, lastAccessed: 200 },
    ]);
    expect(page.tabManager.recentActiveTabId).toBe(2);

    page.fake.vanish(2);
    page.tabManager.resetActiveTabId(2);
    await flushPromises();

    expect(page.tabManager.recentActiveTabId).toBe(3);
  });

  it("skips the extension's own page, and leaves the id alone when another tab is closed", async () => {
    const page = await setup([
      { id: 1, lastAccessed: 100 },
      { id: 2, lastAccessed: 300 },
      { id: 3, lastAccessed: 400, url: NEW_TAB },
    ]);
    page.tabManager.resetActiveTabId(1);
    await flushPromises();
    expect(page.tabManager.recentActiveTabId).toBe(2);

    page.fake.vanish(2);
    page.tabManager.resetActiveTabId(2);
    await flushPromises();
    expect(page.tabManager.recentActiveTabId).toBe(1);
  });

  it('ends at 0 when no other tab is left', async () => {
    const page = await setup([{ id: 1, lastAccessed: 100 }]);
    page.fake.vanish(1);
    page.tabManager.resetActiveTabId(1);
    await flushPromises();
    expect(page.tabManager.recentActiveTabId).toBe(0);
  });
});
