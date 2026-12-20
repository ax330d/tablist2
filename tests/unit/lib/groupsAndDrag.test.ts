/**
 * Group fold, keyboard and mouse moves, grouping and ungrouping (docs/milestones/M3.md item 12), each with the
 * "tab or group already gone" case. jsdom has no layout (every rectangle is 0), so the drop position comes from the
 * order of the drag positions, not from pixels; what pixels decide goes into the smoke test.
 */
import { DialogManager } from '../../../src/js/lib/DialogManager';
import { dragFirer } from '../../helpers/dragData';
import { installFakeLayout } from '../../helpers/fakeLayout';
import { buildPage, renderList } from '../../helpers/page';
import { flushPromises } from '../../helpers/deferred';
import { logError, logInfo } from '../../../src/js/lib/logging';
import { WINDOW_ID } from '../../helpers/fakeChrome';
import { dropRow } from '../../helpers/dropRow';

jest.mock('../../../src/js/lib/logging', () => jest.requireActual('../../helpers/loggingMock').loggingMock());
jest.mock('../../../src/js/lib/Favicons', () => jest.requireActual('../../helpers/faviconsMock').faviconsMock());

let uninstallLayout: () => void;
beforeEach(() => {
  jest.useFakeTimers();
  uninstallLayout = installFakeLayout(); // the mouse drag chooses its place from boxes, once per frame
});
afterEach(() => {
  uninstallLayout();
  jest.useRealTimers();
  jest.clearAllMocks();
});

/** Lets one animation frame run: the mouse drag places its placeholder there. */
const frame = () => jest.advanceTimersByTimeAsync(17);

async function settle() {
  await flushPromises();
  await jest.advanceTimersByTimeAsync(600);
  await flushPromises();
}

/** Tabs 1, 2 ungrouped, 3 and 4 in group 5, tab 5 ungrouped. */
async function setup(options = {}) {
  const page = buildPage({
    options,
    tabs: [{ id: 1 }, { id: 2 }, { id: 3, groupId: 5 }, { id: 4, groupId: 5 }, { id: 5 }].map((tab, i) => ({
      ...tab,
      index: i, // as Chrome numbers a strip: the drop's index is Chrome's, not the row's position
    })),
  });
  page.fake.addGroup({ id: 5, title: 'Reading' });
  const dialogManager = new DialogManager(page.container);
  dialogManager.setupTabSelection();
  page.groupManager.setDialogManager(dialogManager);
  await renderList(page);
  await settle();
  const line = (id: number) => page.container.querySelector<HTMLElement>(`.data-container[data-tab-id="${id}"]`)!;
  const group = () => page.container.querySelector<HTMLElement>('.tab-group-container')!;
  const header = () => group().querySelector<HTMLElement>('.tab-group-header')!;
  return { ...page, dialogManager, line, group, header };
}

type Page = Awaited<ReturnType<typeof setup>>;

const key = (el: Element, k: string) =>
  el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));
const click = (el: Element) => el.dispatchEvent(new MouseEvent('click', { bubbles: true }));

