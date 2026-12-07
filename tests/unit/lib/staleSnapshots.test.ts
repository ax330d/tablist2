/**
 * A render cannot put a stale snapshot on the page (M3 re-check item 1, "A2"), and an action on a tab line first
 * checks that the tab is still in this window ("A3"). The first runs through the real entry point and the real
 * listeners; the order of `tabs.query`, the tab events and the end of the render is chosen by the test.
 */
import { installFakeChrome, WINDOW_ID, type FakeChrome } from '../../helpers/fakeChrome';
import { loadPageDom } from '../../helpers/dom';
import { buildPage, renderList } from '../../helpers/page';
import { deferred, flushPromises } from '../../helpers/deferred';
import { logError } from '../../../src/js/lib/logging';

jest.mock('../../../src/js/lib/logging', () => jest.requireActual('../../helpers/loggingMock').loggingMock());
jest.mock('../../../src/js/lib/Favicons', () => jest.requireActual('../../helpers/faviconsMock').faviconsMock());

const OTHER_WINDOW = 2;

beforeEach(async () => {
  jest.useFakeTimers();
  await chrome.storage.sync.clear();
  await chrome.storage.session.clear();
});
afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
  jest.clearAllMocks();
});

/** Settles pending promises and timers, as many rounds as the page's chains need. */
async function settle(ms = 0) {
  await flushPromises();
  await jest.advanceTimersByTimeAsync(ms);
  await flushPromises();
}

/** The page started through its entry point with tabs 1 to 3 shown. */
async function startPage() {
  const fake = installFakeChrome([{ id: 1 }, { id: 2 }, { id: 3 }]);
  const container = loadPageDom();
  // The page's own copy of the modules (the registry is fresh per call): a spy must be on that copy.
  let dragDrop!: typeof import('../../../src/js/lib/DragDropManager');
  await jest.isolateModulesAsync(async () => {
    await import('../../../src/js/newTabPage');
    dragDrop = await import('../../../src/js/lib/DragDropManager');
  });
  await settle(500);
  const ids = () =>
    [...container.querySelectorAll<HTMLElement>('.data-container')].map((l) => Number(l.dataset['tabId']));
  expect(ids()).toEqual([1, 2, 3]);
  return { fake, container, ids, dragDrop };
}

