/**
 * Every `chrome.tabs` event handler and every `chrome.tabGroups` event handler through the real listeners
 * (docs/milestones/M3.md item 12): the normal case, an event of another window, and "the tab or group is already
 * gone". Events are fired by the test in the order it wants; the fake rejects like Chrome for a missing tab or group.
 */
import { buildPage, renderList } from '../../helpers/page';
import { flushPromises } from '../../helpers/deferred';
import { WINDOW_ID } from '../../helpers/fakeChrome';
import { logError } from '../../../src/js/lib/logging';

jest.mock('../../../src/js/lib/logging', () => jest.requireActual('../../helpers/loggingMock').loggingMock());
jest.mock('../../../src/js/lib/Favicons', () => jest.requireActual('../../helpers/faviconsMock').faviconsMock());

const OTHER_WINDOW = 99;

afterEach(() => jest.clearAllMocks());

/** Tabs 1, 2 (ungrouped) and 3, 4 (group 5), rendered. */
async function setup() {
  const page = buildPage({
    tabs: [{ id: 1 }, { id: 2 }, { id: 3, groupId: 5 }, { id: 4, groupId: 5 }],
  });
  page.fake.addGroup({ id: 5, title: 'Reading' });
  await renderList(page);
  await flushPromises();
  const line = (id: number) => page.container.querySelector<HTMLElement>(`.data-container[data-tab-id="${id}"]`);
  const ids = () => [...page.container.querySelectorAll<HTMLElement>('.data-container')].map((l) => l.dataset['tabId']);
  const fire = async (results: unknown[]) => {
    await Promise.all(results);
    await flushPromises();
  };
  return { ...page, line, ids, fire };
}

describe('tabs.onCreated', () => {
  it('adds a line for a new ungrouped tab, in tab order', async () => {
    const page = await setup();
    const tab = page.fake.addTab({ id: 6, index: 1 });
    page.fake.state.tabs.get(2)!.index = 2;
    await page.fire(page.fake.emit.tabCreated.emit(tab));
    expect(page.ids().indexOf('6')).toBeLessThan(page.ids().indexOf('2'));
    expect(page.tabManager.tabCount).toBe(5);
  });

  it('adds a line for a new tab of a group into that group', async () => {
    const page = await setup();
    const tab = page.fake.addTab({ id: 6, index: 4, groupId: 5 });
    await page.fire(page.fake.emit.tabCreated.emit(tab));
    expect(page.line(6)!.closest('.tab-group-container')?.getAttribute('data-group-id')).toBe('5');
  });

  it('ignores a tab of another window', async () => {
    const page = await setup();
    const tab = page.fake.addTab({ id: 6, windowId: OTHER_WINDOW });
    await page.fire(page.fake.emit.tabCreated.emit(tab));
    expect(page.line(6)).toBeNull();
  });

  it('removes the line again when the tab is already gone after the build', async () => {
    const page = await setup();
    const tab = page.fake.addTab({ id: 6 });
    page.fake.vanish(6);
    await page.fire(page.fake.emit.tabCreated.emit(tab));
    expect(page.line(6)).toBeNull();
    expect(page.tabManager.tabCount).toBe(4);
  });
});