describe('group fold', () => {
  it('a header click folds and unfolds the group and remembers it in storage.session', async () => {
    const page = await setup();
    const save = chrome.storage.session.set as jest.Mock;
    save.mockClear();
    click(page.header());
    await settle();
    expect(page.group().classList.contains('collapsed')).toBe(true);
    expect(page.groupManager.groupStates[5]).toBe(true);
    expect(save).toHaveBeenLastCalledWith({ groupStates: { 5: true } });
    expect(page.group().querySelector('.tab-group-content')!.hasAttribute('inert')).toBe(true);

    click(page.header());
    expect(page.group().classList.contains('collapsed')).toBe(false);
    expect(page.group().querySelector('.tab-group-content')!.hasAttribute('inert')).toBe(false);
    expect(page.fake.tabGroups.update).not.toHaveBeenCalled();
  });

  describe('a folded group is inert, also for a row that is moved into it (A1)', () => {
    const shiftDown = (el: Element) =>
      el.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'ArrowDown', shiftKey: true, bubbles: true, cancelable: true }),
      );

    /** Folds group 5, then Chrome moves tab 2, ungrouped before it, into the group (no change of strip index). */
    async function foldAndMoveIn() {
      const page = await setup();
      click(page.header());
      await settle();
      page.fake.state.tabs.get(2)!.groupId = 5;
      const tab = await chrome.tabs.get(2);
      await Promise.all(page.fake.emit.tabUpdated.emit(2, { groupId: 5 }, tab));
      await settle();
      return page;
    }

    it('makes the whole content inert, so a row moved in later cannot be focused or clicked', async () => {
      const page = await foldAndMoveIn();
      const content = page.group().querySelector<HTMLElement>('.tab-group-content')!;
      expect(page.line(2).parentElement).toBe(content);
      expect(content.hasAttribute('inert')).toBe(true);
      expect(page.line(2).closest('[inert]')).toBe(content);
    });

    it('Shift+Down from the folded header skips every row in it', async () => {
      const page = await foldAndMoveIn();
      page.header().focus();
      shiftDown(page.header());
      expect(document.activeElement).toBe(page.line(5));
    });

    it('the rows are reachable again after the unfold', async () => {
      const page = await foldAndMoveIn();
      click(page.header());
      page.header().focus();
      shiftDown(page.header());
      expect(document.activeElement).toBe(page.line(2));
    });

    it('moves focus to the header when the row that has it is folded away', async () => {
      const page = await setup();
      page.line(3).focus();
      expect(document.activeElement).toBe(page.line(3));
      click(page.header());
      expect(document.activeElement).toBe(page.header());
    });
  });

  it('Enter on the header folds it too', async () => {
    const page = await setup();
    key(page.header(), 'Enter');
    expect(page.group().classList.contains('collapsed')).toBe(true);
  });

  it('starts folded when the stored state says so', async () => {
    const page = buildPage({ tabs: [{ id: 3, groupId: 5 }], groupStates: { 5: true } });
    page.fake.addGroup({ id: 5 });
    await renderList(page);
    await settle();
    expect(page.container.querySelector('.tab-group-container')!.classList.contains('collapsed')).toBe(true);
  });

  it('with sync_group_folding also folds the group in Chrome, and logs when the group is gone', async () => {
    const page = await setup({ sync_group_folding: true });
    click(page.header());
    await settle();
    expect(page.fake.tabGroups.update).toHaveBeenCalledWith(5, { collapsed: true });
    expect(page.groupManager.consumeFoldEcho(5, true)).toBe(true);

    page.fake.state.groups.delete(5);
    click(page.header());
    await settle();
    expect(page.group().classList.contains('collapsed')).toBe(false);
    expect(logError).toHaveBeenCalledWith('GroupManager', expect.stringContaining('5'), expect.any(Error));
  });
});

/** Starts a keyboard drag on `line`, moves the placeholder `steps` positions down (negative: up) and drops. */
function keyboardMove(page: Page, el: HTMLElement, steps: number, finish: 'Enter' | 'Escape' = 'Enter') {
  el.focus();
  key(el, 'd');
  for (let i = 0; i < Math.abs(steps); i++) key(el, steps > 0 ? 'ArrowDown' : 'ArrowUp');
  key(el, finish);
  return page;
}

