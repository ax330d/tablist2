/**
 * Where a tab line goes, and which of two racing events wins (M3 review findings 3, 4, 5, 10 and 13): a created tab
 * is reconciled by id at the moment its line is committed, work that is still pending is dropped when its tab is
 * detached, removed or replaced, a changed group puts the line where the tab now is, removal bookkeeping happens
 * once whichever of "close finished" and `onRemoved` comes first, and the hide rule follows every URL change.
 * The strip order and window of the tabs come from the Chrome fake (tests/helpers/fakeChrome.ts); the test fires the
 * events in the order it wants.
 */
import { buildPage, renderList } from '../../helpers/page';
import { deferred, flushPromises } from '../../helpers/deferred';
import { WINDOW_ID } from '../../helpers/fakeChrome';
import * as utils from '../../../src/js/lib/utils';
import { logError } from '../../../src/js/lib/logging';

jest.mock('../../../src/js/lib/logging', () => jest.requireActual('../../helpers/loggingMock').loggingMock());
jest.mock('../../../src/js/lib/Favicons', () => jest.requireActual('../../helpers/faviconsMock').faviconsMock());

const OTHER_WINDOW = 2;

beforeEach(() => jest.useFakeTimers());
afterEach(() => {
  jest.useRealTimers();
  jest.clearAllMocks();
});

type Spec = Partial<chrome.tabs.Tab> & { id: number };
/** Tabs in strip order with real, 0-based indexes; `groups` lists the group ids that exist. */
async function setup(specs: Spec[], groups: number[] = [], options = {}) {
  const page = buildPage({ tabs: specs.map((s, index) => ({ index, ...s })), options });
  groups.forEach((id) => page.fake.addGroup({ id, title: `G${id}` }));
  const render = async () => {
    await renderList(page);
    await flushPromises();
  };
  await render();
  /** The tab ids in list order, and the group a row sits in. */
  const ids = () => [...page.container.querySelectorAll<HTMLElement>('.data-container')].map((l) => l.dataset['tabId']);
  const groupOf = (id: number) =>
    page.container.querySelector<HTMLElement>(`[data-tab-id="${id}"]`)?.closest<HTMLElement>('.tab-group-container')
      ?.dataset['groupId'] ?? null;
  const line = (id: number) => page.container.querySelector<HTMLElement>(`[data-tab-id="${id}"]`);
  const fire = async (results: unknown[]) => {
    await Promise.all(results);
    await flushPromises();
  };
  return { ...page, render, ids, groupOf, line, fire };
}

/** Holds the next call of `fn` until the test releases it. */
function holdNext<A extends unknown[], R>(mock: jest.Mock<Promise<R>, A>) {
  const gate = deferred();
  const original = mock.getMockImplementation()!;
  mock.mockImplementationOnce(async (...args: A) => {
    await gate.promise;
    return original(...args);
  });
  return gate;
}