describe('tabs.onUpdated', () => {
  it('shows the new title and marks the line as loading, then done', async () => {
    const page = await setup();
    const tab = { ...page.fake.state.tabs.get(1)!, title: 'Changed' };
    await page.fire(page.fake.emit.tabUpdated.emit(1, { title: 'Changed', status: 'loading' }, tab));
    expect(page.line(1)!.querySelector('.text-container-title')!.textContent).toBe('Changed');
    expect(page.line(1)!.classList.contains('reload')).toBe(true);
    await page.fire(page.fake.emit.tabUpdated.emit(1, { status: 'complete' }, tab));
    expect(page.line(1)!.classList.contains('reload')).toBe(false);
  });

  it('moves a tab that joined a group into the group, and out again when ungrouped', async () => {
    const page = await setup();
    const joined = { ...page.fake.state.tabs.get(1)!, groupId: 5 };
    await page.fire(page.fake.emit.tabUpdated.emit(1, { groupId: 5 }, joined));
    expect(page.line(1)!.closest('.tab-group-container')).not.toBeNull();

    const left = { ...joined, groupId: -1 };
    await page.fire(page.fake.emit.tabUpdated.emit(1, { groupId: -1 }, left));
    expect(page.line(1)!.closest('.tab-group-container')).toBeNull();
  });

  it.each([
    ['first tab of the group', 3, 'before'],
    ['last tab of the group', 4, 'after'],
  ])('ungrouping the %s puts the line next to the group', async (_name, id, side) => {
    const page = await setup();
    const left = { ...page.fake.state.tabs.get(id)!, groupId: -1 };
    await page.fire(page.fake.emit.tabUpdated.emit(id, { groupId: -1 }, left));
    const group = page.container.querySelector('.tab-group-container')!;
    const line = page.line(id)!;
    expect(line.closest('.tab-group-container')).toBeNull();
    expect(side === 'before' ? line.nextElementSibling : line.previousElementSibling).toBe(group);
  });

  it('ungrouping a tab from the middle of a group puts its line in the list, after the group (scope addition)', async () => {
    const page = buildPage({ tabs: [{ id: 1, groupId: 5 }, { id: 2, groupId: 5 }, { id: 3, groupId: 5 }, { id: 4 }] });
    page.fake.addGroup({ id: 5 });
    await renderList(page);
    await flushPromises();
    // Chrome moves the ungrouped tab behind its former group: tabs 1, 3, 2, 4.
    const left = { ...page.fake.state.tabs.get(2)!, groupId: -1, index: 2 };
    await Promise.all(page.fake.emit.tabUpdated.emit(2, { groupId: -1 }, left));
    await flushPromises();
    const line = page.container.querySelector<HTMLElement>('[data-tab-id="2"]');
    expect(logError).not.toHaveBeenCalled();
    expect(line).not.toBeNull();
    expect(line!.parentElement).toBe(page.container);
    expect(line!.nextElementSibling).toBe(page.container.querySelector('[data-tab-id="4"]'));
  });

  it('ignores a tab of another window', async () => {
    const page = await setup();
    const tab = { ...page.fake.state.tabs.get(1)!, windowId: OTHER_WINDOW, title: 'Elsewhere' };
    await page.fire(page.fake.emit.tabUpdated.emit(1, { title: 'Elsewhere' }, tab));
    expect(page.line(1)!.querySelector('.text-container-title')!.textContent).toBe('Tab 1');
  });

  it('does nothing for a tab that has no line (already gone)', async () => {
    const page = await setup();
    const tab = { ...page.fake.state.tabs.get(1)!, id: 77 };
    await page.fire(page.fake.emit.tabUpdated.emit(77, { title: 'Ghost' }, tab));
    expect(page.line(77)).toBeNull();
    expect(logError).not.toHaveBeenCalled();
  });
});

describe('tabs.onRemoved', () => {
  it('removes the line and renumbers the rest', async () => {
    const page = await setup();
    await page.fire(page.fake.emit.tabRemoved.emit(2, { windowId: WINDOW_ID, isWindowClosing: false }));
    expect(page.line(2)).toBeNull();
    expect(page.tabManager.tabCount).toBe(3);
    expect(page.line(3)!.dataset['tabIndex']).toBe('1');
  });

  it('ignores a tab of another window', async () => {
    const page = await setup();
    await page.fire(page.fake.emit.tabRemoved.emit(2, { windowId: OTHER_WINDOW, isWindowClosing: false }));
    expect(page.line(2)).not.toBeNull();
  });

  it('is fine for a tab without a line (already removed)', async () => {
    const page = await setup();
    await page.fire(page.fake.emit.tabRemoved.emit(77, { windowId: WINDOW_ID, isWindowClosing: false }));
    expect(page.tabManager.tabCount).toBe(4);
    expect(logError).not.toHaveBeenCalled();
  });

  it('removing the same tab twice leaves the count right', async () => {
    const page = await setup();
    const info = { windowId: WINDOW_ID, isWindowClosing: false };
    await page.fire([...page.fake.emit.tabRemoved.emit(2, info), ...page.fake.emit.tabRemoved.emit(2, info)]);
    expect(page.tabManager.tabCount).toBe(3);
  });
});