describe('keyboard move', () => {
  it('d, arrows and Enter move a tab: the placeholder decides the new index', async () => {
    const page = await setup();
    keyboardMove(page, page.line(1), 1);
    await settle();
    expect(page.fake.tabs.move).toHaveBeenCalledTimes(1);
    const [id, props] = (page.fake.tabs.move as jest.Mock).mock.calls[0]!;
    expect(id).toBe(1);
    expect(props.index).toBe([...page.container.querySelectorAll('.data-container')].indexOf(page.line(1)));
    expect(page.line(1).classList.contains('dragging')).toBe(false);
  });

  it('Escape cancels without a Chrome call', async () => {
    const page = await setup();
    keyboardMove(page, page.line(1), 1, 'Escape');
    await settle();
    expect(page.fake.tabs.move).not.toHaveBeenCalled();
    expect(page.line(1).classList.contains('dragging')).toBe(false);
  });

  it('moves a whole group with tabGroups.move', async () => {
    const page = await setup();
    keyboardMove(page, page.group(), 1);
    await settle();
    expect(page.fake.tabGroups.move).toHaveBeenCalledTimes(1);
    expect((page.fake.tabGroups.move as jest.Mock).mock.calls[0]![0]).toBe(5);
    expect(page.fake.tabs.move).not.toHaveBeenCalled();
  });

  it('logs, sends nothing and stays usable when the tab is already gone at the drop', async () => {
    const page = await setup();
    page.fake.vanish(1);
    keyboardMove(page, page.line(1), 1);
    await settle();
    expect(logInfo).toHaveBeenCalledWith('DropHandler', expect.stringContaining('cancelled'));
    expect(page.fake.tabs.move).not.toHaveBeenCalled();
    expect(page.dragDropManager.consumeExpectedMove(1, 0)).toBe(false);
    expect(page.debounceRender).toHaveBeenCalledTimes(1); // the list is read again
    keyboardMove(page, page.line(5), -3); // three places up: a real move, away from the gone tab
    await settle();
    expect(page.fake.tabs.move).toHaveBeenCalledTimes(1);
  });

  it('a group dropped with the keyboard: its tabGroups.onMoved is the echo, skipped once; the next one renders', async () => {
    const page = await setup();
    keyboardMove(page, page.group(), 1);
    await flushPromises(); // the echo comes within 500 ms of Chrome's answer (settle() would run 600 ms)
    expect(page.fake.tabGroups.move).toHaveBeenCalledTimes(1);
    const groupMoved = () =>
      Promise.all(page.fake.emit.groupMoved.emit({ id: 5, windowId: WINDOW_ID } as chrome.tabGroups.TabGroup));
    await groupMoved();
    await flushPromises();
    expect(page.debounceRender).not.toHaveBeenCalled();
    await groupMoved();
    await flushPromises();
    expect(page.debounceRender).toHaveBeenCalledTimes(1);
  });

  it('a group echo that comes 500 ms after Chrome answered is a foreign move', async () => {
    const page = await setup();
    keyboardMove(page, page.group(), 1);
    await settle(); // settle runs 600 ms
    await Promise.all(page.fake.emit.groupMoved.emit({ id: 5, windowId: WINDOW_ID } as chrome.tabGroups.TabGroup));
    await settle();
    expect(page.debounceRender).toHaveBeenCalledTimes(1);
  });

  it('logs when the group is already gone at the drop', async () => {
    const page = await setup();
    page.fake.state.groups.delete(5);
    keyboardMove(page, page.group(), 1);
    await settle();
    expect(logError).toHaveBeenCalledWith('DropHandler', expect.stringContaining('5'), expect.any(Error));
    expect(page.dragDropManager.consumeExpectedGroupMove(5)).toBe(false);
  });
});

