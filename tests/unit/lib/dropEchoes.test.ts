/**
 * The `onMoved` echo of a drop this page made (M3 review finding 11): only the moved tab's own event is skipped, once;
 * the event of any other tab is a foreign move and renders; a drop that Chrome rejected leaves no echo to wait for
 * and asks for a render of the real order.
 */
import { buildPage, renderList } from '../../helpers/page';
import { deferred, flushPromises } from '../../helpers/deferred';
import { WINDOW_ID } from '../../helpers/fakeChrome';
import { logError } from '../../../src/js/lib/logging';

jest.mock('../../../src/js/lib/logging', () => jest.requireActual('../../helpers/loggingMock').loggingMock());
jest.mock('../../../src/js/lib/Favicons', () => jest.requireActual('../../helpers/faviconsMock').faviconsMock());

beforeEach(() => jest.useFakeTimers());
afterEach(() => {
  jest.useRealTimers();
  jest.clearAllMocks();
});

/** Three tabs at strip indices 0 to 2, as Chrome numbers them; a drop is played through the manager's own drop handler. */
async function setup() {
  const page = buildPage({
    tabs: [
      { id: 1, index: 0 },
      { id: 2, index: 1 },
      { id: 3, index: 2 },
    ],
  });
  await renderList(page);
  const dropHandler = (
    page.dragDropManager as unknown as {
      dropHandler: { handleDropLogic(el: HTMLElement, target: HTMLElement): void };
    }
  ).dropHandler;
  const line = (id: number) => page.container.querySelector<HTMLElement>(`[data-tab-id="${id}"]`)!;
  /** Drops a line at `position` of the list (default: the end, so the tab really moves unless it was last). */
  const drop = async (id: number, position = 2) => {
    const others = [...page.container.querySelectorAll<HTMLElement>('.data-container')].filter((l) => l !== line(id));
    others[position]?.before(line(id));
    if (position >= others.length) page.container.appendChild(line(id));
    dropHandler.handleDropLogic(line(id), page.container);
    await flushPromises();
  };
  /** The `onMoved` of a tab that went to `toIndex` (default: the end, where `drop` puts it). */
  const emitMoved = async (id: number, toIndex = 2) => {
    await Promise.all(page.fake.emit.tabMoved.emit(id, { windowId: WINDOW_ID, fromIndex: 0, toIndex }));
    await flushPromises();
  };
  return { ...page, drop, emitMoved };
}

describe("the echo of this page's own drop", () => {
  it('is skipped for the dropped tab, once', async () => {
    const page = await setup();
    await page.drop(1);
    await page.emitMoved(1);
    expect(page.debounceRender).not.toHaveBeenCalled();
    await page.emitMoved(1); // a second move of the same tab is somebody else's
    expect(page.debounceRender).toHaveBeenCalledTimes(1);
  });

  it('is skipped when it arrives before the move call has answered', async () => {
    const page = await setup();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const original = (page.fake.tabs.move as jest.Mock).getMockImplementation()!;
    (page.fake.tabs.move as jest.Mock).mockImplementationOnce(async (...args: unknown[]) => {
      await gate;
      return original(...args);
    });
    await page.drop(1);
    await page.emitMoved(1);
    release();
    await flushPromises();
    expect(page.debounceRender).not.toHaveBeenCalled();
  });

  it('does not hide a move of another tab (a foreign move right after the drop)', async () => {
    const page = await setup();
    await page.drop(1);
    await page.emitMoved(3);
    expect(page.debounceRender).toHaveBeenCalledTimes(1);
  });

  it('is only expected for 500 ms', async () => {
    const page = await setup();
    await page.drop(1);
    await jest.advanceTimersByTimeAsync(500);
    await page.emitMoved(1);
    expect(page.debounceRender).toHaveBeenCalledTimes(1);
  });
});

describe('an expected echo belongs to one drop and one destination (M3 re-check item 7)', () => {
  it('a drop that leaves the last tab where it is expects nothing, so the next real move of it renders', async () => {
    const page = await setup();
    await page.drop(3, 2);
    await page.emitMoved(3, 0); // within 500 ms, somebody else moves the same tab to the front
    expect(page.debounceRender).toHaveBeenCalledTimes(1);
  });

  it('a move of the dropped tab to another index than the drop asked for is not its echo', async () => {
    const page = await setup();
    await page.drop(1);
    await page.emitMoved(1, 0);
    expect(page.debounceRender).toHaveBeenCalledTimes(1);
    await page.emitMoved(1, 2); // the real echo is still expected
    expect(page.debounceRender).toHaveBeenCalledTimes(1);
  });

  it('a move that fails after a newer drop of the same tab leaves the newer expectation alone', async () => {
    const page = await setup();
    const gate = deferred<void>();
    (page.fake.tabs.move as jest.Mock).mockImplementationOnce(async () => {
      await gate.promise;
      throw new Error('Tabs cannot be edited right now.');
    });
    await page.drop(1, 1);
    await page.drop(1, 2);
    gate.resolve();
    await flushPromises();
    await page.emitMoved(1, 2);
    expect(page.debounceRender).toHaveBeenCalledTimes(1); // only the failed drop's own reconcile
  });
});

