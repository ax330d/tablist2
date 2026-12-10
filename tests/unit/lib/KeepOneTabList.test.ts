/**
 * "Keep one TabList" revalidates each candidate when it is about to close it (M4 release review, finding 2; the
 * disabled-setting case is finding 3): the render's snapshot may be old by then. Each case renders from a stale
 * snapshot, as the page does when something happens between its query and the cleanup.
 */
import { buildPage, renderList } from '../../helpers/page';
import { deferred, flushPromises } from '../../helpers/deferred';
import { logError } from '../../../src/js/lib/logging';

jest.mock('../../../src/js/lib/logging', () => jest.requireActual('../../helpers/loggingMock').loggingMock());
jest.mock('../../../src/js/lib/Favicons', () => jest.requireActual('../../helpers/faviconsMock').faviconsMock());

const NEWTAB = 'chrome://newtab/';
const OPTIONS_PAGE = 'chrome-extension://abc/options.html';

afterEach(() => jest.clearAllMocks());

/** Three new tab pages (1 and 2 inactive, 3 the last) and an ordinary page; the snapshot is taken before `change`. */
async function renderFromStaleSnapshot(
  change: (page: ReturnType<typeof buildPage>) => void,
  hold?: ReturnType<typeof deferred<void>>,
) {
  const page = buildPage({
    options: { keep_one_tablist: true },
    tabs: [
      { id: 1, index: 0, url: NEWTAB },
      { id: 2, index: 1, url: NEWTAB },
      { id: 3, index: 2, url: NEWTAB },
      { id: 4, index: 3, url: 'https://example.com/' },
    ],
  });
  const snapshot = await chrome.tabs.query({ currentWindow: true });
  change(page);
  if (hold) {
    const real = (page.fake.tabs.get as jest.Mock).getMockImplementation()!;
    (page.fake.tabs.get as jest.Mock).mockImplementation(async (...args: unknown[]) => {
      await hold.promise;
      return real(...args);
    });
  }
  await renderList(page, snapshot);
  await flushPromises();
  return page;
}
const closed = (page: ReturnType<typeof buildPage>) =>
  (page.fake.tabs.remove as jest.Mock).mock.calls.map((c) => c[0] as number);

describe('keep one TabList revalidates at removal time', () => {
  it('closes the extra inactive new tab pages and keeps the last', async () => {
    expect(closed(await renderFromStaleSnapshot(() => undefined))).toEqual([1, 2]);
  });

  it('leaves a candidate that has navigated away since the snapshot', async () => {
    const page = await renderFromStaleSnapshot((p) => {
      p.fake.state.tabs.get(1)!.url = OPTIONS_PAGE;
    });
    expect(closed(page)).toEqual([2]);
  });

  it('leaves a candidate that is navigating away (pending address)', async () => {
    const page = await renderFromStaleSnapshot((p) => {
      p.fake.state.tabs.get(1)!.pendingUrl = OPTIONS_PAGE;
    });
    expect(closed(page)).toEqual([2]);
  });

  it('leaves a candidate that became the active tab', async () => {
    const page = await renderFromStaleSnapshot((p) => {
      p.fake.state.tabs.get(2)!.active = true;
    });
    expect(closed(page)).toEqual([1]);
  });

  it('leaves a candidate that moved to another window', async () => {
    const page = await renderFromStaleSnapshot((p) => {
      p.fake.state.tabs.get(1)!.windowId = 9;
    });
    expect(closed(page)).toEqual([2]);
  });

  it('leaves a candidate and the kept tab that both moved to another window (re-check N3)', async () => {
    const page = await renderFromStaleSnapshot((p) => {
      p.fake.state.tabs.get(1)!.windowId = 9;
      p.fake.state.tabs.get(3)!.windowId = 9;
    });
    expect(closed(page)).toEqual([]);
  });

  it('closes nothing when the tab to keep has navigated away', async () => {
    const page = await renderFromStaleSnapshot((p) => {
      p.fake.state.tabs.get(3)!.url = OPTIONS_PAGE;
    });
    expect(closed(page)).toEqual([]);
  });

  it('closes nothing when the setting is turned off while the tabs are being read again (finding 3)', async () => {
    const hold = deferred<void>();
    const page = await renderFromStaleSnapshot(() => undefined, hold);
    expect(closed(page)).toEqual([]);
    page.options.keep_one_tablist = false;
    hold.resolve();
    await flushPromises();
    expect(closed(page)).toEqual([]);
  });

  it('leaves a candidate that cannot be read, and logs it', async () => {
    const boom = new Error('boom');
    const page = await renderFromStaleSnapshot((p) => {
      const get = p.fake.tabs.get as jest.Mock;
      const real = get.getMockImplementation()!;
      get.mockImplementation(async (id: number) => {
        if (id === 1) throw boom;
        return real(id);
      });
    });
    expect(closed(page)).toEqual([2]);
    expect(logError).toHaveBeenCalledWith('KeepOneTabList', expect.stringContaining('Tab 1'), boom);
  });
});
