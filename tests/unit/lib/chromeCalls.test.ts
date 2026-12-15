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
import { logError } from '../../../src/js/lib/logging';
import { buildPage, renderList } from '../../helpers/page';
import { installFakeChrome } from '../../helpers/fakeChrome';
import { loadPageDom } from '../../helpers/dom';
import { flushPromises } from '../../helpers/deferred';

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
      lastHoveredGroup: null,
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
    return { fake, handler, dragState, container, tabLine, content, groupLine, reconcile };
  }

  it('moves the dropped tab to the index of the tab it was dropped after, and expects its echo, for that tab only, for 500 ms', async () => {
    jest.useFakeTimers();
    const { fake, handler, container, tabLine } = setup();
    container.append(tabLine(1)); // after tab 3
    handler.handleDropLogic(tabLine(1), container);
    await flushPromises();
    expect(fake.tabs.move).toHaveBeenCalledWith(1, { index: 2 });
    expect(handler.consumeExpectedMove(2, 2)).toBe(false);
    await jest.advanceTimersByTimeAsync(500);
    expect(handler.consumeExpectedMove(1, 2)).toBe(false);
  });

  it('counts a row that Chrome no longer has for nothing: the index is that of the tab it was dropped after', async () => {
    const { fake, handler, container, tabLine, reconcile } = setup();
    fake.state.tabs.delete(3); // closed; its row is still in the list
    fake.state.tabs.get(1)!.index = 0;
    container.insertBefore(tabLine(1), tabLine(3)); // between the group and the closed tab 3: after tab 2
    handler.handleDropLogic(tabLine(1), container);
    await flushPromises();
    expect(fake.tabs.move).toHaveBeenCalledWith(1, { index: 1 });
    expect(reconcile).not.toHaveBeenCalled();
  });

  it('still groups a tab dropped into a group at the index it already had (nothing to move or to expect)', async () => {
    jest.useFakeTimers();
    const { fake, handler, content, tabLine, reconcile } = setup();
    content.insertBefore(tabLine(1), tabLine(2)); // still the first line of the list
    handler.handleDropLogic(tabLine(1), content);
    await flushPromises();
    expect(fake.tabs.move).not.toHaveBeenCalled();
    expect(handler.consumeExpectedMove(1, 0)).toBe(false);
    expect(fake.tabs.group).toHaveBeenCalledWith({ tabIds: [1], groupId: 5 });
    expect(reconcile).not.toHaveBeenCalled();
  });

  it('groups a tab dropped into a group content', async () => {
    jest.useFakeTimers();
    const { fake, handler, content, tabLine } = setup();
    content.appendChild(tabLine(1));
    handler.handleDropLogic(tabLine(1), content);
    await jest.advanceTimersByTimeAsync(600);
    expect(fake.tabs.group).toHaveBeenCalledWith({ tabIds: [1], groupId: 5 });
  });

  it('ungroups a tab dropped out of its group', async () => {
    const { fake, handler, container, tabLine } = setup();
    container.append(tabLine(2)); // after tab 3
    handler.handleDropLogic(tabLine(2), container);
    await flushPromises();
    expect(fake.tabs.move).toHaveBeenCalledWith(2, { index: 2 });
    expect(fake.tabs.ungroup).toHaveBeenCalledWith(2);
  });

  it('reads the tab again before a group call and leaves a tab alone that was put in another group meanwhile (finding 13)', async () => {
    const { fake, handler, container, tabLine, reconcile } = setup();
    fake.addGroup({ id: 6 });
    (fake.tabs.move as jest.Mock).mockImplementationOnce(async (id: number, props: { index: number }) => {
      const moved = JSON.parse(JSON.stringify(fake.state.tabs.get(id)));
      fake.state.tabs.get(id)!.groupId = 6; // somebody else, while the answer is on its way
      fake.state.tabs.get(id)!.index = props.index;
      return { ...moved, index: props.index };
    });
    container.append(tabLine(2));
    handler.handleDropLogic(tabLine(2), container);
    await flushPromises();
    expect(fake.tabs.ungroup).not.toHaveBeenCalled();
    expect(reconcile).toHaveBeenCalledTimes(1);
  });

  it('does not read the tab again when its group does not change', async () => {
    const { fake, handler, container, tabLine } = setup();
    container.append(tabLine(1));
    handler.handleDropLogic(tabLine(1), container);
    await flushPromises();
    expect(fake.tabs.get).toHaveBeenCalledTimes(2); // the source and the tab before it (the end of the list has no next), no third
  });

  it('expects no echo and asks for a re-render when the move fails (N2)', async () => {
    jest.useFakeTimers();
    const { fake, handler, container, tabLine, reconcile } = setup();
    (fake.tabs.move as jest.Mock).mockRejectedValueOnce(new Error('Tabs cannot be edited right now.'));
    container.append(tabLine(1));
    handler.handleDropLogic(tabLine(1), container);
    await flushPromises();
    expect(handler.consumeExpectedMove(1, 2)).toBe(false);
    expect(reconcile).toHaveBeenCalledTimes(1);
    expect(logError).toHaveBeenCalledWith('DropHandler', expect.any(String), expect.any(Error));
  });

  it('asks for a re-render when Chrome put the tab at another index than the list shows, not when it did not', async () => {
    jest.useFakeTimers();
    const { fake, handler, container, tabLine, reconcile } = setup();
    container.append(tabLine(1));
    handler.handleDropLogic(tabLine(1), container); // the fake moves it where asked
    await flushPromises();
    expect(reconcile).not.toHaveBeenCalled();
    // A tab dropped before a pinned one: Chrome keeps it after the pinned tabs (release review of 2.0.4), here at 2.
    (fake.tabs.move as jest.Mock).mockResolvedValueOnce({ id: 1, index: 2, groupId: -1 });
    container.prepend(tabLine(1));
    handler.handleDropLogic(tabLine(1), container);
    await flushPromises();
    expect(reconcile).toHaveBeenCalledTimes(1);
  });

  it('sends nothing and asks for a re-render when the tab is already gone', async () => {
    jest.useFakeTimers();
    const { fake, handler, container, tabLine, reconcile } = setup();
    fake.vanish(1);
    container.append(tabLine(1));
    handler.handleDropLogic(tabLine(1), container);
    await flushPromises();
    expect(fake.tabs.move).not.toHaveBeenCalled();
    expect(handler.consumeExpectedMove(1, 2)).toBe(false);
    expect(reconcile).toHaveBeenCalledTimes(1);
    expect(logError).toHaveBeenCalledWith('DropTarget', expect.any(String), expect.any(Error));
  });

  it('sends nothing and asks for a re-render when the tab is in another window', async () => {
    const { fake, handler, container, tabLine, reconcile } = setup();
    fake.state.tabs.get(1)!.windowId = 2;
    container.append(tabLine(1));
    handler.handleDropLogic(tabLine(1), container);
    await flushPromises();
    expect(fake.tabs.move).not.toHaveBeenCalled();
    expect(reconcile).toHaveBeenCalledTimes(1);
  });

  it('moves a dropped group and expects the group and each of its tabs back once; a failed move forgets them', async () => {
    const { fake, handler, dragState, container, groupLine, tabLine, reconcile } = setup();
    dragState.isGroupDrag = true;
    container.append(groupLine); // after tab 3
    handler.handleDropLogic(groupLine, container);
    await flushPromises();
    expect(fake.tabGroups.move).toHaveBeenCalledWith(5, { index: 2 });
    expect(handler.consumeExpectedMove(2, 2)).toBe(true);
    expect(handler.consumeExpectedMove(2, 2)).toBe(false);
    expect(handler.consumeExpectedGroupMove(5)).toBe(true);
    expect(handler.consumeExpectedGroupMove(5)).toBe(false);

    (fake.tabGroups.move as jest.Mock).mockRejectedValueOnce(new Error('No group with id: 5.'));
    container.prepend(groupLine);
    handler.handleDropLogic(groupLine, container);
    await flushPromises();
    expect(handler.consumeExpectedMove(2, 0)).toBe(false);
    expect(handler.consumeExpectedGroupMove(5)).toBe(false);
    expect(reconcile).toHaveBeenCalledTimes(1);
    expect(logError).toHaveBeenCalledWith('DropHandler', expect.stringContaining('5'), expect.any(Error));
    expect(tabLine(2)).not.toBeNull();
  });

  it('a group dropped where it already is in Chrome sends nothing and expects nothing (finding 7)', async () => {
    jest.useFakeTimers();
    const { fake, handler, dragState, container, groupLine } = setup();
    dragState.isGroupDrag = true;
    handler.handleDropLogic(groupLine, container);
    await flushPromises();
    expect(fake.tabGroups.move).not.toHaveBeenCalled();
    expect(handler.consumeExpectedMove(2, 1)).toBe(false);
    expect(handler.consumeExpectedGroupMove(5)).toBe(false);
  });

  it('a group with a tab that is not in it any more is not moved', async () => {
    const { fake, handler, dragState, container, groupLine, reconcile } = setup();
    dragState.isGroupDrag = true;
    fake.state.tabs.get(2)!.groupId = -1;
    container.append(groupLine);
    handler.handleDropLogic(groupLine, container);
    await flushPromises();
    expect(fake.tabGroups.move).not.toHaveBeenCalled();
    expect(reconcile).toHaveBeenCalledTimes(1);
  });

  it('a dragged row without an id sends nothing', async () => {
    const { fake, handler, container, tabLine, reconcile } = setup();
    const line = tabLine(1);
    delete line.dataset['tabId'];
    container.append(line);
    handler.handleDropLogic(line, container);
    await flushPromises();
    expect(fake.windows.getCurrent).not.toHaveBeenCalled();
    expect(reconcile).not.toHaveBeenCalled();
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