describe('a created tab is reconciled by id where its line is committed (finding 3)', () => {
  it('a render that finished while the placement query was pending leaves one line', async () => {
    const page = await setup([{ id: 1 }]);
    const created = page.fake.addTab({ id: 2, index: 1 });
    const gate = holdNext(page.fake.tabs.query as jest.Mock);

    const done = page.fake.emit.tabCreated.emit(created);
    await flushPromises();
    await page.render(); // a full render that already shows tab 2
    expect(page.ids()).toEqual(['1', '2']);
    gate.resolve();
    await page.fire(done);

    expect(page.ids()).toEqual(['1', '2']);
    expect(page.tabManager.tabCount).toBe(2);
  });

  it('a create that finishes while a render is still building inserts nothing, and asks for a re-render', async () => {
    const page = await setup([{ id: 1 }]);
    const created = page.fake.addTab({ id: 2, index: 1 });
    const renderGate = deferred();
    const original = page.tabManager.createTabLine.bind(page.tabManager);
    let first = true;
    jest.spyOn(page.tabManager, 'createTabLine').mockImplementation(async (tab) => {
      if (tab.id === 2 && first) {
        first = false;
        await renderGate.promise; // the render's own line for tab 2
      }
      return original(tab);
    });

    // The event is noted before the render takes its mark (so the render is not stale); its handler is held at the
    // window lookup until the render is building.
    const windowLookup = holdNext(page.fake.windows.getCurrent as jest.Mock);
    const creating = page.fake.emit.tabCreated.emit(created);
    const rendering = page.render();
    await flushPromises();
    windowLookup.resolve();
    await page.fire(creating); // commits while the render is not done
    expect(page.ids()).toEqual([]); // nothing was put into the list the render is about to fill
    expect(page.debounceRender).toHaveBeenCalledTimes(1);
    renderGate.resolve();
    await rendering;

    expect(page.ids()).toEqual(['1', '2']);
    expect(page.tabManager.tabCount).toBe(2);
  });

  it('puts a created tab at its place in the strip', async () => {
    const page = await setup([{ id: 1 }, { id: 3 }]);
    const created = page.fake.addTab({ id: 2, index: 1 });
    page.fake.state.tabs.get(3)!.index = 2;
    await page.fire(page.fake.emit.tabCreated.emit(created));
    expect(page.ids()).toEqual(['1', '2', '3']);
    expect(page.tabManager.tabCount).toBe(3);
  });
});

describe('pending work is dropped when its tab goes away (finding 4)', () => {
  it('a tab detached to another window while its placement query is pending gets no line here', async () => {
    const page = await setup([{ id: 1 }]);
    const created = page.fake.addTab({ id: 2, index: 1 });
    const gate = holdNext(page.fake.tabs.query as jest.Mock);

    const done = page.fake.emit.tabCreated.emit(created);
    await flushPromises();
    page.fake.state.tabs.get(2)!.windowId = OTHER_WINDOW; // tabs.get still finds it, in the other window
    await page.fire(page.fake.emit.tabDetached.emit(2, { oldWindowId: WINDOW_ID, oldPosition: 1 }));
    gate.resolve();
    await page.fire(done);

    expect(page.ids()).toEqual(['1']);
    expect(page.tabManager.tabCount).toBe(1);
  });

  it('the same for a tab of a group whose line is still being built', async () => {
    const page = await setup([{ id: 1 }], [7]);
    const created = page.fake.addTab({ id: 2, index: 1, groupId: 7 });
    const gate = deferred();
    const original = page.tabManager.createTabLine.bind(page.tabManager);
    jest.spyOn(page.tabManager, 'createTabLine').mockImplementationOnce(async (tab) => {
      await gate.promise;
      return original(tab);
    });

    const done = page.fake.emit.tabCreated.emit(created);
    await flushPromises();
    page.fake.state.tabs.get(2)!.windowId = OTHER_WINDOW;
    await page.fire(page.fake.emit.tabDetached.emit(2, { oldWindowId: WINDOW_ID, oldPosition: 1 }));
    gate.resolve();
    await page.fire(done);

    expect(page.line(2)).toBeNull();
    expect(page.tabManager.tabCount).toBe(1);
  });

  it('a tab removed while its placement query is pending gets no line', async () => {
    const page = await setup([{ id: 1 }]);
    const created = page.fake.addTab({ id: 2, index: 1 });
    const gate = holdNext(page.fake.tabs.query as jest.Mock);
    const done = page.fake.emit.tabCreated.emit(created);
    await flushPromises();
    page.fake.vanish(2);
    await page.fire(page.fake.emit.tabRemoved.emit(2, { windowId: WINDOW_ID, isWindowClosing: false }));
    gate.resolve();
    await page.fire(done);
    expect(page.ids()).toEqual(['1']);
    expect(page.tabManager.tabCount).toBe(1);
  });

  it('a tab replaced while its line is pending: the replacement gets the line, the old id none', async () => {
    const page = await setup([{ id: 1 }]);
    const created = page.fake.addTab({ id: 2, index: 1 });
    const gate = deferred();
    const original = page.tabManager.createTabLine.bind(page.tabManager);
    jest.spyOn(page.tabManager, 'createTabLine').mockImplementationOnce(async (tab) => {
      await gate.promise;
      return original(tab);
    });

    const done = page.fake.emit.tabCreated.emit(created);
    await flushPromises();
    page.fake.vanish(2);
    page.fake.addTab({ id: 3, index: 1 });
    page.fake.emit.tabReplaced.emit(3, 2);
    await flushPromises();
    gate.resolve();
    await page.fire(done);

    expect(page.ids()).toEqual(['1', '3']);
    expect(page.tabManager.tabCount).toBe(2);
  });

  it('a replacement whose new tab is already gone leaves no line for either id, and says why', async () => {
    const page = await setup([{ id: 1 }, { id: 2 }]);
    page.fake.vanish(2);
    page.fake.emit.tabReplaced.emit(9, 2); // tab 9 does not exist
    await flushPromises();

    expect(page.ids()).toEqual(['1']);
    expect(page.tabManager.tabCount).toBe(1);
    expect(logError).toHaveBeenCalledWith('TabEventHandlers', expect.stringContaining('9'), expect.any(Error));
  });
});