describe('a render that a structural event overtook (A2)', () => {
  /**
   * Holds the next `tabs.query` after it has captured its result, as Chrome can when the answer is on its way.
   * Returns the gate that lets it go.
   */
  function holdNextQuery(fake: FakeChrome) {
    const real = fake.tabs.query.getMockImplementation()!;
    const gate = deferred<void>();
    const captured = deferred<void>();
    fake.tabs.query.mockImplementationOnce(async (q?: chrome.tabs.QueryInfo) => {
      const result = await real(q);
      captured.resolve();
      await gate.promise;
      return result;
    });
    return { release: () => gate.resolve(), captured: captured.promise };
  }

  /** Makes the page render (a foreign attach to this window is such an event) and waits until its query is held. */
  async function startHeldRender(fake: FakeChrome) {
    const held = holdNextQuery(fake);
    fake.emit.tabAttached.emit(99, { newWindowId: WINDOW_ID, newPosition: 5 });
    await settle(150);
    await held.captured;
    return held;
  }

  const detach = (fake: FakeChrome, id: number) => {
    fake.tabs.move.mockClear();
    return Promise.all(fake.emit.tabDetached.emit(id, { oldWindowId: WINDOW_ID, oldPosition: 2 }));
  };

  it('does not bring back a tab that went to another window while the snapshot was on its way', async () => {
    const { fake, ids } = await startPage();
    const held = await startHeldRender(fake);

    await chrome.tabs.move(3, { windowId: OTHER_WINDOW, index: 0 });
    await detach(fake, 3);
    held.release();
    await settle();
    expect(ids()).not.toContain(3);

    await settle(150); // the one fresh render
    expect(ids()).toEqual([1, 2]);
  });

  it('does not leave a ghost row for a tab closed while the snapshot was on its way', async () => {
    const { fake, ids } = await startPage();
    const held = await startHeldRender(fake);

    fake.vanish(3);
    await Promise.all(fake.emit.tabRemoved.emit(3, { windowId: WINDOW_ID, isWindowClosing: false }));
    held.release();
    await settle(150);
    expect(ids()).toEqual([1, 2]);
  });

  const GROUP = { id: 5, windowId: WINDOW_ID } as chrome.tabGroups.TabGroup;
  const tab2 = { id: 2, windowId: WINDOW_ID, groupId: -1, index: 1 } as chrome.tabs.Tab;

  // Each structural event must note itself, whatever the handler does after: a render held after its query and
  // released after the event must not commit. The lines of the old list stay (the same elements), so a commit shows.
  it.each<[string, (fake: FakeChrome) => unknown[]]>([
    ['tabs.onUpdated with a group', (f) => f.emit.tabUpdated.emit(2, { groupId: 5 }, tab2)],
    ['tabs.onCreated', (f) => f.emit.tabCreated.emit({ ...tab2, id: 50, index: 3 })],
    ['tabs.onRemoved', (f) => f.emit.tabRemoved.emit(77, { windowId: WINDOW_ID, isWindowClosing: false })],
    ['tabs.onMoved', (f) => f.emit.tabMoved.emit(2, { windowId: WINDOW_ID, fromIndex: 1, toIndex: 2 })],
    ['tabs.onAttached', (f) => f.emit.tabAttached.emit(98, { newWindowId: WINDOW_ID, newPosition: 5 })],
    ['tabs.onDetached', (f) => f.emit.tabDetached.emit(98, { oldWindowId: WINDOW_ID, oldPosition: 5 })],
    ['tabs.onReplaced', (f) => f.emit.tabReplaced.emit(60, 61)],
    ['tabGroups.onCreated', (f) => f.emit.groupCreated.emit(GROUP)],
    ['tabGroups.onMoved', (f) => f.emit.groupMoved.emit(GROUP)],
    ['tabGroups.onRemoved', (f) => f.emit.groupRemoved.emit(GROUP)],
  ])('does not commit a render that %s overtook', async (_name, deliver) => {
    const { fake, container } = await startPage();
    const before = [...container.querySelectorAll('.data-container')];
    const held = await startHeldRender(fake);

    await Promise.all(deliver(fake));
    held.release();
    await settle();

    const after = [...container.querySelectorAll('.data-container')];
    expect(after.slice(0, 3)).toEqual(before);
    before.forEach((line, i) => expect(after[i]).toBe(line)); // not rebuilt
  });

  it('schedules one fresh render, not one per event, however many events came', async () => {
    const { fake, ids } = await startPage();
    const held = await startHeldRender(fake);
    fake.tabs.query.mockClear();

    for (let i = 0; i < 10; i++) {
      await Promise.all(fake.emit.tabMoved.emit(2, { windowId: WINDOW_ID, fromIndex: 1, toIndex: 2 }));
    }
    held.release();
    await settle(1000);
    expect(fake.tabs.query).toHaveBeenCalledTimes(1);
    expect(ids()).toEqual([1, 2, 3]);
  });

  it('commits as before when the event belongs to another window', async () => {
    const { fake, ids } = await startPage();
    const held = await startHeldRender(fake);
    fake.tabs.query.mockClear();

    await Promise.all(fake.emit.tabRemoved.emit(77, { windowId: OTHER_WINDOW, isWindowClosing: false }));
    held.release();
    await settle(1000);
    expect(fake.tabs.query).not.toHaveBeenCalled();
    expect(ids()).toEqual([1, 2, 3]);
  });

  it('keeps the list it has when the event came before the render started to clear it, and renders again', async () => {
    const { fake, ids } = await startPage();
    const held = await startHeldRender(fake);
    fake.tabs.query.mockClear();

    await Promise.all(fake.emit.tabMoved.emit(2, { windowId: WINDOW_ID, fromIndex: 1, toIndex: 2 }));
    held.release();
    await settle();
    expect(ids()).toEqual([1, 2, 3]); // not emptied: the render never touched the list
    await settle(150);
    expect(fake.tabs.query).toHaveBeenCalledTimes(1);
    expect(ids()).toEqual([1, 2, 3]);
  });

  it('asks the drag to give up its row after a stale render emptied the list', async () => {
    const { fake, dragDrop } = await startPage();
    const cancel = jest.spyOn(dragDrop.DragDropManager.prototype, 'cancelIfOriginGone');
    const held = await startHeldRender(fake);
    cancel.mockClear();
    await Promise.all(fake.emit.tabMoved.emit(2, { windowId: WINDOW_ID, fromIndex: 1, toIndex: 2 }));
    held.release();
    await settle();
    expect(cancel).toHaveBeenCalled();
  });
});

