import type { Options } from '../../../src/js/lib/constants';
import { DEFAULT_OPTIONS } from '../../../src/js/lib/constants';
import { TabManager } from '../../../src/js/lib/TabManager';
// LINE_TEMPLATE is the real tab line template, so the tests fail when its class names and the code drift apart.
import { buildPage, renderList } from '../../helpers/page';
import { flushPromises } from '../../helpers/deferred';
import { logError } from '../../../src/js/lib/logging';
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
  return new TabManager(document.createElement('div'), { ...DEFAULT_OPTIONS, ...options }, jest.fn());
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
    await renderList(page);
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

describe('automatic discard of old tabs (discard_old_tabs)', () => {
  const DAY = 24 * 60 * 60 * 1000;

  async function render(options: Partial<Options>, tab: Partial<chrome.tabs.Tab>) {
    getManifest.mockReturnValue(manifestWithNewTab());
    const page = buildPage({ options, tabs: [{ ...tab, id: 1 }] });
    await renderList(page);
    await flushPromises();
    return page;
  }

  it('discards a tab not used for more than the set number of days', async () => {
    const page = await render({ discard_old_tabs: 3 }, { lastAccessed: Date.now() - 4 * DAY });
    expect(page.fake.tabs.discard).toHaveBeenCalledWith(1);
  });

  it.each([
    ['used recently', { discard_old_tabs: 3 }, { lastAccessed: Date.now() - DAY }],
    ['already discarded', { discard_old_tabs: 3 }, { lastAccessed: Date.now() - 4 * DAY, discarded: true }],
    ['setting is 0 (off)', { discard_old_tabs: 0 }, { lastAccessed: Date.now() - 400 * DAY }],
    ['no lastAccessed', { discard_old_tabs: 3 }, {}],
  ])('does not discard a tab that is %s', async (_name, options, tab) => {
    const page = await render(options, tab);
    expect(page.fake.tabs.discard).not.toHaveBeenCalled();
  });

  it('logs and still shows the line when the tab is already gone', async () => {
    getManifest.mockReturnValue(manifestWithNewTab());
    const page = buildPage({ options: { discard_old_tabs: 3 }, tabs: [{ id: 1, lastAccessed: Date.now() - 4 * DAY }] });
    const tabs = await chrome.tabs.query({ currentWindow: true });
    page.fake.vanish(1);
    await renderList(page, tabs);
    await flushPromises();
    expect(logError).toHaveBeenCalledWith('TabManager', expect.stringContaining('auto-discard'), expect.any(Error));
    expect(page.container.querySelector('[data-tab-id="1"]')).not.toBeNull();
  });
});

describe('keep_one_tablist closes the extra new tab pages of this window (finding 18: what the docs say)', () => {
  const NEWTAB = 'chrome://newtab/';

  async function render(tabs: Array<Partial<chrome.tabs.Tab> & { id: number }>, keep = true) {
    getManifest.mockReturnValue(manifestWithNewTab());
    const page = buildPage({ options: { keep_one_tablist: keep }, tabs: tabs.map((t, index) => ({ index, ...t })) });
    await renderList(page);
    await flushPromises();
    return page;
  }
  const closed = (page: Awaited<ReturnType<typeof render>>) =>
    (page.fake.tabs.remove as jest.Mock).mock.calls.map((c) => c[0]);

  it('closes all new tab pages but the last in the strip, and never an active one', async () => {
    const page = await render([
      { id: 1, url: NEWTAB },
      { id: 2, url: NEWTAB, active: true },
      { id: 3, url: NEWTAB },
      { id: 4, url: 'https://example.com/' },
    ]);
    expect(closed(page)).toEqual([1]);
  });

  it('leaves other pages alone, and does nothing when the setting is off or there is one page', async () => {
    expect(
      closed(
        await render([
          { id: 1, url: 'https://a/' },
          { id: 2, url: 'https://b/' },
        ]),
      ),
    ).toEqual([]);
    expect(
      closed(
        await render(
          [
            { id: 1, url: NEWTAB },
            { id: 2, url: NEWTAB },
          ],
          false,
        ),
      ),
    ).toEqual([]);
    expect(closed(await render([{ id: 1, url: NEWTAB }]))).toEqual([]);
  });

  it('logs with the tab id when a close fails', async () => {
    getManifest.mockReturnValue(manifestWithNewTab());
    const page = buildPage({
      options: { keep_one_tablist: true },
      tabs: [
        { id: 1, index: 0, url: NEWTAB },
        { id: 2, index: 1, url: NEWTAB },
      ],
    });
    (page.fake.tabs.remove as jest.Mock).mockRejectedValueOnce(new Error('boom'));
    await renderList(page);
    await flushPromises();
    expect(logError).toHaveBeenCalledWith('KeepOneTabList', expect.stringContaining('1'), expect.any(Error));
  });
});

