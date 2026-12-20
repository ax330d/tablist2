/**
 * Where a drop goes, decided from one complete read of Chrome's strip against the whole list as the page showed it
 * (docs/design.md §5, M6 Drag review round 6, Astra's findings R1 to R4). `decideDrop` is pure: a table of strips and lists,
 * one test per rule, and an exhaustive comparison with a remove-then-insert model. `planDrop` and `isStillPlaced` read the
 * strip with `tabs.query`; the fake Chrome fails like Chrome does.
 * https://developer.chrome.com/docs/extensions/reference/api/tabs#method-query
 */
import {
  decideDrop,
  isStillPlaced,
  planDrop,
  type DropPlan,
  type DropRequest,
  type ListRow,
} from '../../../src/js/lib/DropTarget';
import { logError } from '../../../src/js/lib/logging';
import { installFakeChrome } from '../../helpers/fakeChrome';

jest.mock('../../../src/js/lib/logging', () => jest.requireActual('../../helpers/loggingMock').loggingMock());

afterEach(() => jest.clearAllMocks());

/** A tab of the strip at position `index`; ids are 1-based on purpose: a tab id is not an index. */
const tab = (id: number, index: number, groupId = -1, pinned = false): chrome.tabs.Tab =>
  ({ id, index, groupId, pinned, windowId: 1 }) as chrome.tabs.Tab;
/** A strip of the given `[id, group, pinned]` triples, indexed in order. */
const strip = (...tabs: Array<[number, number?, boolean?]>): chrome.tabs.Tab[] =>
  tabs.map(([id, group, pinned], i) => tab(id, i, group ?? -1, pinned ?? false));
/** The fake Chrome with exactly these tabs. */
const installFake = (tabs: chrome.tabs.Tab[]) =>
  installFakeChrome(tabs as Array<Partial<chrome.tabs.Tab> & { id: number }>);
const row = (tabId: number, groupId = -1, pinned = false): ListRow => ({ tabId, groupId, pinned });

/** The list as the strip is, in the same order: every tab one row. */
const listOf = (tabs: chrome.tabs.Tab[]): ListRow[] => tabs.map((t) => row(t.id as number, t.groupId, t.pinned));

/**
 * A request for a drop of `blockIds` (rows taken from `list`) right before the row of tab `before` (null: the end), in
 * `dest`. The rest of `list` is the other rows.
 */
function request(
  list: ListRow[],
  blockIds: number[],
  before: number | null,
  dest = -1,
  kind: 'tab' | 'group' = 'tab',
  id = blockIds[0]!,
): DropRequest {
  const block = list.filter((r) => blockIds.includes(r.tabId));
  const rows = list.filter((r) => !blockIds.includes(r.tabId));
  const at = before === null ? rows.length : rows.findIndex((r) => r.tabId === before);
  return { kind, id, block, rows, at, destGroupId: dest };
}

const action = (plan: DropPlan): string => plan.action;
const targetOf = (plan: DropPlan): number | string => (plan.action === 'move' ? plan.target : plan.action);

describe('rule 2 and the target: the index is the gap in the strip without the dragged block', () => {
  // Strip 1..6 at positions 0..5, the list the same. The block goes right before tab `before`.
  it.each([
    ['down, between two tabs', 2, 5, 3],
    ['up, between two tabs', 5, 2, 1],
    ['to the top', 4, 1, 0],
    ['to the end', 2, null, 5],
    ['down by one tab', 2, 4, 2],
    ['up by one tab', 4, 3, 2],
  ])('%s', (_name, dragged, before, expected) => {
    const s = strip([1], [2], [3], [4], [5], [6]);
    expect(targetOf(decideDrop(request(listOf(s), [dragged], before), s))).toBe(expected);
  });

  it.each([
    ['between its own neighbours', 3, 4],
    ['at the top', 1, 2],
    ['at the end', 6, null],
  ])('a drop %s stays: nothing to send', (_name, dragged, before) => {
    const s = strip([1], [2], [3], [4], [5], [6]);
    expect(action(decideDrop(request(listOf(s), [dragged], before), s))).toBe('stay');
  });

  it('a tab alone in the list stays', () => {
    const s = strip([1]);
    expect(action(decideDrop(request(listOf(s), [1], null), s))).toBe('stay');
  });

  it('a group counts by its size: the gap is in the strip without all of its tabs', () => {
    const s = strip([1], [2, 9], [3, 9], [4], [5], [6]);
    const group = (before: number | null) => decideDrop(request(listOf(s), [2, 3], before, -1, 'group', 9), s);
    expect(targetOf(group(6))).toBe(3); // 1 4 5 [2 3] 6
    expect(targetOf(group(null))).toBe(4);
    expect(targetOf(group(1))).toBe(0);
    expect(action(group(4))).toBe('stay');
  });

  it('the strip may come in any order: the index field decides, as `planDrop` sorts it', async () => {
    const fake = installFakeChrome([{ id: 3 }, { id: 1 }, { id: 2 }].map((t, i) => ({ ...t, index: [2, 0, 1][i]! })));
    const list = listOf((await fake.tabs.query({ currentWindow: true })) as chrome.tabs.Tab[]);
    expect(targetOf(await planDrop(request(list, [1], null)))).toBe(2);
  });
});

