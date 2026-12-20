/**
 * Chrome calls in the promise form, and what happens when a tab, group or window is already gone
 * (docs/milestones/M3.md item 7). The fake rejects like Chrome does for a missing tab or group.
 * https://developer.chrome.com/docs/extensions/reference/api/tabs#method-move
 * https://developer.chrome.com/docs/extensions/reference/api/tabGroups#method-move
 * https://developer.chrome.com/docs/extensions/reference/api/windows#method-create
 */
import { DropHandler } from '../../../src/js/lib/DropHandler';
import { GroupManager } from '../../../src/js/lib/GroupManager';
import { UIManager } from '../../../src/js/lib/UIManager';
import { DEFAULT_OPTIONS } from '../../../src/js/lib/constants';
import { WindowMover } from '../../../src/js/lib/WindowMover';
import { logError, logInfo } from '../../../src/js/lib/logging';
import { buildPage, renderList } from '../../helpers/page';
import { installFakeChrome } from '../../helpers/fakeChrome';
import { loadPageDom } from '../../helpers/dom';
import { dropRow } from '../../helpers/dropRow';
import { deferred, flushPromises } from '../../helpers/deferred';

jest.mock('../../../src/js/lib/logging', () => jest.requireActual('../../helpers/loggingMock').loggingMock());
jest.mock('../../../src/js/lib/Favicons', () => jest.requireActual('../../helpers/faviconsMock').faviconsMock());

// With the callback form, the fake never calls back and a call would hang: fail fast instead of after 10 s.
jest.setTimeout(1500);

beforeEach(() => {
  window.alert = jest.fn();
});
afterEach(() => {
  jest.useRealTimers();
  jest.clearAllMocks();
});

describe('WindowMover', () => {
  function setup() {
    const fake = installFakeChrome([{ id: 1 }, { id: 2 }, { id: 3, groupId: 5 }]);
    fake.addGroup({ id: 5 });
    const selection = { selectedTabIds: new Set(['1', '2']), selectedGroupIds: new Set(['5']) };
    const prompts = { showWindowSelectionDialog: jest.fn().mockResolvedValue(7) };
    const mover = new WindowMover(selection as never, prompts as never, () => undefined);
    return { fake, mover, prompts, selection };
  }

  it('asks again what is still selected after a group was moved, before it moves the tabs (finding 5)', async () => {
    const { fake, selection, prompts } = setup();
    let groupMoved = false;
    (fake.tabGroups.move as jest.Mock).mockImplementationOnce(() => {
      groupMoved = true;
      return Promise.resolve({ id: 5 });
    });
    const mover = new WindowMover(selection as never, prompts as never, () => {
      if (groupMoved) selection.selectedTabIds.delete('1'); // tab 1 left the window while the group moved
    });
    await mover.moveToOtherWindow();
    expect(fake.tabs.move).toHaveBeenCalledWith([2], { windowId: 7, index: -1 });
  });

  it('does not move a group that left the list while the first group was being moved (re-check N5c)', async () => {
    const { fake, selection, prompts } = setup();
    selection.selectedGroupIds = new Set(['5', '6']);
    selection.selectedTabIds = new Set();
    let firstMoved = false;
    (fake.tabGroups.move as jest.Mock).mockImplementation(() => {
      firstMoved = true;
      return Promise.resolve({});
    });
    const mover = new WindowMover(selection as never, prompts as never, () => {
      if (firstMoved) selection.selectedGroupIds.delete('6'); // group 6 left while group 5 moved
    });
    await mover.moveToOtherWindow();
    expect(fake.tabGroups.move).toHaveBeenCalledTimes(1);
    expect(fake.tabGroups.move).toHaveBeenCalledWith(5, { windowId: 7, index: -1 });
  });

  it('moves the groups and then the tabs to a new window', async () => {
    const { fake, mover } = setup();
    await mover.moveToNewWindow();
    expect(fake.windows.create).toHaveBeenCalledTimes(1);
    expect(fake.tabGroups.move).toHaveBeenCalledWith(5, { windowId: 2, index: -1 });
    expect(fake.tabs.move).toHaveBeenCalledWith([1, 2], { windowId: 2, index: -1 });
    expect(window.alert).not.toHaveBeenCalled();
  });

  it('moves them to the window the user picked', async () => {
    const { fake, mover } = setup();
    await mover.moveToOtherWindow();
    expect(fake.tabGroups.move).toHaveBeenCalledWith(5, { windowId: 7, index: -1 });
    expect(fake.tabs.move).toHaveBeenCalledWith([1, 2], { windowId: 7, index: -1 });
  });

  it('does nothing when the user cancels the window choice', async () => {
    const { fake, mover, prompts } = setup();
    prompts.showWindowSelectionDialog.mockResolvedValue(null);
    await mover.moveToOtherWindow();
    expect(fake.tabs.move).not.toHaveBeenCalled();
  });

  it('tells the user and logs when the window could not be created (windows.create gives undefined)', async () => {
    const { fake, mover } = setup();
    (fake.windows.create as jest.Mock).mockResolvedValueOnce(undefined);
    await mover.moveToNewWindow();
    expect(window.alert).toHaveBeenCalledTimes(1);
    expect(logError).toHaveBeenCalledWith('WindowMover', expect.any(String), expect.any(Error));
    expect(fake.tabs.move).not.toHaveBeenCalled();
  });

  it('tells the user when the new window has no id', async () => {
    const { fake, mover } = setup();
    (fake.windows.create as jest.Mock).mockResolvedValueOnce({});
    await mover.moveToNewWindow();
    expect(window.alert).toHaveBeenCalledTimes(1);
    expect(fake.tabs.move).not.toHaveBeenCalled();
  });

  it('tells the user and logs when the group is already gone', async () => {
    const { fake, mover } = setup();
    fake.state.groups.delete(5);
    await mover.moveToOtherWindow();
    expect(window.alert).toHaveBeenCalledTimes(1);
    expect(logError).toHaveBeenCalled();
    expect(fake.tabs.move).not.toHaveBeenCalled();
  });

  it('tells the user and logs when a tab is already gone', async () => {
    const { fake, mover } = setup();
    fake.vanish(2);
    await mover.moveToNewWindow();
    expect(window.alert).toHaveBeenCalledTimes(1);
    expect(logError).toHaveBeenCalled();
  });
});