describe('tabs.onMoved', () => {
  const moved = { windowId: WINDOW_ID, fromIndex: 0, toIndex: 2 };

  it('asks for a re-render', async () => {
    const page = await setup();
    await page.fire(page.fake.emit.tabMoved.emit(1, moved));
    expect(page.debounceRender).toHaveBeenCalledTimes(1);
  });

  it('ignores a tab of another window', async () => {
    const page = await setup();
    await page.fire(page.fake.emit.tabMoved.emit(1, { ...moved, windowId: OTHER_WINDOW }));
    expect(page.debounceRender).not.toHaveBeenCalled();
  });

  it('skips the move this page started itself (the echo ledger of the drop handler)', async () => {
    const page = await setup();
    const consume = jest.spyOn(page.dragDropManager, 'consumeExpectedMove').mockImplementation((id) => id === 3);
    await page.fire(page.fake.emit.tabMoved.emit(3, moved));
    expect(consume).toHaveBeenCalledWith(3, moved.toIndex);
    expect(page.debounceRender).not.toHaveBeenCalled();
    await page.fire(page.fake.emit.tabMoved.emit(1, moved));
    expect(page.debounceRender).toHaveBeenCalledTimes(1);
  });

  it('is fine for a tab that is already gone', async () => {
    const page = await setup();
    page.fake.vanish(1);
    await page.fire(page.fake.emit.tabMoved.emit(1, moved));
    expect(logError).not.toHaveBeenCalled();
  });
});

describe('tabs.onAttached and tabs.onDetached', () => {
  it('re-renders when a tab is attached to this window, not another', async () => {
    const page = await setup();
    await page.fire(page.fake.emit.tabAttached.emit(8, { newWindowId: OTHER_WINDOW, newPosition: 0 }));
    expect(page.debounceRender).not.toHaveBeenCalled();
    await page.fire(page.fake.emit.tabAttached.emit(8, { newWindowId: WINDOW_ID, newPosition: 0 }));
    expect(page.debounceRender).toHaveBeenCalledTimes(1);
  });

  it('removes the line of a detached tab, and ignores another window', async () => {
    const page = await setup();
    await page.fire(page.fake.emit.tabDetached.emit(2, { oldWindowId: OTHER_WINDOW, oldPosition: 1 }));
    expect(page.line(2)).not.toBeNull();
    await page.fire(page.fake.emit.tabDetached.emit(2, { oldWindowId: WINDOW_ID, oldPosition: 1 }));
    expect(page.line(2)).toBeNull();
    expect(page.tabManager.tabCount).toBe(3);
  });

  it('a tab detached twice or without a line leaves the count alone', async () => {
    const page = await setup();
    const info = { oldWindowId: WINDOW_ID, oldPosition: 1 };
    await page.fire([...page.fake.emit.tabDetached.emit(2, info), ...page.fake.emit.tabDetached.emit(2, info)]);
    expect(page.tabManager.tabCount).toBe(3);
  });
});

describe('tabs.onReplaced', () => {
  it('gives the line the new id and the new tab content', async () => {
    const page = await setup();
    page.fake.addTab({ id: 20, index: 1, title: 'Prerendered' });
    page.fake.vanish(2);
    page.fake.emit.tabReplaced.emit(20, 2);
    await flushPromises();
    expect(page.line(2)).toBeNull();
    expect(page.line(20)!.querySelector('.text-container-title')!.textContent).toBe('Prerendered');
  });

  it('logs and keeps the page working when the new tab is already gone', async () => {
    const page = await setup();
    page.fake.emit.tabReplaced.emit(20, 2);
    await flushPromises();
    expect(logError).toHaveBeenCalledWith('TabEventHandlers', expect.stringContaining('20'), expect.any(Error));
  });

  it('ignores a replaced tab that has no line', async () => {
    const page = await setup();
    page.fake.emit.tabReplaced.emit(20, 77);
    await flushPromises();
    expect(logError).not.toHaveBeenCalled();
  });
});