describe('rule 1: the dragged block is as the list shows it', () => {
  // The gap is between 5 and 6, away from every tab that changes: rule 2 finds nothing to cancel here.
  const s = strip([1], [2, 9], [3, 9], [4], [5], [6]);
  const list = listOf(s);
  const dropGroup = (tabs: chrome.tabs.Tab[]) => action(decideDrop(request(list, [2, 3], 6, -1, 'group', 9), tabs));

  it('a group that is as listed is moved', () => {
    expect(dropGroup(s)).toBe('move');
  });

  it.each([
    ['a tab joined at its head', strip([1, 9], [2, 9], [3, 9], [4], [5], [6])],
    ['a tab joined at its tail', strip([1], [2, 9], [3, 9], [4, 9], [5], [6])],
    ['a member left', strip([1], [2, 9], [3], [4], [5], [6])],
    ['a member closed', strip([1], [2, 9], [4], [5], [6])],
    ['the members are apart', strip([2, 9], [1], [3, 9], [4], [5], [6])],
    ['the members are in another order', strip([1], [3, 9], [2, 9], [4], [5], [6])],
  ])('a group where %s is cancelled (R1)', (_name, tabs) => {
    expect(dropGroup(tabs)).toBe('cancel');
  });

  it('a group of one that grew by a tab is cancelled, as it was listed (R1)', () => {
    const lone = strip([1], [2, 9], [3], [4], [5]);
    const grown = strip([1], [2, 9], [3, 9], [4], [5]);
    const req = request(listOf(lone), [2], 5, -1, 'group', 9);
    expect(action(decideDrop(req, lone))).toBe('move');
    expect(action(decideDrop(req, grown))).toBe('cancel');
  });

  it.each([
    ['gone', strip([1], [2], [4]), 'cancel'],
    ['in another group', strip([1], [2], [3, 7], [4]), 'cancel'],
    ['pinned meanwhile', strip([3, -1, true], [1], [2], [4]), 'cancel'],
  ])('a tab that is %s is cancelled', (_name, tabs, expected) => {
    const flat = strip([1], [2], [3], [4]);
    expect(action(decideDrop(request(listOf(flat), [3], 1), tabs))).toBe(expected);
  });
});

