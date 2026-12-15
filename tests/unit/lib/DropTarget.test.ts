/**
 * Where a drop goes, decided from Chrome's strip at the moment of the drop: the dragged tab or group is read from
 * Chrome, the tabs the box is between are read from Chrome, and the index comes from them (docs/design.md §5, M6 Drag
 * review round 2, findings 1, 2, 7 and 13). The fake chrome rejects for a missing tab like Chrome does.
 * https://developer.chrome.com/docs/extensions/reference/api/tabs#method-get
 * https://developer.chrome.com/docs/extensions/reference/api/windows#method-getCurrent
 */
import { planDrop, tabIsAsMoved, type DropPlan, type DropRequest } from '../../../src/js/lib/DropTarget';
import { logError } from '../../../src/js/lib/logging';
import { installFakeChrome, type FakeChrome } from '../../helpers/fakeChrome';

jest.mock('../../../src/js/lib/logging', () => jest.requireActual('../../helpers/loggingMock').loggingMock());

afterEach(() => jest.clearAllMocks());

/** A strip of tabs 1 to `n` at indexes 0 to n-1 (ids are 1-based on purpose: a tab id is not an index). */
function strip(n: number, pinned: number[] = [], group: Record<number, number> = {}): FakeChrome {
  const fake = installFakeChrome(
    Array.from({ length: n }, (_, i) => ({
      id: i + 1,
      index: i,
      pinned: pinned.includes(i + 1),
      groupId: group[i + 1] ?? -1,
    })),
  );
  Object.values(group).forEach((id) => fake.state.groups.has(id) || fake.addGroup({ id }));
  return fake;
}

/** Chrome closes a tab: the tabs after it move up by one. */
function close(fake: FakeChrome, id: number): void {
  const index = fake.state.tabs.get(id)!.index;
  fake.state.tabs.delete(id);
  fake.state.tabs.forEach((t) => t.windowId === 1 && t.index > index && t.index--);
}

const tab = (id: number, prev: number | null, next: number | null, destGroupId = -1): DropRequest => ({
  kind: 'tab',
  id,
  tabIds: [id],
  prevTabId: prev,
  nextTabId: next,
  destGroupId,
});
const group = (id: number, tabIds: number[], prev: number | null, next: number | null): DropRequest => ({
  kind: 'group',
  id,
  tabIds,
  prevTabId: prev,
  nextTabId: next,
  destGroupId: -1,
});

const target = (plan: DropPlan): number | string => (plan.action === 'move' ? plan.target : plan.action);

describe('the index of a tab drop comes from the tabs next to the box', () => {
  // Strip 1..6 at indexes 0..5; the drag takes the tab out first, so the neighbours' indexes are counted without it.
  it.each([
    ['down, between two tabs', 2, 4, 5, 3],
    ['up, between two tabs', 5, 1, 2, 1],
    ['to the top', 4, null, 1, 0],
    ['to the end', 2, 6, null, 5],
    ['down by one tab', 2, 3, 4, 2],
    ['up by one tab', 4, 2, 3, 2],
  ])('%s', async (_name, dragged, prev, next, expected) => {
    strip(6);
    const plan = await planDrop(tab(dragged, prev, next));
    expect(plan).toMatchObject({ action: 'move', target: expected });
  });

  it.each([
    ['between its own neighbours', 3, 2, 4],
    ['at the top', 1, null, 2],
    ['at the end', 6, 5, null],
  ])('a drop %s stays: nothing to send', async (_name, dragged, prev, next) => {
    strip(6);
    expect((await planDrop(tab(dragged, prev, next))).action).toBe('stay');
  });

  it('a tab alone in the list stays', async () => {
    strip(1);
    expect((await planDrop(tab(1, null, null))).action).toBe('stay');
  });

  it('hands over the source as Chrome has it', async () => {
    strip(3, [], { 2: 9 });
    const plan = await planDrop(tab(2, 3, null));
    expect(plan).toMatchObject({ action: 'move', source: { id: 2, index: 1, groupId: 9 } });
  });
});

describe('a neighbour that Chrome no longer has (finding 2)', () => {
  it('a closed previous tab: the next tab decides', async () => {
    const fake = strip(6); // E (5) before C (3), B (2) closed
    close(fake, 2);
    expect(target(await planDrop(tab(5, 2, 3)))).toBe(1);
  });

  it('a closed next tab: the previous tab decides', async () => {
    const fake = strip(6);
    close(fake, 4);
    expect(target(await planDrop(tab(1, 3, 4)))).toBe(2);
  });

  it('both closed: cancelled', async () => {
    const fake = strip(6);
    close(fake, 2);
    close(fake, 3);
    expect(await planDrop(tab(5, 2, 3))).toMatchObject({ action: 'cancel' });
  });

  it('a closed previous tab at the end of the list (no next tab): cancelled', async () => {
    const fake = strip(4);
    close(fake, 4);
    expect(await planDrop(tab(1, 4, null))).toMatchObject({ action: 'cancel' });
  });

  it('a neighbour that moved to another window does not count', async () => {
    const fake = strip(6);
    fake.state.tabs.forEach((t) => t.index > 1 && t.index--);
    Object.assign(fake.state.tabs.get(2)!, { windowId: 2, index: 0 });
    expect(target(await planDrop(tab(5, 2, 3)))).toBe(1);
  });

  it('a gone neighbour is logged with the module name', async () => {
    const fake = strip(6);
    close(fake, 2);
    await planDrop(tab(5, 2, 3));
    expect(logError).toHaveBeenCalledWith('DropTarget', expect.stringContaining('2'), expect.any(Error));
  });
});