describe('an event that says the tab is gone wins over a read that still shows it (finding 4)', () => {
  // Reads and events can disagree for a moment; the event arrived later than the line was started, so it decides.
  it('onRemoved during the placement query', async () => {
    const page = await setup([{ id: 1 }]);
    const created = page.fake.addTab({ id: 2, index: 1 });
    const gate = holdNext(page.fake.tabs.query as jest.Mock);
    const done = page.fake.emit.tabCreated.emit(created);
    await flushPromises();
    await page.fire(page.fake.emit.tabRemoved.emit(2, { windowId: WINDOW_ID, isWindowClosing: false }));
    gate.resolve();
    await page.fire(done);
    expect(page.ids()).toEqual(['1']);
    expect(page.tabManager.tabCount).toBe(1);
  });

  it('onDetached while the line of a grouped tab is built', async () => {
    const page = await setup([{ id: 1 }], [7]);
    const created = page.fake.addTab({ id: 2, index: 1, groupId: 7 });
    const gate = deferred();
    const original = page.tabManager.createTabLine.bind(page.tabManager);
    jest.spyOn(page.tabManager, 'createTabLine').mockImplementationOnce(async (tab) => {
      await gate.promise;
      return original(tab);
    });
    const done = page.fake.emit.tabCreated.emit(created);
    await flushPromises();
    await page.fire(page.fake.emit.tabDetached.emit(2, { oldWindowId: WINDOW_ID, oldPosition: 1 }));
    gate.resolve();
    await page.fire(done);
    expect(page.line(2)).toBeNull();
    expect(page.tabManager.tabCount).toBe(1);
  });

  it('onReplaced while the line is built: the replacement gets a line, the old id none', async () => {
    const page = await setup([{ id: 1 }]);
    const created = page.fake.addTab({ id: 2, index: 1 });
    page.fake.addTab({ id: 3, index: 2 });
    const gate = holdNext(page.fake.tabs.query as jest.Mock);
    const done = page.fake.emit.tabCreated.emit(created);
    await flushPromises();
    page.fake.emit.tabReplaced.emit(3, 2);
    await flushPromises();
    gate.resolve();
    await page.fire(done);
    expect(page.ids()).toEqual(['1', '3']);
    expect(page.tabManager.tabCount).toBe(2);
  });

  it('a grouped tab that moved to another window while its line was built gets no line here', async () => {
    const page = await setup([{ id: 1 }], [7]);
    const created = page.fake.addTab({ id: 2, index: 1, groupId: 7 });
    const gate = deferred();
    const original = page.tabManager.createTabLine.bind(page.tabManager);
    jest.spyOn(page.tabManager, 'createTabLine').mockImplementationOnce(async (tab) => {
      await gate.promise;
      return original(tab);
    });
    const done = page.fake.emit.tabCreated.emit(created);
    await flushPromises();
    page.fake.state.tabs.get(2)!.windowId = OTHER_WINDOW; // no event reached this page yet
    gate.resolve();
    await page.fire(done);
    expect(page.line(2)).toBeNull();
    expect(page.tabManager.tabCount).toBe(1);
  });
});