describe('rule 2: the gap is as the list shows it (R2, R3)', () => {
  const flat = strip([1], [2], [3], [4], [5], [6]);
  const list = listOf(flat);
  const drop = (tabs: chrome.tabs.Tab[], dest = -1, l = list) => decideDrop(request(l, [6], 3, dest), tabs);

  it('a closed tab before the gap does not count: the nearest tab that still stands decides', () => {
    expect(targetOf(drop(strip([1], [3], [4], [5], [6])))).toBe(1); // between 1 and 3 (2 is closed)
  });

  it('a closed tab after the gap does not count either', () => {
    expect(targetOf(drop(strip([1], [2], [4], [5], [6])))).toBe(2); // 3 closed: before 4, after 2
  });

  it('both neighbours closed: the nearest tabs that stand decide, and they must be side by side', () => {
    expect(targetOf(drop(strip([1], [4], [5], [6])))).toBe(1);
  });

  it('every tab before the gap is closed: the gap is the strip start, and nothing may stand there', () => {
    const l = listOf(strip([1], [2], [3], [4], [6]));
    expect(targetOf(decideDrop(request(l, [6], 3), strip([3], [4], [6])))).toBe(0);
    expect(action(decideDrop(request(l, [6], 3), strip([9], [3], [4], [6])))).toBe('cancel'); // a new tab at the start
  });

  it('every tab after the gap is closed: the gap is the strip end, and nothing may stand there', () => {
    const l = listOf(strip([1], [2], [6], [7], [8]));
    expect(targetOf(decideDrop(request(l, [1], 7), strip([1], [2], [6])))).toBe(2);
    expect(action(decideDrop(request(l, [1], 7), strip([1], [2], [6], [9])))).toBe('cancel'); // a new tab at the end
  });

  it('a tab opened right at the gap is not side by side with the neighbours: cancelled', () => {
    expect(action(drop(strip([1], [2], [9], [3], [4], [5], [6])))).toBe('cancel');
  });

  it('a tab opened or closed far from the gap does not cancel the drop', () => {
    expect(targetOf(drop(strip([9], [1], [2], [3], [4], [5], [6], [8])))).toBe(3);
    expect(targetOf(drop(strip([2], [3], [4], [5], [6])))).toBe(1);
  });

  it('a neighbour that was pinned meanwhile is not as listed, even if the other side is closed (R3)', () => {
    const tabs = strip([1], [2, -1, true], [4], [5, -1, true], [6]); // tab 3 closed, 2 and 5 pinned
    expect(action(drop(tabs))).toBe('cancel');
  });

  it('a neighbour that is in a group now is not as listed', () => {
    expect(action(drop(strip([1], [2, 9], [3, 9], [4], [5], [6])))).toBe('cancel');
  });

  it('a gap between two tabs that formed a group (R2) is cancelled', () => {
    expect(action(drop(strip([1], [2, 9], [3, 9], [4], [5], [6])))).toBe('cancel');
  });
});

describe('rule 3: the destination fits (R2)', () => {
  it('a drop into a group needs a neighbour in that group', () => {
    const s = strip([1], [2, 9], [3, 9], [4], [5]);
    const list = listOf(s);
    expect(action(decideDrop(request(list, [5], 3, 9), s))).toBe('move'); // between 2 and 3
    expect(action(decideDrop(request(list, [5], 2, 9), s))).toBe('move'); // before the first member: the next one is in it
    expect(action(decideDrop(request(list, [5], 4, 9), s))).toBe('move'); // after the last member
    expect(action(decideDrop(request(list, [5], 4, 8), s))).toBe('cancel'); // a group that is not there
  });

  it('the group that the box was in closed: nothing of it stands (R2)', () => {
    const list = listOf(strip([1], [2], [3, 9], [4]));
    expect(action(decideDrop(request(list, [4], 3, 9), strip([1], [2], [4])))).toBe('cancel');
  });

  it('a drop in the list does not split a group', () => {
    const s = strip([1], [2, 9], [3, 9], [4], [5]);
    const list = listOf(s);
    expect(action(decideDrop(request(list, [5], 3, -1), s))).toBe('cancel'); // between 2 and 3
    expect(action(decideDrop(request(list, [5], 2, -1), s))).toBe('move'); // before the group
    expect(action(decideDrop(request(list, [5], 4, -1), s))).toBe('move'); // after the group
  });

  it('a tab taken out of its group and dropped right where it was stays, and leaves the group to the caller', () => {
    const s = strip([1], [2, 9], [3, 9], [4]);
    const plan = decideDrop(request(listOf(s), [3], 4, -1), s);
    expect(plan).toMatchObject({ action: 'stay', source: { id: 3, groupId: 9 } });
  });
});

describe('rule 4: Chrome takes the place (the pinned boundary)', () => {
  const s = strip([1, -1, true], [2, -1, true], [3], [4], [5]);
  const list = listOf(s);

  it.each([
    ['a pinned tab to the top, among the pinned tabs', [2], 1, 'move'],
    ['a pinned tab where it is', [1], 2, 'stay'],
    ['a pinned tab after the last pinned tab', [1], 3, 'move'],
    ['a pinned tab after an unpinned tab', [1], 5, 'cancel'],
    ['a pinned tab at the end', [1], null, 'cancel'],
    ['an unpinned tab before a pinned tab', [4], 1, 'cancel'],
    ['an unpinned tab between pinned tabs', [4], 2, 'cancel'],
    ['an unpinned tab right after the pinned tabs', [4], 3, 'move'],
    ['an unpinned tab at the end', [3], null, 'move'],
  ])('%s', (_name, blockIds, before, expected) => {
    expect(action(decideDrop(request(list, blockIds, before), s))).toBe(expected);
  });

  it('a group goes only after the pinned tabs', () => {
    const g = strip([1, -1, true], [2, 9], [3, 9], [4]);
    const l = listOf(g);
    expect(action(decideDrop(request(l, [2, 3], 4, -1, 'group', 9), g))).toBe('stay');
    expect(action(decideDrop(request(l, [2, 3], 1, -1, 'group', 9), g))).toBe('cancel');
  });

  it('a pinned tab is never put into a group', () => {
    const g = strip([1, -1, true], [2, 9], [3, 9], [4]);
    expect(action(decideDrop(request(listOf(g), [1], 3, 9), g))).toBe('cancel');
  });

  it('a closed neighbour does not hide the boundary (R3): the pin of the one that stands is read', () => {
    // List: 1! 2 3 | 4; the tab dropped after 2; tab 3 is closed, 4 is pinned now: nothing unpinned may go before it.
    const l = listOf(strip([1, -1, true], [2], [3], [4], [5]));
    const tabs = strip([1, -1, true], [2], [4, -1, true], [5]);
    expect(action(decideDrop(request(l, [5], 4), tabs))).toBe('cancel');
  });
});