describe('mouse move', () => {
  const fire = dragFirer();

  it('dragging a tab by its handle and dropping it moves the tab in Chrome', async () => {
    const page = await setup();
    const handle = page.line(1).querySelector('.drag-handle')!;
    fire(handle, 'dragstart');
    expect(page.line(1).classList.contains('dragging')).toBe(true);
    fire(page.container, 'dragenter', { clientY: 50 }); // not at the row's own place: a drop there moves nothing
    await frame();
    fire(page.container, 'drop');
    fire(handle, 'dragend');
    await settle();
    expect(page.fake.tabs.move).toHaveBeenCalledTimes(1);
    expect(page.line(1).classList.contains('dragging')).toBe(false);
  });

  it('a drop without a placeholder does nothing', async () => {
    const page = await setup();
    fire(page.container, 'drop');
    await settle();
    expect(page.fake.tabs.move).not.toHaveBeenCalled();
  });

  describe('a drag this page did not start (B2)', () => {
    /** A drag of the favicon image: it starts on the line, not on the drag handle. */
    async function foreignDrag(page: Page) {
      const img = page.line(1).querySelector('.favicon-container-image')!;
      fire(img, 'dragstart');
      fire(page.container, 'dragenter');
      fire(page.container, 'drag');
      fire(page.container, 'dragover');
      // while the drag is on, not only after its `dragend` has cleaned up
      expect(page.container.querySelector('.drop-placeholder')).toBeNull();
      fire(page.container, 'drop');
      fire(img, 'dragend');
      await settle();
    }

    it('logs nothing, shows no placeholder and moves nothing', async () => {
      const page = await setup();
      await foreignDrag(page);
      expect(logError).not.toHaveBeenCalled();
      expect(page.container.querySelector('.drop-placeholder')).toBeNull();
      expect(page.fake.tabs.move).not.toHaveBeenCalled();
    });

    it('still lets the page cancel the drop, so that it cannot navigate away', async () => {
      const page = await setup();
      const events = ['dragenter', 'dragover', 'drop'].map((type) => {
        const e = new Event(type, { bubbles: true, cancelable: true });
        page.container.dispatchEvent(e);
        return e.defaultPrevented;
      });
      expect(events).toEqual([true, true, true]);
    });

    it('is also ignored after a keyboard drag, which leaves the dragged element set', async () => {
      const page = await setup();
      keyboardMove(page, page.line(1), 1);
      await settle();
      jest.mocked(logError).mockClear();
      await foreignDrag(page);
      expect(logError).not.toHaveBeenCalled();
      expect(page.container.querySelector('.drop-placeholder')).toBeNull();
    });

    it('a drag of selected text, which starts on a Text node, throws nothing', async () => {
      const page = await setup();
      const text = page.line(1).appendChild(document.createTextNode('selected words'));
      const errors: unknown[] = [];
      const onError = (e: ErrorEvent) => errors.push(e.error);
      window.addEventListener('error', onError);
      try {
        fire(text, 'dragstart');
        fire(page.container, 'dragenter');
        fire(page.container, 'drop');
        fire(text, 'dragend');
        await settle();
      } finally {
        window.removeEventListener('error', onError);
      }
      expect(errors).toEqual([]);
      expect(page.container.querySelector('.drop-placeholder')).toBeNull();
      expect(page.fake.tabs.move).not.toHaveBeenCalled();
    });

    it('does not take over a following drag of a tab', async () => {
      const page = await setup();
      await foreignDrag(page);
      fire(page.line(1).querySelector('.drag-handle')!, 'dragstart');
      fire(page.container, 'dragenter');
      await frame();
      expect(page.container.querySelector('.drop-placeholder')).not.toBeNull();
    });
  });

  it('dragging a group by its header moves the group', async () => {
    const page = await setup();
    fire(page.header(), 'dragstart');
    fire(page.container, 'dragenter');
    await frame();
    fire(page.container, 'drop');
    fire(page.header(), 'dragend');
    await settle();
    expect(page.fake.tabGroups.move).toHaveBeenCalledTimes(1);
  });
});