describe('a changed group puts the line where the tab now is (finding 5)', () => {
  /** Tabs 1 to 3 in group 7, tabs 4 and 5 in group 8, tab 6 outside. */
  const adjacent = () =>
    setup(
      [
        { id: 1, groupId: 7 },
        { id: 2, groupId: 7 },
        { id: 3, groupId: 7 },
        { id: 4, groupId: 8 },
        { id: 5, groupId: 8 },
        { id: 6 },
      ],
      [7, 8],
    );
  const updated = (page: Awaited<ReturnType<typeof adjacent>>, id: number, groupId: number, index: number) => {
    const tab = page.fake.state.tabs.get(id)!;
    tab.groupId = groupId;
    tab.index = index;
    return page.fire(page.fake.emit.tabUpdated.emit(id, { groupId }, { ...tab }));
  };

  it('the last tab of a group joins the next group without moving', async () => {
    const page = await adjacent();
    await updated(page, 3, 8, 2);
    expect(page.groupOf(3)).toBe('8');
    expect(page.ids()).toEqual(['1', '2', '3', '4', '5', '6']);
    expect(
      [...page.container.querySelectorAll('[data-group-id="8"] .data-container')].map(
        (l) => (l as HTMLElement).dataset['tabId'],
      ),
    ).toEqual(['3', '4', '5']);
  });

  it('a tab leaves its group for the next one, behind its members', async () => {
    const page = await adjacent();
    await updated(page, 1, 8, 4); // Chrome moved it to the end of group 8
    expect(page.groupOf(1)).toBe('8');
    expect(
      [...page.container.querySelectorAll('[data-group-id="8"] .data-container')].map(
        (l) => (l as HTMLElement).dataset['tabId'],
      ),
    ).toEqual(['4', '5', '1']);
  });

  it('an ungrouped tab joins a group at its place', async () => {
    const page = await adjacent();
    await updated(page, 6, 8, 5);
    expect(page.groupOf(6)).toBe('8');
    expect(page.ids()).toEqual(['1', '2', '3', '4', '5', '6']);
  });

  it('ungrouping the middle tab of group 7 puts it between the groups (not at the end)', async () => {
    const page = await adjacent();
    // Chrome moves the ungrouped tab behind its former group: 1, 3, 2, 4, 5, 6.
    page.fake.state.tabs.get(3)!.index = 1;
    await updated(page, 2, -1, 2);
    expect(page.groupOf(2)).toBeNull();
    expect(page.ids()).toEqual(['1', '3', '2', '4', '5', '6']);
    const top = [...page.container.children].map(
      (c) => (c as HTMLElement).dataset['tabId'] ?? `g${(c as HTMLElement).dataset['groupId']}`,
    );
    expect(top).toEqual(['g7', '2', 'g8', '6']);
  });

  it.each([
    ['the first', 1, 0, ['1', 'g7', 'g8', '6']],
    ['the last', 3, 2, ['g7', '3', 'g8', '6']],
  ])('ungrouping %s tab of a group keeps the line next to it', async (_name, id, index, top) => {
    const page = await adjacent();
    await updated(page, id, -1, index);
    const actual = [...page.container.children].map(
      (c) => (c as HTMLElement).dataset['tabId'] ?? `g${(c as HTMLElement).dataset['groupId']}`,
    );
    expect(actual).toEqual(top.map((t) => (t === '1' || t === '3' ? t : t)));
  });
});

