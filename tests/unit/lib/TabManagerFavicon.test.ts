/**
 * The icon a tab line shows (M5 Performance step 3, P9): the line's `src` is a pure function of the tab's address and
 * its reported icon, so it is assigned once per icon or site change and never goes back to an older image. The favicon
 * handler is replaced by a fake that builds an address of the same shape as the real one (`Favicons.test.ts` covers the
 * real one); the canvas it needs does not exist in jsdom.
 */
import { DEFAULT_OPTIONS, type Options } from '../../../src/js/lib/constants';
import { TabManager } from '../../../src/js/lib/TabManager';
import { buildPage, renderList } from '../../helpers/page';
import { deferred, flushPromises, type Deferred } from '../../helpers/deferred';
import LINE_TEMPLATE from '../../../src/html/newtab-template.html';

jest.mock('../../../src/js/lib/logging', () => ({ logError: jest.fn(), logInfo: jest.fn() }));

const mockAnalyze = jest.fn();
jest.mock('../../../src/js/lib/Favicons', () => ({
  FaviconHandler: jest.fn().mockImplementation(() => ({
    faviconURL: jest.fn(async (url: string, icon?: string) => `ext://f/?p=${url}${icon ? `&t=${icon}` : ''}`),
    analyzeColor: (url: string) => mockAnalyze(url),
  })),
}));

function makeTab(id: number, url: string, favIconUrl: string, extra: Partial<chrome.tabs.Tab> = {}): chrome.tabs.Tab {
  return {
    id,
    index: id,
    url,
    title: `Tab ${id}`,
    active: false,
    groupId: -1,
    favIconUrl,
    ...extra,
  } as chrome.tabs.Tab;
}

/** A line for `tab` whose image `src` assignments are recorded after the line is built. */
async function lineWithLog(tab: chrome.tabs.Tab, options: Partial<Options> = {}) {
  document.body.innerHTML = LINE_TEMPLATE;
  const manager = new TabManager(document.createElement('div'), { ...DEFAULT_OPTIONS, ...options }, jest.fn());
  const line = (await manager.createTabLine(tab))!;
  const img = line.querySelector<HTMLImageElement>('.favicon-container-image')!;
  const setter = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, 'src')!.set!;
  const assigned: string[] = [];
  Object.defineProperty(img, 'src', {
    get: () => img.getAttribute('src') ?? '',
    set: (value: string) => {
      assigned.push(value);
      setter.call(img, value);
    },
  });
  return { manager, line, img, assigned };
}

beforeEach(() => {
  mockAnalyze.mockReset();
  mockAnalyze.mockResolvedValue({ white: false, black: false });
});

describe('the icon of a line after the tab reports a new icon', () => {
  const page = 'https://a.test/';

  it('is assigned once, and stays after an update that is only a new title (P9)', async () => {
    const { manager, line, img, assigned } = await lineWithLog(makeTab(1, page, 'a1.png'));
    const next = makeTab(1, page, 'a2.png');
    await manager.updateTabContent(line, next, { favIconUrl: 'a2.png' });
    expect(assigned).toEqual([`ext://f/?p=${page}&t=a2.png`]);
    await manager.updateTabContent(line, { ...next, title: 'new title' }, { title: 'new title' });
    expect(assigned).toHaveLength(1);
    expect(img.getAttribute('src')).toBe(`ext://f/?p=${page}&t=a2.png`);
  });

  it('follows a second and a third change, one assignment each', async () => {
    const { manager, line, assigned } = await lineWithLog(makeTab(1, page, 'a1.png'));
    for (const icon of ['a2.png', 'a3.png', 'a4.png']) {
      await manager.updateTabContent(line, makeTab(1, page, icon), { favIconUrl: icon });
      await manager.updateTabContent(line, makeTab(1, page, icon), { title: 'x' });
    }
    expect(assigned).toEqual(['a2.png', 'a3.png', 'a4.png'].map((icon) => `ext://f/?p=${page}&t=${icon}`));
  });

  it.each<[string, Partial<chrome.tabs.Tab>, chrome.tabs.OnUpdatedInfo]>([
    ['title', { title: 'other' }, { title: 'other' }],
    ['status', { status: 'complete' }, { status: 'complete' }],
    ['pinned', { pinned: true }, { pinned: true }],
    ['muted', { mutedInfo: { muted: true } }, { mutedInfo: { muted: true } }],
    ['audible', { audible: true }, { audible: true }],
    ['discarded', { discarded: true }, { discarded: true }],
    ['last accessed', { lastAccessed: 1_700_000_000_000 }, {}],
  ])('is not assigned again when only %s changes', async (_name, change, info) => {
    const tab = makeTab(1, page, 'a1.png');
    const { manager, line, assigned } = await lineWithLog(tab);
    await manager.updateTabContent(line, { ...tab, ...change }, info);
    expect(assigned).toEqual([]);
  });

  it.each([
    ['another icon', 'b1.png'],
    ['the same icon address (a default icon of both sites)', 'a1.png'],
  ])('is the address of the other site after a navigation to it, with %s', async (_name, icon) => {
    const { manager, line, assigned } = await lineWithLog(makeTab(1, page, 'a1.png'));
    await manager.updateTabContent(line, makeTab(1, 'https://b.test/', icon), { url: 'https://b.test/' });
    expect(assigned).toEqual([`ext://f/?p=https://b.test/&t=${icon}`]);
  });

  it('is the same address when the list is rendered again, so the old icon does not come back', async () => {
    const built = buildPage({
      tabs: [{ id: 1, index: 0, url: page, title: 'Tab 1', groupId: -1, favIconUrl: 'a1.png' }],
    });
    await renderList(built);
    const line = built.container.querySelector<HTMLElement>('[data-tab-id="1"]')!;
    const updated = { ...built.fake.state.tabs.get(1)!, favIconUrl: 'a2.png' };
    await built.tabManager.updateTabContent(line, updated, { favIconUrl: 'a2.png' });
    const shown = line.querySelector('.favicon-container-image')!.getAttribute('src');
    built.fake.state.tabs.set(1, updated);
    await renderList(built);
    const again = built.container.querySelector('[data-tab-id="1"] .favicon-container-image')!;
    expect(shown).toBe(`ext://f/?p=${page}&t=a2.png`);
    expect(again.getAttribute('src')).toBe(shown);
  });

  it('is not an error when the line has left the list before the update arrives', async () => {
    const tab = makeTab(1, page, 'a1.png');
    const { manager, line } = await lineWithLog(tab);
    line.remove();
    await expect(
      manager.updateTabContent(line, makeTab(1, page, 'a2.png'), { favIconUrl: 'a2.png' }),
    ).resolves.toBeUndefined();
  });
});