describe('a mouse drag whose source leaves the list (M4 release review, finding 4)', () => {
  /** Starts a mouse drag on tab 1's handle and moves over the list, so a placeholder is showing. */
  async function dragTabOne(page: Page) {
    const fire = dragFirer();
    const handle = page.line(1).querySelector('.drag-handle')!;
    fire(handle, 'dragstart');
    fire(page.container, 'dragenter', { clientY: 50 }); // not at the row's own place: a drop there moves nothing
    await frame();
    expect(page.container.querySelector('.drop-placeholder')).not.toBeNull();
    return { fire, handle };
  }

  /** What Chrome sends for text dragged in from outside: no `dragstart` on this page. */
  const foreignDrop = (page: Page) => {
    const fire = dragFirer();
    ['dragenter', 'dragover', 'drop'].forEach((type) => fire(page.container, type));
  };

  it.each([
    ['its tab left the window (onDetached)', (p: Page) => p.tabManager.removeTabLine(1)],
    ['a render replaced its row', (p: Page) => (p.container.innerHTML = '')],
  ])('ends the drag when %s, and a later foreign drop moves nothing', async (_name, takeOut) => {
    const page = await setup();
    await dragTabOne(page);
    takeOut(page);
    expect(page.dragDropManager.cancelIfOriginGone()).toBe(true);
    expect(page.container.querySelector('.drop-placeholder')).toBeNull();
    expect(page.dragDropManager.dragState.draggedElement).toBeNull();

    foreignDrop(page);
    await settle();
    expect(page.fake.tabs.move).not.toHaveBeenCalled();
    expect(page.container.querySelector('.drop-placeholder')).toBeNull();
  });

  it('does not use the old source even when nothing called cancelIfOriginGone (second line of defence)', async () => {
    const page = await setup();
    const { fire } = await dragTabOne(page);
    page.tabManager.removeTabLine(1);
    fire(page.container, 'dragenter'); // still carries the marker of the old drag
    fire(page.container, 'drop');
    await settle();
    expect(page.fake.tabs.move).not.toHaveBeenCalled();
    expect(page.dragDropManager.dragState.draggedElement).toBeNull();
  });

  it('a foreign drop with no dragstart of this page moves nothing, even right after a finished mouse drag', async () => {
    const page = await setup();
    const { fire, handle } = await dragTabOne(page);
    fire(handle, 'dragend');
    foreignDrop(page);
    await settle();
    expect(page.fake.tabs.move).not.toHaveBeenCalled();
  });

  it('a foreign drop while the source is still in the list but its dragend never came moves nothing', async () => {
    const page = await setup();
    await dragTabOne(page); // no dragend
    foreignDrop(page);
    await settle();
    expect(page.fake.tabs.move).not.toHaveBeenCalled();
  });

  it("a drop of the page's own drag still moves the tab (the control)", async () => {
    const page = await setup();
    const { fire, handle } = await dragTabOne(page);
    fire(page.container, 'drop');
    fire(handle, 'dragend');
    await settle();
    expect(page.fake.tabs.move).toHaveBeenCalledTimes(1);
  });
});

describe('a foreign dragleave during a keyboard drag (M4 release review, finding 6)', () => {
  it('keeps the keyboard placeholder, and Enter drops without an error', async () => {
    const page = await setup();
    key(page.line(1), 'd');
    expect(page.container.querySelector('.drop-placeholder')).not.toBeNull();
    const leave = new Event('dragleave', { bubbles: true });
    Object.assign(leave, { clientY: -50, dataTransfer: { types: [] } }); // the favicon image dragged above the list
    page.container.dispatchEvent(leave);
    expect(page.container.querySelector('.drop-placeholder')).not.toBeNull();
    key(page.line(1), 'ArrowDown');
    key(page.line(1), 'Enter');
    await settle();
    expect(page.container.querySelector('.dragging')).toBeNull();
    expect(logError).not.toHaveBeenCalled();
  });

  it('a drop with no placeholder in the list cancels the keyboard drag cleanly', async () => {
    const page = await setup();
    key(page.line(1), 'd');
    page.container.querySelector('.drop-placeholder')!.remove();
    key(page.line(1), 'Enter');
    await settle();
    expect(page.container.querySelector('.dragging')).toBeNull();
    expect(page.fake.tabs.move).not.toHaveBeenCalled();
  });
});

describe('group and ungroup from a drop', () => {
  /** Drops tab `id` into `container` (the way a drop does) and returns after Chrome's answer. */
  async function drop(page: Page, id: number, container: HTMLElement) {
    const dropHandler = (page.dragDropManager as unknown as { dropHandler: Parameters<typeof dropRow>[0] }).dropHandler;
    dropRow(dropHandler, page.dragDropManager.dragState, page.line(id), container);
    await settle();
  }

  it('a tab dropped into a group joins it', async () => {
    const page = await setup();
    await drop(page, 1, page.group().querySelector<HTMLElement>('.tab-group-content')!);
    expect(page.fake.tabs.group).toHaveBeenCalledWith({ tabIds: [1], groupId: 5 });
  });

  it('a tab dropped out of its group leaves it', async () => {
    const page = await setup();
    await drop(page, 3, page.container);
    expect(page.fake.tabs.ungroup).toHaveBeenCalledWith(3);
  });

  it('logs when the group or the tab is already gone', async () => {
    const page = await setup();
    page.fake.state.groups.delete(5);
    await drop(page, 1, page.group().querySelector<HTMLElement>('.tab-group-content')!);
    expect(logError).toHaveBeenCalledWith('DropHandler', expect.stringContaining('group'), expect.any(Error));
  });
});