describe('removal bookkeeping has one owner (finding 10)', () => {
  /** Tabs 1 and 2, tab 2 the one used most recently. */
  const twoTabs = () =>
    setup([
      { id: 1, lastAccessed: 100 },
      { id: 2, lastAccessed: 200 },
    ]);
  const state = (page: Awaited<ReturnType<typeof twoTabs>>) => [
    page.tabManager.tabCount,
    page.tabManager.recentActiveTabId,
  ];
  const closeLine2 = (page: Awaited<ReturnType<typeof twoTabs>>) =>
    page
      .line(2)!
      .querySelector('.options-container-close')!
      .dispatchEvent(new MouseEvent('click', { bubbles: true }));
  const info = { windowId: WINDOW_ID, isWindowClosing: false };

  it('starts with the most recent tab', async () => {
    const page = await twoTabs();
    expect(state(page)).toEqual([2, 2]);
  });

  it('closing finishes first, then onRemoved arrives', async () => {
    const page = await twoTabs();
    closeLine2(page);
    await jest.advanceTimersByTimeAsync(500);
    await flushPromises();
    await page.fire(page.fake.emit.tabRemoved.emit(2, info));
    expect(page.ids()).toEqual(['1']);
    expect(state(page)).toEqual([1, 1]);
  });

  it('onRemoved arrives first, then the close finishes', async () => {
    const page = await twoTabs();
    const gate = deferred();
    (page.fake.tabs.remove as jest.Mock).mockImplementationOnce(async (id: number) => {
      await gate.promise;
      page.fake.vanish(id);
    });
    closeLine2(page);
    await jest.advanceTimersByTimeAsync(500);
    page.fake.vanish(2);
    await page.fire(page.fake.emit.tabRemoved.emit(2, info));
    gate.resolve();
    await flushPromises();
    expect(page.ids()).toEqual(['1']);
    expect(state(page)).toEqual([1, 1]);
  });

  it('a detached tab resets the recent tab as well', async () => {
    const page = await twoTabs();
    page.fake.vanish(2);
    await page.fire(page.fake.emit.tabDetached.emit(2, { oldWindowId: WINDOW_ID, oldPosition: 1 }));
    expect(state(page)).toEqual([1, 1]);
  });
});

describe('the hide rule follows every URL change (finding 13)', () => {
  const NEWTAB = 'chrome://newtab/';
  const update = (page: Awaited<ReturnType<typeof setup>>, url: string) => {
    const tab = page.fake.state.tabs.get(1)!;
    tab.url = url;
    return page.fire(page.fake.emit.tabUpdated.emit(1, { url }, { ...tab }));
  };

  it('hides a line whose URL became the new tab page, and shows it again when it navigates away', async () => {
    const page = await setup([{ id: 1, url: 'https://example.com/' }], [], { hide_tablist: true });
    expect(page.line(1)!.classList.contains('hidden')).toBe(false);
    await update(page, NEWTAB);
    expect(page.line(1)!.classList.contains('hidden')).toBe(true);
    await update(page, 'https://example.org/');
    expect(page.line(1)!.classList.contains('hidden')).toBe(false);
  });

  it('a tab created without a URL is hidden once its URL arrives', async () => {
    const page = await setup([{ id: 1 }], [], { hide_tablist: true });
    const created = page.fake.addTab({ id: 2, index: 1 });
    delete created.url;
    await page.fire(page.fake.emit.tabCreated.emit(created));
    expect(page.line(2)!.classList.contains('hidden')).toBe(false);
    const tab = page.fake.state.tabs.get(2)!;
    tab.url = NEWTAB;
    await page.fire(page.fake.emit.tabUpdated.emit(2, { url: NEWTAB }, { ...tab }));
    expect(page.line(2)!.classList.contains('hidden')).toBe(true);
  });

  it('does not hide anything when the setting is off', async () => {
    const page = await setup([{ id: 1, url: NEWTAB }]);
    await update(page, NEWTAB);
    expect(page.line(1)!.classList.contains('hidden')).toBe(false);
  });
});