describe('what the page remembers after a stale render matches the empty list (A2)', () => {
  it('has no count, recent tab, open options or group containers until the fresh render', async () => {
    const page = buildPage({ tabs: [{ id: 1 }, { id: 2, lastAccessed: 50 }] });
    const tabs = await chrome.tabs.query({ currentWindow: true });
    await renderList(page, tabs);
    expect(page.tabManager.tabCount).toBe(2);
    expect(page.tabManager.recentActiveTabId).toBe(2);
    const line = page.container.querySelector<HTMLElement>('.data-container')!;
    line.focus();
    line.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    const navigation = (page.tabManager as unknown as { navigation: { currentOpenTabLine: HTMLElement | null } })
      .navigation;
    expect(navigation.currentOpenTabLine).toBe(line);

    const mark = { revision: page.tabManager.currentRevision(), windowId: WINDOW_ID };
    const render = page.tabManager.renderTabs(tabs, page.groupManager, mark);
    page.tabManager.noteStructureChange(WINDOW_ID); // while the lines are being built
    expect(await render).toBe('stale');

    expect(page.container.querySelectorAll('.data-container')).toHaveLength(0);
    expect(page.tabManager.tabCount).toBe(0);
    expect(page.tabManager.recentActiveTabId).toBe(0);
    expect(navigation.currentOpenTabLine).toBeNull();
    expect((page.groupManager as unknown as { groupContainers: object }).groupContainers).toEqual({});
  });

  it('leaves the list alone when the event came before the render started clearing it', async () => {
    const page = buildPage({ tabs: [{ id: 1 }, { id: 2 }] });
    const tabs = await chrome.tabs.query({ currentWindow: true });
    await renderList(page, tabs);
    const mark = { revision: page.tabManager.currentRevision(), windowId: WINDOW_ID };
    page.tabManager.noteStructureChange(WINDOW_ID);
    expect(await page.tabManager.renderTabs(tabs, page.groupManager, mark)).toBe('stale');
    expect(page.container.querySelectorAll('.data-container')).toHaveLength(2);
    expect(page.tabManager.tabCount).toBe(2);
  });
});

describe('actions check that the tab is still in this window (A3)', () => {
  async function setup() {
    const page = buildPage({ tabs: [{ id: 1 }, { id: 2 }] });
    await renderList(page);
    const line = page.container.querySelector<HTMLElement>('.data-container[data-tab-id="1"]')!;
    const press = async (key: string) => {
      line.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
      await settle(500);
    };
    return { ...page, line, press };
  }

  it.each([
    ['x', 'remove'],
    ['m', 'discard'],
    ['r', 'reload'],
    ['p', 'update'],
    ['a', 'update'],
  ] as const)('`%s` does nothing to a tab that is in another window now (%s)', async (key, call) => {
    const page = await setup();
    await chrome.tabs.move(1, { windowId: OTHER_WINDOW, index: 0 }); // the row is stale
    (page.fake.tabs[call] as jest.Mock).mockClear();

    await page.press(key);

    expect(page.fake.tabs[call]).not.toHaveBeenCalled();
    expect(page.line.isConnected).toBe(false);
    expect(page.tabManager.tabCount).toBe(1);
    expect(page.fake.state.tabs.get(1)).toBeDefined(); // the tab in the other window is untouched
  });

  it('does not close a tab that went to another window during the close animation', async () => {
    const page = await setup();
    page.line.dispatchEvent(new KeyboardEvent('keydown', { key: 'x', bubbles: true, cancelable: true }));
    await settle(100);
    expect(page.line.classList.contains('disintegrate')).toBe(true);
    await chrome.tabs.move(1, { windowId: OTHER_WINDOW, index: 0 });
    (page.fake.tabs.remove as jest.Mock).mockClear();
    await settle(500);
    expect(page.fake.tabs.remove).not.toHaveBeenCalled();
    expect(page.fake.state.tabs.has(1)).toBe(true);
  });

  it('still closes a tab that is here', async () => {
    const page = await setup();
    await page.press('x');
    expect(page.fake.tabs.remove).toHaveBeenCalledWith(1);
    expect(page.line.isConnected).toBe(false);
  });

  it('does nothing and logs when this page cannot tell which window it is in', async () => {
    const page = await setup();
    (page.fake.windows.getCurrent as jest.Mock).mockRejectedValueOnce(new Error('no window'));
    await page.press('x');
    expect(page.fake.tabs.remove).not.toHaveBeenCalled();
    expect(page.line.isConnected).toBe(true);
    expect(logError).toHaveBeenCalledWith('TabActions', expect.stringContaining('window'), expect.any(Error));
  });
});

describe('a line removed because its tab could not be read (M3 R6 re-check, finding 4)', () => {
  it('comes back with the one render that is requested, if the tab exists', async () => {
    const { fake, container, ids } = await startPage();
    fake.tabs.get.mockRejectedValueOnce(new Error('cannot read'));
    fake.tabs.query.mockClear();

    container
      .querySelector('[data-tab-id="2"]')!
      .dispatchEvent(new KeyboardEvent('keydown', { key: 'p', bubbles: true, cancelable: true }));
    await settle();
    expect(ids()).toEqual([1, 3]); // the line went
    expect(fake.tabs.update).not.toHaveBeenCalled();

    await settle(150); // the one render
    expect(fake.tabs.query).toHaveBeenCalledTimes(1);
    expect(ids()).toEqual([1, 2, 3]);
  });
});