describe('every drop of every strip, against remove-then-insert', () => {
  /**
   * The result of putting `block` at gap `gap` of `rest` (remove, then insert: what `tabs.move` does) keeps the pinned tabs
   * first. Independent of the rules in `decideDrop`: it is Chrome's invariant itself.
   */
  const keepsPinnedFirst = (order: Array<{ pinned: boolean }>): boolean =>
    order.every((t, i) => !t.pinned || order.slice(0, i).every((p) => p.pinned));

  /** Decisions per strip size, rejected gaps included, from an independent enumeration of every pinned prefix, source and gap. */
  const decisionsOf: Record<number, number> = { 2: 19, 3: 61, 4: 145, 5: 290, 6: 518, 7: 854 };

  for (let n = 2; n <= 7; n++) {
    it(`a strip of ${n} tabs, every pinned prefix, every block, every gap`, () => {
      let checked = 0;
      let decided = 0;
      for (let pinned = 0; pinned <= n; pinned++) {
        for (let size = 1; size <= n; size++) {
          for (let start = 0; start + size <= n; start++) {
            // A single tab and a one-tab group are both sources of size one.
            for (const isGroup of size > 1 ? [true] : [false, true]) {
              const tabs = Array.from({ length: n }, (_, i) =>
                tab(i + 1, i, isGroup && i >= start && i < start + size ? 9 : -1, i < pinned),
              );
              const blockTabs = tabs.slice(start, start + size);
              if (isGroup && blockTabs.some((t) => t.pinned)) continue; // a group is never pinned
              const rest = tabs.filter((t) => !blockTabs.includes(t));
              for (let gap = 0; gap <= rest.length; gap++) {
                const expected = [...rest.slice(0, gap), ...blockTabs, ...rest.slice(gap)];
                const legal = keepsPinnedFirst(expected);
                const list = listOf(tabs);
                const before = gap === rest.length ? null : (rest[gap]!.id as number);
                const req = request(
                  list,
                  blockTabs.map((t) => t.id as number),
                  before,
                  -1,
                  isGroup ? 'group' : 'tab',
                  isGroup ? 9 : (blockTabs[0]!.id as number),
                );
                const plan = decideDrop(req, tabs);
                decided++;
                const label = JSON.stringify({ n, pinned, start, size, gap });
                if (!legal) {
                  expect({ label, action: plan.action }).toEqual({ label, action: 'cancel' });
                  continue;
                }
                expect({ label, action: plan.action }).toEqual({ label, action: gap === start ? 'stay' : 'move' });
                if (plan.action === 'move') {
                  // `tabs.move` / `tabGroups.move` to `target`: the block ends up at that index of the strip without it.
                  const result = [...rest.slice(0, plan.target), ...blockTabs, ...rest.slice(plan.target)];
                  expect({ label, result: result.map((t) => t.id) }).toEqual({
                    label,
                    result: expected.map((t) => t.id),
                  });
                }
                checked++;
              }
            }
          }
        }
      }
      expect(checked).toBeGreaterThan(0);
      expect(decided).toBe(decisionsOf[n]);
    });
  }
});