describe('DropHandler: dropping a tab or group', () => {
  /** Chrome's strip is tab 1, tab 2 (in group 5), tab 3 at indexes 0 to 2; the list shows the same, and a test moves rows. */
  function setup() {
    const fake = installFakeChrome([
      { id: 1, index: 0 },
      { id: 2, index: 1, groupId: 5 },
      { id: 3, index: 2 },
    ]);
    fake.addGroup({ id: 5 });
    const container = loadPageDom();
    container.innerHTML =
      '<div class="data-container" data-tab-id="1"></div>' +
      '<div class="tab-group-container" data-group-id="5"><div class="tab-group-content">' +
      '<div class="data-container" data-tab-id="2"></div></div></div>' +
      '<div class="data-container" data-tab-id="3"></div>';
    const dragState = {
      draggedElement: null,
      isGroupDrag: false,
    };
    const handler = new DropHandler(
      container,
      new GroupManager(container, {}, DEFAULT_OPTIONS),
      dragState,
      { removePlaceholder: jest.fn() } as never,
      jest.fn(),
    );
    const reconcile = jest.fn();
    handler.setReconcile(reconcile);
    const tabLine = (id: number) => container.querySelector(`[data-tab-id="${id}"]`) as HTMLElement;
    const content = container.querySelector('.tab-group-content') as HTMLElement;
    const groupLine = container.querySelector('.tab-group-container') as HTMLElement;
    /** Drops `el` into `target` right before `before` (the end when null), the way a drop does. */
    const drop = (el: HTMLElement, target: HTMLElement, before: Node | null = null) =>
      dropRow(handler, dragState, el, target, before);
    return { fake, handler, dragState, container, tabLine, content, groupLine, reconcile, drop };
  }

  it('moves the dropped tab to the index of the tab it was dropped after, and expects its echo, for that tab only, for 500 ms', async () => {
    jest.useFakeTimers();
    const { fake, handler, container, tabLine, drop } = setup();
    drop(tabLine(1), container); // after tab 3
    await flushPromises();
    expect(fake.tabs.move).toHaveBeenCalledWith(1, { index: 2 });
    expect(handler.consumeExpectedMove(2, 2)).toBe(false);
    await jest.advanceTimersByTimeAsync(500);
    expect(handler.consumeExpectedMove(1, 2)).toBe(false);
  });

  it('counts a row that Chrome no longer has for nothing: the index is that of the tab it was dropped after', async () => {
    const { fake, container, tabLine, reconcile, drop } = setup();
    fake.state.tabs.delete(3); // closed; its row is still in the list
    fake.state.tabs.get(1)!.index = 0;
    drop(tabLine(1), container, tabLine(3)); // between the group and the closed tab 3: after tab 2
    await flushPromises();
    expect(fake.tabs.move).toHaveBeenCalledWith(1, { index: 1 });
    expect(reconcile).not.toHaveBeenCalled();
  });

  it('still groups a tab dropped into a group at the index it already had (nothing to move or to expect)', async () => {
    jest.useFakeTimers();
    const { fake, handler, content, tabLine, reconcile, drop } = setup();
    drop(tabLine(1), content, tabLine(2)); // still the first line of the list
    await flushPromises();
    expect(fake.tabs.move).not.toHaveBeenCalled();
    expect(handler.consumeExpectedMove(1, 0)).toBe(false);
    expect(fake.tabs.group).toHaveBeenCalledWith({ tabIds: [1], groupId: 5 });
    expect(reconcile).not.toHaveBeenCalled();
  });

  it('groups a tab dropped into a group content', async () => {
    jest.useFakeTimers();
    const { fake, content, tabLine, drop } = setup();
    drop(tabLine(1), content);
    await jest.advanceTimersByTimeAsync(600);
    expect(fake.tabs.group).toHaveBeenCalledWith({ tabIds: [1], groupId: 5 });
  });

  it('ungroups a tab dropped out of its group', async () => {
    const { fake, container, tabLine, drop } = setup();
    drop(tabLine(2), container); // after tab 3
    await flushPromises();
    expect(fake.tabs.move).toHaveBeenCalledWith(2, { index: 2 });
    expect(fake.tabs.ungroup).toHaveBeenCalledWith(2);
  });

  it('reads the tab again before a group call and leaves a tab alone that was put in another group meanwhile (finding 13)', async () => {
    const { fake, container, tabLine, reconcile, drop } = setup();
    fake.addGroup({ id: 6 });
    (fake.tabs.move as jest.Mock).mockImplementationOnce(async (id: number, props: { index: number }) => {
      const moved = JSON.parse(JSON.stringify(fake.state.tabs.get(id)));
      fake.state.tabs.get(id)!.groupId = 6; // somebody else, while the answer is on its way
      fake.state.tabs.get(id)!.index = props.index;
      return { ...moved, index: props.index };
    });
    drop(tabLine(2), container);
    await flushPromises();
    expect(fake.tabs.ungroup).not.toHaveBeenCalled();
    expect(reconcile).toHaveBeenCalledTimes(1);
  });

  it('reads again before a group call that no move came before, and leaves a tab alone that was regrouped since the first read', async () => {
    const { fake, content, tabLine, reconcile, drop } = setup();
    fake.addGroup({ id: 6 });
    const read = (fake.tabs.query as jest.Mock).getMockImplementation()!;
    (fake.tabs.query as jest.Mock).mockImplementationOnce(async (info: chrome.tabs.QueryInfo) => {
      const tabs: unknown = JSON.parse(JSON.stringify(await read(info)));
      fake.state.tabs.get(1)!.groupId = 6; // somebody else, while the answer is on its way
      return tabs;
    });
    drop(tabLine(1), content, tabLine(2)); // at the index it already has: only the group would change
    await flushPromises();
    expect(fake.tabs.move).not.toHaveBeenCalled();
    expect(fake.tabs.group).not.toHaveBeenCalled();
    expect(reconcile).toHaveBeenCalledTimes(1);
  });

  it('does not read the tab again when its group does not change', async () => {
    const { fake, container, tabLine, drop } = setup();
    drop(tabLine(1), container);
    await flushPromises();
    expect(fake.tabs.query).toHaveBeenCalledTimes(1); // the drop's one read of the strip, no second one for a group change that is not needed
    expect(fake.tabs.get).not.toHaveBeenCalled();
  });

  it('expects no echo and asks for a re-render when the move fails (N2)', async () => {
    jest.useFakeTimers();
    const { fake, handler, container, tabLine, reconcile, drop } = setup();
    (fake.tabs.move as jest.Mock).mockRejectedValueOnce(new Error('Tabs cannot be edited right now.'));
    drop(tabLine(1), container);
    await flushPromises();
    expect(handler.consumeExpectedMove(1, 2)).toBe(false);
    expect(reconcile).toHaveBeenCalledTimes(1);
    expect(logError).toHaveBeenCalledWith('DropHandler', expect.any(String), expect.any(Error));
  });

  it('asks for a re-render when Chrome put the tab at another index than the list shows, not when it did not', async () => {
    jest.useFakeTimers();
    const { fake, container, tabLine, reconcile, drop } = setup();
    drop(tabLine(1), container); // the fake moves it where asked
    await flushPromises();
    expect(reconcile).not.toHaveBeenCalled();
    // A tab dropped before a pinned one: Chrome keeps it after the pinned tabs (release review of 2.0.4), here at 2.
    (fake.tabs.move as jest.Mock).mockResolvedValueOnce({ id: 1, index: 2, groupId: -1 });
    drop(tabLine(1), container, container.firstChild);
    await flushPromises();
    expect(reconcile).toHaveBeenCalledTimes(1);
  });

  it('sends nothing and asks for a re-render when the tab is already gone', async () => {
    jest.useFakeTimers();
    const { fake, handler, container, tabLine, reconcile, drop } = setup();
    fake.vanish(1);
    drop(tabLine(1), container);
    await flushPromises();
    expect(fake.tabs.move).not.toHaveBeenCalled();
    expect(handler.consumeExpectedMove(1, 2)).toBe(false);
    expect(reconcile).toHaveBeenCalledTimes(1);
    expect(logInfo).toHaveBeenCalledWith('DropHandler', expect.stringContaining('cancelled'));
  });

  it('sends nothing and asks for a re-render when the tab is in another window', async () => {
    const { fake, container, tabLine, reconcile, drop } = setup();
    fake.state.tabs.get(1)!.windowId = 2;
    drop(tabLine(1), container);
    await flushPromises();
    expect(fake.tabs.move).not.toHaveBeenCalled();
    expect(reconcile).toHaveBeenCalledTimes(1);
  });

  it('moves a dropped group and expects the group and each of its tabs back once; a failed move forgets them', async () => {
    const { fake, handler, dragState, container, groupLine, tabLine, reconcile, drop } = setup();
    dragState.isGroupDrag = true;
    drop(groupLine, container); // after tab 3
    await flushPromises();
    expect(fake.tabGroups.move).toHaveBeenCalledWith(5, { index: 2 });
    expect(handler.consumeExpectedMove(2, 2)).toBe(true);
    expect(handler.consumeExpectedMove(2, 2)).toBe(false);
    expect(handler.consumeExpectedGroupMove(5)).toBe(true);
    expect(handler.consumeExpectedGroupMove(5)).toBe(false);

    (fake.tabGroups.move as jest.Mock).mockRejectedValueOnce(new Error('No group with id: 5.'));
    drop(groupLine, container, container.firstChild);
    await flushPromises();
    expect(handler.consumeExpectedMove(2, 0)).toBe(false);
    expect(handler.consumeExpectedGroupMove(5)).toBe(false);
    expect(reconcile).toHaveBeenCalledTimes(1);
    expect(logError).toHaveBeenCalledWith('DropHandler', expect.stringContaining('5'), expect.any(Error));
    expect(tabLine(2)).not.toBeNull();
  });

  it('a group dropped where it already is in Chrome sends nothing and expects nothing (finding 7)', async () => {
    jest.useFakeTimers();
    const { fake, handler, dragState, container, groupLine, tabLine, drop } = setup();
    dragState.isGroupDrag = true;
    drop(groupLine, container, tabLine(3));
    await flushPromises();
    expect(fake.tabGroups.move).not.toHaveBeenCalled();
    expect(handler.consumeExpectedMove(2, 1)).toBe(false);
    expect(handler.consumeExpectedGroupMove(5)).toBe(false);
  });

  it('a group with a tab that is not in it any more is not moved', async () => {
    const { fake, dragState, container, groupLine, reconcile, drop } = setup();
    dragState.isGroupDrag = true;
    fake.state.tabs.get(2)!.groupId = -1;
    drop(groupLine, container);
    await flushPromises();
    expect(fake.tabGroups.move).not.toHaveBeenCalled();
    expect(reconcile).toHaveBeenCalledTimes(1);
  });

  it('a dragged row without an id sends nothing', async () => {
    const { fake, container, tabLine, reconcile, drop } = setup();
    const line = tabLine(1);
    delete line.dataset['tabId'];
    drop(line, container);
    await flushPromises();
    expect(fake.tabs.query).not.toHaveBeenCalled();
    expect(reconcile).not.toHaveBeenCalled();
  });
  it('starts the read of a second drop only when the first one has finished (R4)', async () => {
    const { fake, container, tabLine, drop } = setup();
    const gate = deferred();
    const real = (fake.tabs.move as jest.Mock).getMockImplementation()!;
    (fake.tabs.move as jest.Mock).mockImplementationOnce(async (...args: unknown[]) => {
      await gate.promise;
      return real(...args);
    });
    drop(tabLine(1), container); // to the end: tabs.move(1, 2), held
    drop(tabLine(3), container, container.firstChild); // to the top
    await flushPromises();
    expect(fake.tabs.query).toHaveBeenCalledTimes(1); // only the first drop has read the strip
    expect(fake.tabs.move).toHaveBeenCalledTimes(1);
    gate.resolve();
    await flushPromises();
    expect(fake.tabs.query).toHaveBeenCalledTimes(2);
    expect(fake.tabs.move).toHaveBeenLastCalledWith(3, { index: 0 });
  });

  it('a drop that fails does not stop the next one from being decided (R4)', async () => {
    const { fake, container, tabLine, drop, reconcile } = setup();
    (fake.tabs.move as jest.Mock).mockRejectedValueOnce(new Error('Tabs cannot be edited right now.'));
    drop(tabLine(1), container);
    drop(tabLine(3), container, container.firstChild);
    await flushPromises();
    expect(fake.tabs.query).toHaveBeenCalledTimes(2); // the second drop read the strip after the first one failed
    expect(reconcile).toHaveBeenCalled();
  });

  it('a move that Chrome puts at another index than asked: no group change, and its echo entry is given up (R5b)', async () => {
    jest.useFakeTimers();
    const { fake, handler, container, tabLine, drop, reconcile } = setup();
    (fake.tabs.move as jest.Mock).mockResolvedValueOnce({ id: 2, index: 1, groupId: 5 }); // asked for 2
    drop(tabLine(2), container); // out of group 5, to the end
    await flushPromises();
    expect(fake.tabs.ungroup).not.toHaveBeenCalled();
    expect(reconcile).toHaveBeenCalledTimes(1);
    expect(handler.consumeExpectedMove(2, 2)).toBe(false); // a real later move of tab 2 to index 2 is somebody else's
    expect(jest.getTimerCount()).toBe(0);
  });

  it('reads the list again when the dropped row is out of the document at the end of the drop (R5a)', async () => {
    const { fake, container, tabLine, drop, reconcile } = setup();
    const gate = deferred();
    const real = (fake.tabs.query as jest.Mock).getMockImplementation()!;
    (fake.tabs.query as jest.Mock).mockImplementationOnce(async (...args: unknown[]) => {
      await gate.promise;
      return real(...args);
    });
    drop(tabLine(1), container);
    container.innerHTML = ''; // a render has emptied the list, the row is gone with it
    gate.resolve();
    await flushPromises();
    expect(fake.tabs.move).toHaveBeenCalledWith(1, { index: 2 }); // the drop itself goes through
    expect(reconcile).toHaveBeenCalledTimes(1);
  });

  describe('a pinned tab dropped behind hidden rows (R6)', () => {
    /** Tabs 1 and 2 pinned, hidden rows after them as given, then tab 4; the box is right before tab 4. */
    function hidden(rows: Array<{ id: number; pinned: boolean }>) {
      const fake = installFakeChrome([
        { id: 1, pinned: true },
        ...rows.map((r) => ({ id: r.id, pinned: r.pinned })),
        { id: 4 },
      ]);
      const container = loadPageDom();
      container.innerHTML =
        '<div class="data-container" data-tab-id="1" data-pinned="true"></div>' +
        rows
          .map((r) => `<div class="data-container hidden" data-tab-id="${r.id}" data-pinned="${r.pinned}"></div>`)
          .join('') +
        '<div class="data-container" data-tab-id="4" data-pinned="false"></div>';
      const dragState = { draggedElement: null, isGroupDrag: false };
      const handler = new DropHandler(
        container,
        new GroupManager(container, {}, DEFAULT_OPTIONS),
        dragState,
        { removePlaceholder: jest.fn() } as never,
        jest.fn(),
      );
      handler.setReconcile(jest.fn());
      const order = () =>
        [...container.querySelectorAll('.data-container')].map((r) => Number((r as HTMLElement).dataset['tabId']));
      return {
        fake,
        container,
        order,
        drop: () =>
          dropRow(
            handler,
            dragState,
            container.firstElementChild as HTMLElement,
            container,
            container.lastElementChild,
          ),
      };
    }

    it('goes before the first hidden row that is not pinned', async () => {
      const { fake, order, drop } = hidden([
        { id: 2, pinned: true },
        { id: 3, pinned: false },
      ]);
      drop();
      await flushPromises();
      expect(order()).toEqual([2, 1, 3, 4]); // before the hidden loose row 3, after the hidden pinned row 2
      expect(fake.tabs.move).toHaveBeenCalledWith(1, { index: 1 });
    });

    it('goes before the farthest hidden row that is not pinned, past several loose ones', async () => {
      // 1 and 2 pinned, then 3 and 5 loose and hidden, then 4: the tab is put before 3, not before the nearest row, 5.
      const { fake, order, drop } = hidden([
        { id: 2, pinned: true },
        { id: 3, pinned: false },
        { id: 5, pinned: false },
      ]);
      drop();
      await flushPromises();
      expect(order()).toEqual([2, 1, 3, 5, 4]);
      expect(fake.tabs.move).toHaveBeenCalledWith(1, { index: 1 });
    });

    it('stays where the box is when every hidden row is pinned', async () => {
      const { fake, order, drop } = hidden([
        { id: 2, pinned: true },
        { id: 3, pinned: true },
      ]);
      drop();
      await flushPromises();
      expect(order()).toEqual([2, 3, 1, 4]);
      expect(fake.tabs.move).toHaveBeenCalledWith(1, { index: 2 });
    });
  });
});