describe('invert_favicons analyses the icon that is shown', () => {
  const page = 'https://a.test/';

  it('analyses the address that was assigned', async () => {
    const { manager, line } = await lineWithLog(makeTab(1, page, 'a1.png'), { invert_favicons: true });
    mockAnalyze.mockClear();
    await manager.updateTabContent(line, makeTab(1, page, 'a2.png'), { favIconUrl: 'a2.png' });
    expect(mockAnalyze.mock.calls.map(([url]) => url)).toEqual([`ext://f/?p=${page}&t=a2.png`]);
  });

  it('ignores the late answer for an older icon', async () => {
    document.documentElement.setAttribute('color-mode', 'light');
    const { manager, line, img } = await lineWithLog(makeTab(1, page, 'a1.png'), { invert_favicons: true });
    const answers = new Map<string, Deferred<{ white: boolean; black: boolean }>>();
    mockAnalyze.mockImplementation((url: string) => {
      const d = deferred<{ white: boolean; black: boolean }>();
      answers.set(url, d);
      return d.promise;
    });
    await manager.updateTabContent(line, makeTab(1, page, 'a2.png'), { favIconUrl: 'a2.png' });
    await manager.updateTabContent(line, makeTab(1, page, 'a3.png'), { favIconUrl: 'a3.png' });
    answers.get(`ext://f/?p=${page}&t=a3.png`)!.resolve({ white: false, black: false });
    await flushPromises();
    answers.get(`ext://f/?p=${page}&t=a2.png`)!.resolve({ white: true, black: false });
    await flushPromises();
    expect(img.style.filter).toBe('');
  });

  it('does not keep the inversion of the previous icon when the analysis of the new one fails', async () => {
    document.documentElement.setAttribute('color-mode', 'light');
    const { manager, line, img } = await lineWithLog(makeTab(1, page, 'a1.png'), { invert_favicons: true });
    mockAnalyze.mockResolvedValueOnce({ white: true, black: false });
    await manager.updateTabContent(line, makeTab(1, page, 'a2.png'), { favIconUrl: 'a2.png' });
    await flushPromises();
    expect(img.style.filter).toBe('invert(1)');
    const failure = deferred<{ white: boolean; black: boolean }>();
    mockAnalyze.mockReturnValueOnce(failure.promise);
    await manager.updateTabContent(line, makeTab(1, page, 'a3.png'), { favIconUrl: 'a3.png' });
    expect(img.style.filter).toBe(''); // cleared at the assignment, before the analysis answers
    failure.reject(new Error('cannot decode'));
    await flushPromises();
    expect(img.style.filter).toBe('');
    expect(img.getAttribute('src')).toBe(`ext://f/?p=${page}&t=a3.png`);
  });
});