describe('planDrop reads the strip once', () => {
  it('reads the tabs of the window with one query and decides from them', async () => {
    const fake = installFakeChrome([{ id: 1 }, { id: 2 }, { id: 3 }]);
    const list = listOf(strip([1], [2], [3]));
    expect(await planDrop(request(list, [1], null))).toMatchObject({ action: 'move', target: 2 });
    expect(fake.tabs.query).toHaveBeenCalledTimes(1);
    expect(fake.tabs.query).toHaveBeenCalledWith({ currentWindow: true });
    expect(fake.tabs.get).not.toHaveBeenCalled();
    expect(fake.windows.getCurrent).not.toHaveBeenCalled();
  });

  it('does not rely on the order of the answer: the documentation promises none', async () => {
    const fake = installFakeChrome([{ id: 1 }, { id: 2 }, { id: 3 }, { id: 4 }]);
    const tabs = strip([1], [2], [3], [4]);
    (fake.tabs.query as jest.Mock).mockResolvedValueOnce([tabs[2], tabs[0], tabs[3], tabs[1]]);
    expect(await planDrop(request(listOf(tabs), [1], 4))).toMatchObject({ action: 'move', target: 2 });
  });

  it('a read that fails is logged and cancels the drop', async () => {
    const fake = installFakeChrome([{ id: 1 }, { id: 2 }]);
    (fake.tabs.query as jest.Mock).mockRejectedValueOnce(new Error('Tabs cannot be queried right now.'));
    expect(await planDrop(request(listOf(strip([1], [2])), [1], null))).toMatchObject({ action: 'cancel' });
    expect(logError).toHaveBeenCalledWith('DropTarget', expect.any(String), expect.any(Error));
  });

  it('a tab of another window is not in the strip: the drop of it is cancelled', async () => {
    const fake = installFakeChrome([{ id: 1 }, { id: 2 }, { id: 3 }]);
    fake.state.tabs.get(1)!.windowId = 2;
    expect(await planDrop(request(listOf(strip([1], [2], [3])), [1], null))).toMatchObject({ action: 'cancel' });
  });
});

describe('isStillPlaced: the tab is where the move put it', () => {
  // The drop put tab 4 between 2 and 3 (inside group 9); the move returned it ungrouped.
  const s = strip([1], [2, 9], [3, 9], [4], [5]);
  const req = request(listOf(s), [4], 3, 9);
  const moved = tab(4, 2, -1, false);
  /** Chrome's strip after the move, then `change`. */
  const after = async (change: (tabs: chrome.tabs.Tab[]) => chrome.tabs.Tab[]): Promise<boolean> => {
    installFake(change(strip([1], [2, 9], [4], [3, 9], [5])));
    return isStillPlaced(req, moved);
  };

  it('is true when nothing changed', async () => {
    expect(await after((t) => t)).toBe(true);
  });

  it('is true when a tab opened or closed elsewhere shifted the index', async () => {
    expect(await after((t) => [tab(9, 0), ...t.map((x) => ({ ...x, index: x.index + 1 }))])).toBe(true);
    expect(await after((t) => t.filter((x) => x.id !== 1).map((x, i) => ({ ...x, index: i })))).toBe(true);
  });

  it('is true when a tab beside it closed: the next one counts, as at the first read', async () => {
    expect(await after((t) => t.filter((x) => x.id !== 3).map((x, i) => ({ ...x, index: i })))).toBe(true);
    expect(await after((t) => t.filter((x) => x.id !== 2).map((x, i) => ({ ...x, index: i })))).toBe(true);
  });

  it.each([
    [
      'pinned',
      (t: chrome.tabs.Tab[]) =>
        strip(
          [4, -1, true],
          ...t.filter((x) => x.id !== 4).map((x): [number, number, boolean] => [x.id as number, x.groupId, x.pinned]),
        ),
    ],
    ['moved away', () => strip([1], [2, 9], [3, 9], [5], [4])],
    ['put in another group', () => strip([1], [2, 9], [4, 7], [3, 9], [5])],
    ['gone', () => strip([1], [2, 9], [3, 9], [5])],
    ['the group closed', () => strip([1], [2], [4], [3], [5])],
    ['a tab opened right beside it', () => strip([1], [2, 9], [8], [4], [3, 9], [5])],
  ])('is false when it was %s', async (_name, change) => {
    installFake(change(strip([1], [2, 9], [4], [3, 9], [5])));
    expect(await isStillPlaced(req, moved)).toBe(false);
  });

  it('is false, and logged, when the strip cannot be read', async () => {
    const fake = installFake(strip([1], [2, 9], [4], [3, 9], [5]));
    (fake.tabs.query as jest.Mock).mockRejectedValueOnce(new Error('Tabs cannot be queried right now.'));
    expect(await isStillPlaced(req, moved)).toBe(false);
    expect(logError).toHaveBeenCalled();
  });
});