describe('the two neighbours must still be next to each other', () => {
  it('another tab between them: cancelled', async () => {
    strip(6);
    expect(await planDrop(tab(1, 2, 5))).toMatchObject({ action: 'cancel' });
  });

  it('they are next to each other when the dragged tab was between them', async () => {
    strip(6); // 3 sits between 2 and 4, the box is between 2 and 4 too
    expect((await planDrop(tab(3, 2, 4))).action).toBe('stay');
  });

  it('the dragged block is not counted: a drag from before to after them', async () => {
    strip(6);
    expect(target(await planDrop(tab(1, 4, 5)))).toBe(3);
  });
});

describe('the dragged tab is read from Chrome (finding 1)', () => {
  it('a tab that is gone: cancelled and logged', async () => {
    const fake = strip(6);
    close(fake, 3);
    expect(await planDrop(tab(3, 4, 5))).toMatchObject({ action: 'cancel' });
    expect(logError).toHaveBeenCalledWith('DropTarget', expect.stringContaining('3'), expect.any(Error));
  });

  it('a tab in another window: cancelled, the neighbours not used', async () => {
    const fake = strip(6);
    fake.state.tabs.get(3)!.windowId = 2;
    expect(await planDrop(tab(3, 5, 6))).toMatchObject({ action: 'cancel' });
  });

  it('this page window is read first, then the tabs', async () => {
    const fake = strip(6);
    await planDrop(tab(2, 4, 5));
    const window = (fake.windows.getCurrent as jest.Mock).mock.invocationCallOrder[0]!;
    const reads = (fake.tabs.get as jest.Mock).mock.invocationCallOrder;
    expect(reads).toHaveLength(3);
    expect(Math.min(...reads)).toBeGreaterThan(window);
  });

  it('the reads of a tab drop are small: the window and three tabs, no query', async () => {
    const fake = strip(6);
    await planDrop(tab(2, 4, 5));
    expect(fake.windows.getCurrent).toHaveBeenCalledTimes(1);
    expect(fake.tabs.get).toHaveBeenCalledTimes(3);
    expect(fake.tabs.query).not.toHaveBeenCalled();
  });

  it('a read of the window that fails: cancelled and logged', async () => {
    const fake = strip(6);
    (fake.windows.getCurrent as jest.Mock).mockRejectedValueOnce(new Error('No current window'));
    expect(await planDrop(tab(2, 4, 5))).toMatchObject({ action: 'cancel' });
    expect(logError).toHaveBeenCalledWith('DropTarget', expect.any(String), expect.any(Error));
    expect(fake.tabs.get).not.toHaveBeenCalled();
  });

  it('a read of the tab that fails for another reason is cancelled and logged too', async () => {
    const fake = strip(6);
    (fake.tabs.get as jest.Mock).mockRejectedValueOnce(new Error('Tabs cannot be edited right now.'));
    expect(await planDrop(tab(2, 4, 5))).toMatchObject({ action: 'cancel' });
    expect(logError).toHaveBeenCalledTimes(1);
  });

  it('a window other than the dragged tab: the window the page is in decides', async () => {
    const fake = strip(6);
    fake.state.currentWindowId = 2;
    expect(await planDrop(tab(2, 4, 5))).toMatchObject({ action: 'cancel' });
  });
});