describe('group from the selection dialog', () => {
  async function chooseAction(page: Page, choice: string, name: string | null, groupId = '5') {
    const internals = page.dialogManager as unknown as {
      selectionState: { selectedTabIds: Set<string> };
      prompts: {
        showActionDialog(): Promise<string>;
        showNameDialog(): Promise<string | null>;
        showGroupNameDialog(): Promise<string | null>;
      };
      endSelection(): Promise<void>;
    };
    internals.selectionState.selectedTabIds = new Set(['1', '2']);
    jest.spyOn(internals.prompts, 'showActionDialog').mockResolvedValue(choice);
    jest.spyOn(internals.prompts, 'showNameDialog').mockResolvedValue(name);
    jest.spyOn(internals.prompts, 'showGroupNameDialog').mockResolvedValue(groupId);
    await internals.endSelection();
    await settle();
  }

  it('creates a new group with the typed name', async () => {
    const page = await setup();
    await chooseAction(page, 'create', 'Fresh');
    expect(page.fake.tabs.group).toHaveBeenCalledWith({ tabIds: [1, 2] });
    const created = [...page.fake.state.groups.values()].find((g) => g.title === 'Fresh');
    expect(created).toBeDefined();
  });

  it.each([[''], ['   '], [null]])('creates nothing for the name %j', async (name) => {
    const page = await setup();
    await chooseAction(page, 'create', name);
    expect(page.fake.tabs.group).not.toHaveBeenCalled();
  });

  it('moves the tabs into the chosen existing group', async () => {
    const page = await setup();
    await chooseAction(page, 'move', null);
    expect(page.fake.tabs.group).toHaveBeenCalledWith({ tabIds: [1, 2], groupId: 5 });
  });

  it('logs when the chosen group is already gone', async () => {
    const page = await setup();
    page.fake.state.groups.delete(5);
    await chooseAction(page, 'move', null);
    expect(logError).toHaveBeenCalledWith('DialogManager', expect.stringContaining('5'), expect.any(Error));
  });

  it('logs when a selected tab is already gone before the group is made', async () => {
    const page = await setup();
    page.fake.vanish(2);
    await chooseAction(page, 'create', 'Fresh');
    expect(logError).toHaveBeenCalledWith('DialogManager', expect.any(String), expect.any(Error));
  });

  it('shows an alert for a choice it does not know', async () => {
    window.alert = jest.fn();
    const page = await setup();
    await chooseAction(page, 'bogus', null);
    expect(window.alert).toHaveBeenCalledTimes(1);
  });
});

/**
 * M4 release review, finding 9: with "Hide TabList" a row that is `display: none` cannot take focus, so Shift+arrow
 * must go on to the next visible row, forward, backward and around the end. jsdom has no layout, so the hidden row is
 * marked with the class the page puts on it (`.hidden`, `display: none` in newtab.css). Order in the list: tab 1,
 * tab 2, the header of group 5, tabs 3 and 4, tab 5.
 */
describe('Shift+arrow skips hidden TabList rows (finding 9)', () => {
  const shiftArrow = (el: Element, key: 'ArrowUp' | 'ArrowDown') =>
    el.dispatchEvent(new KeyboardEvent('keydown', { key, shiftKey: true, bubbles: true, cancelable: true }));
  const focusedId = () => Number((document.activeElement as HTMLElement | null)?.dataset['tabId'] ?? 0);

  it.each([
    ['forward past a hidden row', [2], 1, 'ArrowDown', 'header'],
    ['backward past a hidden row', [2], 'header', 'ArrowUp', 1],
    ['forward around the end past a hidden last row', [5], 4, 'ArrowDown', 1],
    ['backward around the start past a hidden first row', [1], 2, 'ArrowUp', 5],
    ['forward past two hidden rows', [1, 2], 5, 'ArrowDown', 'header'],
  ] as const)('%s', async (_name, hidden, from, key, to) => {
    const page = await setup();
    hidden.forEach((id) => page.line(id).classList.add('hidden'));
    const start = from === 'header' ? page.header() : page.line(from);
    start.focus();
    shiftArrow(start, key);
    if (to === 'header') expect(document.activeElement).toBe(page.header());
    else expect(focusedId()).toBe(to);
  });
});