describe('a drop that Chrome rejected', () => {
  it('waits for no echo and renders the real order', async () => {
    const page = await setup();
    (page.fake.tabs.move as jest.Mock).mockRejectedValueOnce(new Error('Tabs cannot be edited right now.'));
    await page.drop(1);
    expect(logError).toHaveBeenCalledWith('DropHandler', expect.any(String), expect.any(Error));
    expect(page.debounceRender).toHaveBeenCalledTimes(1);
    await page.emitMoved(1); // a move of tab 1 by somebody else is not swallowed
    expect(page.debounceRender).toHaveBeenCalledTimes(2);
  });

  it('a failed ungroup renders too', async () => {
    const page = await setup();
    page.fake.state.tabs.get(1)!.groupId = 5;
    (page.fake.tabs.ungroup as jest.Mock).mockRejectedValueOnce(new Error('No tab with id: 1.'));
    await page.drop(1);
    expect(page.debounceRender).toHaveBeenCalledTimes(1);
  });
});

describe('the echoes of a group drop (finding 7)', () => {
  /** Strip: tab 1, group 5 = tabs 2 and 3, tab 4. The list shows the same. */
  async function groupSetup() {
    const page = buildPage({
      tabs: [{ id: 1 }, { id: 2, groupId: 5 }, { id: 3, groupId: 5 }, { id: 4 }].map((tab, i) => ({
        ...tab,
        index: i,
      })),
    });
    page.fake.addGroup({ id: 5 });
    await renderList(page);
    const dropHandler = (
      page.dragDropManager as unknown as {
        dropHandler: { handleDropLogic(el: HTMLElement, target: HTMLElement): void };
      }
    ).dropHandler;
    page.dragDropManager.dragState.isGroupDrag = true;
    const groupLine = page.container.querySelector<HTMLElement>('.tab-group-container')!;
    const dropGroup = async (place: 'end' | 'here') => {
      if (place === 'end') page.container.appendChild(groupLine);
      dropHandler.handleDropLogic(groupLine, page.container);
      await flushPromises();
    };
    const emitMoved = async (id: number, toIndex: number) => {
      await Promise.all(page.fake.emit.tabMoved.emit(id, { windowId: WINDOW_ID, fromIndex: 0, toIndex }));
      await flushPromises();
    };
    return { ...page, dropGroup, emitMoved };
  }

  it('each tab of a moved group has its echo skipped, once, at an index the group reaches', async () => {
    const page = await groupSetup();
    await page.dropGroup('end'); // the group goes to indexes 2 and 3
    expect(page.fake.tabGroups.move).toHaveBeenCalledWith(5, { index: 2 });
    await page.emitMoved(3, 3);
    await page.emitMoved(2, 2);
    expect(page.debounceRender).not.toHaveBeenCalled();
    await page.emitMoved(2, 2); // a second event of the same tab is somebody else's
    expect(page.debounceRender).toHaveBeenCalledTimes(1);
  });

  it('a tab of the group moved to an index the group does not reach is a foreign move', async () => {
    const page = await groupSetup();
    await page.dropGroup('end');
    await page.emitMoved(2, 0);
    expect(page.debounceRender).toHaveBeenCalledTimes(1);
  });

  it('a group dropped where Chrome has it expects nothing: the next real reorder of its tabs renders', async () => {
    const page = await groupSetup();
    await page.dropGroup('here');
    expect(page.fake.tabGroups.move).not.toHaveBeenCalled();
    await page.emitMoved(3, 1); // somebody swaps the two tabs, within 500 ms
    expect(page.debounceRender).toHaveBeenCalledTimes(1);
  });

  it('the echoes of a group drop end 500 ms after Chrome answered', async () => {
    const page = await groupSetup();
    await page.dropGroup('end');
    await jest.advanceTimersByTimeAsync(500);
    await page.emitMoved(2, 2);
    expect(page.debounceRender).toHaveBeenCalledTimes(1);
  });

  it('the group has its own echo, used up once, and the tabs are not mistaken for it', async () => {
    const page = await groupSetup();
    await page.dropGroup('end');
    expect(page.dragDropManager.consumeExpectedGroupMove(5)).toBe(true);
    expect(page.dragDropManager.consumeExpectedGroupMove(5)).toBe(false);
    expect(page.dragDropManager.consumeExpectedGroupMove(2)).toBe(false);
  });

  it("the group's own onMoved is skipped once and the next one renders; a foreign one during the drag renders (finding 5)", async () => {
    const page = await groupSetup();
    const groupMoved = async () => {
      await Promise.all(page.fake.emit.groupMoved.emit({ id: 5, windowId: WINDOW_ID } as chrome.tabGroups.TabGroup));
      await flushPromises();
    };
    await groupMoved(); // before any drop: somebody else's, while the group drag is on
    expect(page.debounceRender).toHaveBeenCalledTimes(1);
    expect(page.dragDropManager.dragState.isGroupDrag).toBe(true);
    await page.dropGroup('end');
    await groupMoved();
    expect(page.debounceRender).toHaveBeenCalledTimes(1); // the echo of the drop
    await groupMoved();
    expect(page.debounceRender).toHaveBeenCalledTimes(2);
  });

  it('the echo of a group move that came late is a foreign move (500 ms after Chrome answered)', async () => {
    const page = await groupSetup();
    await page.dropGroup('end');
    await jest.advanceTimersByTimeAsync(500);
    await Promise.all(page.fake.emit.groupMoved.emit({ id: 5, windowId: WINDOW_ID } as chrome.tabGroups.TabGroup));
    await flushPromises();
    expect(page.debounceRender).toHaveBeenCalledTimes(1);
  });
});