describe('a group drop (finding 1, finding 7)', () => {
  // Strip 1..6, the group 9 is tabs 2 and 3 (indexes 1 and 2).
  const setup = () => strip(6, [], { 2: 9, 3: 9 });

  it.each([
    ['down', 5, 6, 3],
    ['up to the top', null, 1, 0],
    ['to the end', 6, null, 4],
  ])('moves a group %s; the block of two is not counted among the neighbours', async (_name, prev, next, expected) => {
    setup();
    expect(target(await planDrop(group(9, [2, 3], prev, next)))).toBe(expected);
  });

  it('a group dropped where it is in Chrome stays: nothing is sent, nothing is expected', async () => {
    setup();
    expect((await planDrop(group(9, [2, 3], 1, 4))).action).toBe('stay');
  });

  it('reads the window, the first and the last tab and the two neighbours', async () => {
    const fake = setup();
    await planDrop(group(9, [2, 3], 5, 6));
    expect(fake.windows.getCurrent).toHaveBeenCalledTimes(1);
    expect(fake.tabs.get).toHaveBeenCalledTimes(4);
    expect(fake.tabs.query).not.toHaveBeenCalled();
  });

  it('a group of many tabs reads only its first and last tab', async () => {
    const members = [2, 3, 4, 5];
    const fake = strip(8, [], { 2: 9, 3: 9, 4: 9, 5: 9 });
    expect(target(await planDrop(group(9, members, 7, 8)))).toBe(3);
    expect(fake.tabs.get).toHaveBeenCalledTimes(4);
  });

  it.each([
    ['a member in another window', (fake: FakeChrome) => (fake.state.tabs.get(3)!.windowId = 2)],
    ['the first member out of the group', (fake: FakeChrome) => (fake.state.tabs.get(2)!.groupId = -1)],
    ['the last member in another group', (fake: FakeChrome) => (fake.state.tabs.get(3)!.groupId = 4)],
    ['a tab between the first and the last member', (fake: FakeChrome) => (fake.state.tabs.get(3)!.index = 3)],
    ['the group gone (its tabs closed)', (fake: FakeChrome) => close(fake, 2)],
  ])('is cancelled with %s', async (_name, change) => {
    const fake = setup();
    change(fake);
    expect(await planDrop(group(9, [2, 3], 5, 6))).toMatchObject({ action: 'cancel' });
  });
});

describe("Chrome's pinned flags decide, not the list (finding 3, commit-time half)", () => {
  // Tabs 1 and 2 are pinned.
  it('a pinned tab after a loose tab: cancelled', async () => {
    strip(6, [1, 2]);
    expect(await planDrop(tab(1, 4, 5))).toMatchObject({ action: 'cancel' });
  });

  it('a pinned tab after a pinned tab, before a loose one: allowed', async () => {
    strip(6, [1, 2, 3]);
    expect(target(await planDrop(tab(1, 3, 4)))).toBe(2);
  });

  it('a pinned tab at the top: allowed', async () => {
    strip(6, [1, 2, 3]);
    expect(target(await planDrop(tab(3, null, 1)))).toBe(0);
  });

  it('a pinned tab into a group: cancelled', async () => {
    strip(6, [1, 2], { 4: 9, 5: 9 });
    expect(await planDrop(tab(1, 4, 5, 9))).toMatchObject({ action: 'cancel' });
  });

  it('a loose tab before a pinned tab: cancelled', async () => {
    strip(6, [1, 2]);
    expect(await planDrop(tab(5, null, 1))).toMatchObject({ action: 'cancel' });
    expect(await planDrop(tab(5, 1, 2))).toMatchObject({ action: 'cancel' });
  });

  it('a loose tab after the last pinned tab: allowed', async () => {
    strip(6, [1, 2]);
    expect(target(await planDrop(tab(5, 2, 3)))).toBe(2);
  });

  it('a group before a pinned tab: cancelled', async () => {
    strip(6, [1], { 3: 9, 4: 9 });
    expect(await planDrop(group(9, [3, 4], null, 1))).toMatchObject({ action: 'cancel' });
  });

  it('a tab that was pinned after the list was drawn is still pinned for the drop', async () => {
    const fake = strip(6);
    fake.state.tabs.get(5)!.pinned = true; // the list does not know
    fake.state.tabs.get(5)!.index = 0;
    fake.state.tabs.forEach((t) => t.id !== 5 && t.index < 5 && t.index++);
    expect(await planDrop(tab(5, 2, 3))).toMatchObject({ action: 'cancel' });
  });
});

describe('tabIsAsMoved: the read before a group or ungroup call (finding 13)', () => {
  const moved = (over: Partial<chrome.tabs.Tab> = {}) =>
    ({ id: 2, windowId: 1, groupId: 5, ...over }) as chrome.tabs.Tab;

  it('is true when the tab is in the window and the group that the move returned', async () => {
    strip(3, [], { 2: 5 });
    expect(await tabIsAsMoved(moved())).toBe(true);
  });

  it.each([
    ['in another group now', (fake: FakeChrome) => (fake.state.tabs.get(2)!.groupId = 6)],
    ['ungrouped now', (fake: FakeChrome) => (fake.state.tabs.get(2)!.groupId = -1)],
    ['in another window now', (fake: FakeChrome) => (fake.state.tabs.get(2)!.windowId = 2)],
    ['gone', (fake: FakeChrome) => close(fake, 2)],
  ])('is false when the tab is %s', async (_name, change) => {
    const fake = strip(3, [], { 2: 5 });
    change(fake);
    expect(await tabIsAsMoved(moved())).toBe(false);
  });

  it('is false and logged when the read fails', async () => {
    const fake = strip(3, [], { 2: 5 });
    (fake.tabs.get as jest.Mock).mockRejectedValueOnce(new Error('boom'));
    expect(await tabIsAsMoved(moved())).toBe(false);
    expect(logError).toHaveBeenCalledWith('DropTarget', expect.any(String), expect.any(Error));
  });
});