/**
 * M4 release review, finding 14: the pin and mute buttons show the action, so while a tab is pinned or muted their
 * glyph, tooltip and accessible name all say "Unpin tab" / "Unmute tab", and go back when the state does.
 */
describe('pin and mute buttons name the action they do now (finding 14)', () => {
  async function lineOf(tab: Partial<chrome.tabs.Tab>) {
    getManifest.mockReturnValue(manifestWithNewTab());
    const page = buildPage({ tabs: [{ ...tab, id: 1 }] });
    await renderList(page);
    const line = page.container.querySelector<HTMLElement>('[data-tab-id="1"]')!;
    const names = () =>
      (['pin', 'mute'] as const).map((n) => {
        const b = line.querySelector<HTMLElement>(`.options-container-${n}`)!;
        return [b.textContent, b.title, b.getAttribute('aria-label')];
      });
    return { page, line, names };
  }

  it('starts as "Pin tab" and "Mute tab" for a tab that is neither', async () => {
    const { names } = await lineOf({});
    expect(names()).toEqual([
      ['keep', 'Pin tab', 'Pin tab'],
      ['music_off', 'Mute tab', 'Mute tab'],
    ]);
  });

  it('says "Unpin tab" and "Unmute tab" for a pinned, muted tab', async () => {
    const { names } = await lineOf({ pinned: true, mutedInfo: { muted: true } });
    expect(names()).toEqual([
      ['keep_off', 'Unpin tab', 'Unpin tab'],
      ['music_note', 'Unmute tab', 'Unmute tab'],
    ]);
  });

  it('follows an update in both directions', async () => {
    const { page, line, names } = await lineOf({});
    const tab = page.fake.state.tabs.get(1)!;
    await page.tabManager.updateTabContent(line, { ...tab, pinned: true, mutedInfo: { muted: true } });
    expect(names().map(([, title]) => title)).toEqual(['Unpin tab', 'Unmute tab']);
    await page.tabManager.updateTabContent(line, { ...tab, pinned: false, mutedInfo: { muted: false } });
    expect(names()).toEqual([
      ['keep', 'Pin tab', 'Pin tab'],
      ['music_off', 'Mute tab', 'Mute tab'],
    ]);
  });
});

/** The drag offers only the places on the dragged row's side of the pinned boundary, and reads that from the line. */
describe('a line says whether its tab is pinned (data-pinned)', () => {
  it.each([
    [{}, 'false'],
    [{ pinned: false }, 'false'],
    [{ pinned: true }, 'true'],
  ])('a new line for %j has data-pinned %s', async (tab, expected) => {
    getManifest.mockReturnValue(manifestWithNewTab());
    const page = buildPage({ tabs: [{ ...tab, id: 1 }] });
    await renderList(page);
    expect(page.container.querySelector<HTMLElement>('[data-tab-id="1"]')!.dataset['pinned']).toBe(expected);
  });

  it('follows a tab that is pinned and unpinned', async () => {
    getManifest.mockReturnValue(manifestWithNewTab());
    const page = buildPage({ tabs: [{ id: 1 }] });
    await renderList(page);
    const line = page.container.querySelector<HTMLElement>('[data-tab-id="1"]')!;
    const tab = page.fake.state.tabs.get(1)!;
    await page.tabManager.updateTabContent(line, { ...tab, pinned: true });
    expect(line.dataset['pinned']).toBe('true');
    await page.tabManager.updateTabContent(line, { ...tab, pinned: false });
    expect(line.dataset['pinned']).toBe('false');
  });
});