describe('tabGroups.onCreated', () => {
  it('remembers the group as expanded in this page only, writes nothing, and re-renders', async () => {
    const page = await setup();
    const save = chrome.storage.session.set as jest.Mock;
    save.mockClear();
    await page.fire(page.fake.emit.groupCreated.emit({ id: 9, windowId: WINDOW_ID } as chrome.tabGroups.TabGroup));
    expect(page.groupManager.groupStates[9]).toBe(false);
    expect(save).not.toHaveBeenCalled();
    expect(page.debounceRender).toHaveBeenCalledTimes(1);
  });

  it('keeps a known fold state, and ignores another window', async () => {
    const page = await setup();
    page.groupManager.groupStates[9] = true;
    await page.fire(page.fake.emit.groupCreated.emit({ id: 9, windowId: WINDOW_ID } as chrome.tabGroups.TabGroup));
    expect(page.groupManager.groupStates[9]).toBe(true);
    page.debounceRender.mockClear();
    await page.fire(page.fake.emit.groupCreated.emit({ id: 10, windowId: OTHER_WINDOW } as chrome.tabGroups.TabGroup));
    expect(page.groupManager.groupStates[10]).toBeUndefined();
    expect(page.debounceRender).not.toHaveBeenCalled();
  });
});

describe('tabGroups.onMoved', () => {
  const group = (windowId = WINDOW_ID) => ({ id: 5, windowId }) as chrome.tabGroups.TabGroup;

  it('re-renders for a move from outside', async () => {
    const page = await setup();
    await page.fire(page.fake.emit.groupMoved.emit(group()));
    expect(page.debounceRender).toHaveBeenCalledTimes(1);
  });

  it("skips the echo of this page's own group move (the ledger of the drop handler)", async () => {
    const page = await setup();
    const consume = jest.spyOn(page.dragDropManager, 'consumeExpectedGroupMove').mockReturnValueOnce(true);
    await page.fire(page.fake.emit.groupMoved.emit(group()));
    expect(consume).toHaveBeenCalledWith(5);
    expect(page.debounceRender).not.toHaveBeenCalled();
    await page.fire(page.fake.emit.groupMoved.emit(group())); // the entry is used up: the next one is somebody else's
    expect(page.debounceRender).toHaveBeenCalledTimes(1);
  });

  it('a move from outside during a group drag renders and leaves the drag as it is (finding 5)', async () => {
    const page = await setup();
    page.dragDropManager.dragState.isGroupDrag = true;
    await page.fire(page.fake.emit.groupMoved.emit(group()));
    expect(page.debounceRender).toHaveBeenCalledTimes(1);
    expect(page.dragDropManager.dragState.isGroupDrag).toBe(true);
  });

  it('ignores another window', async () => {
    const page = await setup();
    await page.fire(page.fake.emit.groupMoved.emit(group(OTHER_WINDOW)));
    expect(page.debounceRender).not.toHaveBeenCalled();
  });
});

describe('tabGroups.onUpdated', () => {
  const group = (props: Partial<chrome.tabGroups.TabGroup> = {}) =>
    ({
      id: 5,
      windowId: WINDOW_ID,
      color: 'red',
      title: 'Renamed',
      collapsed: false,
      ...props,
    }) as chrome.tabGroups.TabGroup;
  const title = (page: Awaited<ReturnType<typeof setup>>) =>
    page.container.querySelector('.tab-group-header-title')!.textContent;

  it('shows the new title, and "Group N" for an empty one', async () => {
    const page = await setup();
    await page.fire(page.fake.emit.groupUpdated.emit(group()));
    expect(title(page)).toBe('Renamed');
    await page.fire(page.fake.emit.groupUpdated.emit(group({ title: '' })));
    expect(title(page)).toBe('Group 5');
  });

  it("follows Chrome's fold state only with sync_group_folding", async () => {
    const page = await setup();
    const container = page.container.querySelector('.tab-group-container')!;
    await page.fire(page.fake.emit.groupUpdated.emit(group({ collapsed: true })));
    expect(container.classList.contains('collapsed')).toBe(false);

    const synced = buildPage({ tabs: [{ id: 3, groupId: 5 }], options: { sync_group_folding: true } });
    synced.fake.addGroup({ id: 5 });
    await renderList(synced);
    await flushPromises();
    await Promise.all(synced.fake.emit.groupUpdated.emit(group({ collapsed: true })));
    await flushPromises();
    expect(synced.container.querySelector('.tab-group-container')!.classList.contains('collapsed')).toBe(true);
  });

  it('does not undo a fold the user just made on this page, but follows a later change', async () => {
    const synced = buildPage({ tabs: [{ id: 3, groupId: 5 }], options: { sync_group_folding: true } });
    synced.fake.addGroup({ id: 5 });
    await renderList(synced);
    await flushPromises();
    const folded = () => synced.container.querySelector('.tab-group-container')!.classList.contains('collapsed');
    synced.container.querySelector<HTMLElement>('.tab-group-header')!.click();
    await flushPromises();
    expect(folded()).toBe(true);
    await Promise.all(synced.fake.emit.groupUpdated.emit(group({ collapsed: true })));
    await flushPromises();
    expect(folded()).toBe(true);
    await Promise.all(synced.fake.emit.groupUpdated.emit(group({ collapsed: false })));
    await flushPromises();
    expect(folded()).toBe(false);
  });

  it('ignores another window and a group without a container (already gone)', async () => {
    const page = await setup();
    await page.fire(page.fake.emit.groupUpdated.emit(group({ windowId: OTHER_WINDOW })));
    expect(title(page)).toBe('Reading');
    await page.fire(page.fake.emit.groupUpdated.emit(group({ id: 77 })));
    expect(logError).not.toHaveBeenCalled();
  });
});