describe('a tab replaced before its creation is registered still gets its line (M3 re-check item 5)', () => {
  it('onReplaced while the first window lookup of onCreated is pending', async () => {
    const page = await setup([{ id: 1 }]);
    const created = page.fake.addTab({ id: 2, index: 1 });
    const gate = holdNext(page.fake.windows.getCurrent as jest.Mock);

    const done = page.fake.emit.tabCreated.emit(created);
    await flushPromises();
    // Chrome swaps the tab (prerender): 2 is gone, 3 is in its place.
    page.fake.vanish(2);
    page.fake.addTab({ id: 3, index: 1 });
    page.fake.emit.tabReplaced.emit(3, 2);
    gate.resolve();
    await page.fire(done);
    await flushPromises();

    expect(page.ids()).toEqual(['1', '3']);
    expect(page.tabManager.tabCount).toBe(2);
  });

  it('leaves no registration behind for a tab of another window: it can be created here later', async () => {
    const page = await setup([{ id: 1 }]);
    const created = page.fake.addTab({ id: 2, index: 0, windowId: OTHER_WINDOW });
    await page.fire(page.fake.emit.tabCreated.emit(created));
    expect(page.ids()).toEqual(['1']);
    page.fake.state.tabs.get(2)!.windowId = WINDOW_ID;
    page.fake.state.tabs.get(2)!.index = 1;
    await page.fire(page.fake.emit.tabCreated.emit({ ...created, windowId: WINDOW_ID, index: 1 }));
    expect(page.ids()).toEqual(['1', '2']);
  });
});

describe('the recent tab comes from lines that are in the list (M3 re-check item 6)', () => {
  it('a created tab that is removed before its line is committed never becomes the recent tab', async () => {
    const page = await setup([{ id: 1, lastAccessed: 10 }]);
    expect(page.tabManager.recentActiveTabId).toBe(1);
    const created = page.fake.addTab({ id: 2, index: 1, lastAccessed: 20 });
    const gate = holdNext(page.fake.tabs.query as jest.Mock);

    const done = page.fake.emit.tabCreated.emit(created);
    await flushPromises();
    page.fake.vanish(2);
    await page.fire(page.fake.emit.tabRemoved.emit(2, { windowId: WINDOW_ID, isWindowClosing: false }));
    gate.resolve();
    await page.fire(done);

    expect(page.ids()).toEqual(['1']);
    expect(page.tabManager.recentActiveTabId).toBe(1);
  });

  it('a created tab that is committed becomes the recent tab when it is the newest', async () => {
    const page = await setup([{ id: 1, lastAccessed: 10 }]);
    const created = page.fake.addTab({ id: 2, index: 1, lastAccessed: 20 });
    await page.fire(page.fake.emit.tabCreated.emit(created));
    expect(page.tabManager.recentActiveTabId).toBe(2);
  });

  it('a render takes it from the tabs it shows', async () => {
    const page = await setup([
      { id: 1, lastAccessed: 10 },
      { id: 2, lastAccessed: 30 },
    ]);
    expect(page.tabManager.recentActiveTabId).toBe(2);
    page.fake.vanish(2);
    await page.render();
    expect(page.tabManager.recentActiveTabId).toBe(1);
  });
});

describe('a created tab renumbers the lines once (M3 re-check, performance)', () => {
  it.each([
    ['an ungrouped tab', {}, []],
    ['a tab of a group', { groupId: 7 }, [7]],
  ] as const)('%s', async (_name, extra, groups) => {
    const page = await setup([{ id: 1 }, ...(groups.length ? [{ id: 3, groupId: 7 }] : [])], [...groups]);
    const created = page.fake.addTab({ id: 2, index: 1, ...extra });
    const spy = jest.spyOn(utils, 'updateDomIndices');
    await page.fire(page.fake.emit.tabCreated.emit(created));
    expect(page.line(2)).not.toBeNull();
    // Counted inside `utils`' own callers: placement or group insertion renumbers, the commit does not repeat it.
    const renumbered = spy.mock.calls.length;
    spy.mockRestore();
    expect(renumbered).toBe(1);
    const indices = [...page.container.querySelectorAll<HTMLElement>('.data-container')].map((l) =>
      Number(l.dataset['tabIndex']),
    );
    expect(indices).toEqual(indices.map((_v, i) => i));
  });
});
