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
  function setup() {
    const fake = installFakeChrome([{ id: 1 }, { id: 2 }]);
    fake.addGroup({ id: 5 });
    const container = loadPageDom();
    container.innerHTML =
      '<div class="data-container" data-tab-id="1"></div>' +
      '<div class="tab-group-container" data-group-id="5"><div class="tab-group-content">' +
      '<div class="data-container" data-tab-id="2"></div></div></div>';
    const dragState = {
      draggedElement: null,
      isGroupDrag: false,
      tabIdsInMove: [] as number[],
      lastHoveredGroup: null,
    };
    const handler = new DropHandler(
      container,
      new GroupManager(container, {}, DEFAULT_OPTIONS),
      dragState,
      { removePlaceholder: jest.fn() } as never,
      jest.fn(),
    );
    const tabLine = (id: number) => container.querySelector(`[data-tab-id="${id}"]`) as HTMLElement;
    return { fake, handler, dragState, container, tabLine };
  }

  it('moves the dropped tab and expects its onMoved echo, for that tab only, for 500 ms', async () => {
    jest.useFakeTimers();
    const { fake, handler, container, tabLine } = setup();
    handler.handleDropLogic(tabLine(1), container);
    await flushPromises();
    expect(fake.tabs.move).toHaveBeenCalledWith(1, { index: 0 });
    expect(handler.consumeExpectedMove(2, 0)).toBe(false);
    await jest.advanceTimersByTimeAsync(500);
    expect(handler.consumeExpectedMove(1, 0)).toBe(false);
  });

  it('still groups a tab dropped into a group at the index it already had (no move to expect)', async () => {
    jest.useFakeTimers();
    const { fake, handler, container, tabLine } = setup();
    tabLine(1).dataset['tabIndex'] = '0';
    const content = container.querySelector('.tab-group-content') as HTMLElement;
    content.insertBefore(tabLine(1), tabLine(2)); // still the first line of the list
    handler.handleDropLogic(tabLine(1), content);
    await flushPromises();
    expect(handler.consumeExpectedMove(1, 0)).toBe(false); // nothing was armed (the 500 ms have not passed)
    expect(fake.tabs.group).toHaveBeenCalledWith({ tabIds: [1], groupId: 5 });
  });

  it('groups a tab dropped into a group content', async () => {
    jest.useFakeTimers();
    const { fake, handler, container, tabLine } = setup();
    const content = container.querySelector('.tab-group-content') as HTMLElement;
    content.appendChild(tabLine(1));
    handler.handleDropLogic(tabLine(1), content);
    await jest.advanceTimersByTimeAsync(600);
    expect(fake.tabs.group).toHaveBeenCalledWith({ tabIds: [1], groupId: 5 });
  });

  it('expects no echo and asks for a re-render when the move fails (N2)', async () => {
    jest.useFakeTimers();
    const { fake, handler, container, tabLine } = setup();
    const reconcile = jest.fn();
    handler.setReconcile(reconcile);
    (fake.tabs.move as jest.Mock).mockRejectedValueOnce(new Error('Tabs cannot be edited right now.'));
    handler.handleDropLogic(tabLine(1), container);
    await flushPromises();
    expect(handler.consumeExpectedMove(1, 0)).toBe(false);
    expect(reconcile).toHaveBeenCalledTimes(1);
    expect(logError).toHaveBeenCalledWith('DropHandler', expect.any(String), expect.any(Error));
  });

  it('asks for a re-render when Chrome put the tab at another index than the list shows, not when it did not', async () => {
    jest.useFakeTimers();
    const { fake, handler, container, tabLine } = setup();
    const reconcile = jest.fn();
    handler.setReconcile(reconcile);
    handler.handleDropLogic(tabLine(1), container); // the fake moves it where asked
    await flushPromises();
    expect(reconcile).not.toHaveBeenCalled();
    // A tab dropped before a pinned one: Chrome keeps it after the pinned tabs (release review of 2.0.4), here at 2.
    (fake.tabs.move as jest.Mock).mockResolvedValueOnce({ id: 1, index: 2, groupId: -1 });
    handler.handleDropLogic(tabLine(1), container);
    await flushPromises();
    expect(reconcile).toHaveBeenCalledTimes(1);
  });

  it('expects no echo and asks for a re-render when the tab is already gone', async () => {
    jest.useFakeTimers();
    const { fake, handler, container, tabLine } = setup();
    const reconcile = jest.fn();
    handler.setReconcile(reconcile);
    fake.vanish(1);
    handler.handleDropLogic(tabLine(1), container);
    await flushPromises();
    expect(handler.consumeExpectedMove(1, 0)).toBe(false);
    expect(reconcile).toHaveBeenCalledTimes(1);
    expect(logError).toHaveBeenCalled();
  });

  it('moves a dropped group; a failed move clears the tabs it was waiting for', async () => {
    const { fake, handler, dragState, container } = setup();
    dragState.isGroupDrag = true;
    const group = container.querySelector('.tab-group-container') as HTMLElement;
    handler.handleDropLogic(group, container);
    await flushPromises();
    expect(fake.tabGroups.move).toHaveBeenCalledWith(5, { index: 1 });
    expect(dragState.tabIdsInMove).toEqual([2]);

    (fake.tabGroups.move as jest.Mock).mockRejectedValueOnce(new Error('No group with id: 5.'));
    handler.handleDropLogic(group, container);
    await flushPromises();
    expect(dragState.tabIdsInMove).toEqual([]);
    expect(logError).toHaveBeenCalledWith('DropHandler', expect.any(String), expect.any(Error));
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