describe('tabGroups.onRemoved', () => {
  it('re-renders and forgets the fold state (A10 is in EventListenerManager.test.ts)', async () => {
    const page = await setup();
    page.groupManager.groupStates[5] = true;
    await page.fire(page.fake.emit.groupRemoved.emit({ id: 5, windowId: WINDOW_ID } as chrome.tabGroups.TabGroup));
    expect(page.debounceRender).toHaveBeenCalledTimes(1);
  });

  it('takes out the box of a group that has no line left and does not render (round 7, F1)', async () => {
    const page = await setup();
    page.groupManager.groupStates[5] = true;
    page.line(3)!.remove();
    page.line(4)!.remove();
    const other = page.line(1)!;
    const box = page.container.querySelector<HTMLElement>('[data-group-id="5"]')!;
    await page.fire(page.fake.emit.groupRemoved.emit({ id: 5, windowId: WINDOW_ID } as chrome.tabGroups.TabGroup));
    expect(page.container.querySelector('[data-group-id="5"]')).toBeNull();
    expect(page.debounceRender).not.toHaveBeenCalled();
    expect(page.line(1)).toBe(other);
    expect(page.groupManager.groupStates[5]).toBeUndefined();
    // The map entry went with the box: a fold another page saves for the removed group touches no box.
    page.groupManager.applyStoredStates({ 5: false });
    page.groupManager.applyStoredStates({ 5: true });
    expect(box.classList.contains('collapsed')).toBe(false);
  });

  it('renders when the box still holds a line: the page may be behind Chrome (round 7, F1)', async () => {
    const page = await setup();
    page.line(3)!.remove();
    await page.fire(page.fake.emit.groupRemoved.emit({ id: 5, windowId: WINDOW_ID } as chrome.tabGroups.TabGroup));
    expect(page.container.querySelector('[data-group-id="5"]')).not.toBeNull();
    expect(page.debounceRender).toHaveBeenCalledTimes(1);
  });

  it('renders when the box holds only a hidden line: a hidden row is a row (release review, D)', async () => {
    const page = await setup();
    page.line(3)!.remove();
    page.line(4)!.classList.add('hidden');
    await page.fire(page.fake.emit.groupRemoved.emit({ id: 5, windowId: WINDOW_ID } as chrome.tabGroups.TabGroup));
    expect(page.container.querySelector('[data-group-id="5"]')).not.toBeNull();
    expect(page.line(4)).not.toBeNull();
    expect(page.debounceRender).toHaveBeenCalledTimes(1);
  });

  it('is fine for a group that was never known (already removed)', async () => {
    const page = await setup();
    await page.fire(page.fake.emit.groupRemoved.emit({ id: 77, windowId: WINDOW_ID } as chrome.tabGroups.TabGroup));
    expect(logError).not.toHaveBeenCalled();
    expect(page.debounceRender).toHaveBeenCalledTimes(1); // no box: the page may be behind Chrome, so it renders
  });
});

describe('a handler that throws is logged, not left unhandled', () => {
  it('logs when the current window cannot be read', async () => {
    const page = await setup();
    (chrome.windows.getCurrent as jest.Mock).mockRejectedValueOnce(new Error('No window with id: 1.'));
    await page.fire(page.fake.emit.tabMoved.emit(1, { windowId: WINDOW_ID, fromIndex: 0, toIndex: 1 }));
    expect(logError).toHaveBeenCalledWith('EventListenerManager', 'handleTabMoved failed', expect.any(Error));
  });
});