describe('GroupManager reads its Chrome group with a promise', () => {
  async function setup(sync: boolean) {
    const page = buildPage({ tabs: [{ id: 1, groupId: 5 }], options: { sync_group_folding: sync } });
    page.fake.addGroup({ id: 5, title: 'Reading', collapsed: true });
    await renderList(page);
    await flushPromises();
    return page;
  }
  const title = (c: HTMLElement) => c.querySelector('.tab-group-header-title')!.textContent;

  it('shows the Chrome group title', async () => {
    const page = await setup(false);
    expect(title(page.container)).toBe('Reading');
  });

  it('follows Chrome fold state when sync_group_folding is on', async () => {
    const page = await setup(true);
    expect(page.container.querySelector('.tab-group-container')!.classList.contains('collapsed')).toBe(true);
  });

  it('survives a group that is gone when the second lookup runs (sync_group_folding)', async () => {
    const page = buildPage({ tabs: [{ id: 1, groupId: 5 }], options: { sync_group_folding: true } });
    page.fake.addGroup({ id: 5, title: 'Reading' });
    (page.fake.tabGroups.get as jest.Mock).mockRejectedValue(new Error('No group with id: 5.'));
    await renderList(page);
    await flushPromises();
    expect(page.container.querySelectorAll('.tab-group-container')).toHaveLength(1);
    expect(logError).toHaveBeenCalledWith('GroupManager', expect.any(String), expect.any(Error));
  });
});

describe('UIManager integrity check (debug button)', () => {
  it('reads the tabs with a promise and marks the footer green when the DOM matches', async () => {
    const page = buildPage({ tabs: [{ id: 1 }, { id: 2 }] });
    document.body.insertAdjacentHTML('beforeend', '<span id="footer-check"></span>');
    await renderList(page);
    const ui = new UIManager(DEFAULT_OPTIONS, page.feed);
    ui.setupUI(page.container, page.tabManager);

    (ui as unknown as { checkIntegrity(): void }).checkIntegrity();
    await flushPromises();

    expect((document.getElementById('footer-check') as HTMLElement).style.color).toBe('green');
  });
});
