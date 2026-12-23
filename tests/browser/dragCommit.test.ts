/**
 * The drop is committed against Chrome's order as it is when the drop is made, not against the page's list (M6 Drag
 * review round 2, Astra's findings 1, 2, 7 and 13; docs/design.md §5). Every test makes the page's list lag Chrome the way
 * the real world does: a `windows.getCurrent` of an event handler is held (`hold.ts`), so the row of a tab that closed or
 * left the window is still in the list when the drop is made. A "nothing was sent" assertion waits for the answers of
 * the drop's own reads (`recordAnswers`): after the last one only microtasks remain, so a call that the drop would make
 * has been made when the test process looks. The last test is the regression matrix of Astra's review: every place a
 * tab or a group can be dropped at, keyboard, ordinary Chrome.
 */
import type { Page } from 'puppeteer';
import { type Session, startSession } from './helpers/session';
import { seedGroup, seedTabs, seedWindow } from './helpers/seed';
import {
  CHROME_READS,
  CHROME_STORAGE_WRITES,
  CHROME_WRITES,
  enterWithNoMarker,
  recordCalls,
  rowIds,
  rowSelector,
  windowTabIds,
  writesOf,
} from './helpers/tabs';
import { holdNextCall, releaseHold, waitHeld } from './helpers/hold';
import { freezeEvents, unfreezeEvents, waitForFrozenEvent } from './helpers/events';
import { placeNow, waitForGlides, waitForTransitions } from './helpers/drag';
import { waitForValue, waitUntil } from './helpers/wait';

let s: Session;

beforeAll(async () => {
  s = await startSession();
});
afterAll(async () => {
  await s?.close();
});
beforeEach(async () => {
  await s.reset();
});

const chromeOrder = (): Promise<number[]> =>
  s.run(async () => (await chrome.tabs.query({ currentWindow: true })).map((t) => t.id as number));
const groupOf = (id: number): Promise<number> => s.run(async (id) => (await chrome.tabs.get(id)).groupId, id);

/** Opens the page once the row of the last of `ids` is there. */
async function openList(ids: number[]): Promise<Page> {
  const { page } = await s.openPage();
  await waitUntil(page, (id) => !!document.querySelector(`[data-tab-id="${id}"]`), ids.at(-1)!);
  return page;
}

/** `d` on a row or a group header; returns when the drop box is shown. */
async function startKeyboard(page: Page, selector: string): Promise<void> {
  await page.focus(selector);
  await page.keyboard.press('d');
  await waitUntil(page, () => !!document.querySelector('.drop-placeholder'));
}

/** Arrow key until the box is between `prev` and `next` (`t<id>`, `g<id>`, `-`), at most 12 presses; the place is read after each. */
async function arrowTo(page: Page, key: 'ArrowUp' | 'ArrowDown', prev: string, next: string): Promise<void> {
  for (let i = 0; i < 12; i++) {
    const place = await placeNow(page);
    if (place?.prev === prev && place.next === next) return;
    await page.keyboard.press(key);
  }
  expect(await placeNow(page)).toMatchObject({ prev, next });
}

/**
 * Records the answers (resolved or rejected) of the page's calls to the given `chrome.*` methods, from the moment of the
 * answer. The page's own `await` of such a call continues after this record is written, so when the test reads an answer
 * the page has only microtasks left to do with it.
 * @returns A function that reads the first arguments of the answered calls so far.
 */
async function recordAnswers(page: Page, paths: string[]): Promise<() => Promise<unknown[]>> {
  await page.evaluate((list: string[]) => {
    const w = window as unknown as { answered?: unknown[] };
    w.answered = [];
    for (const path of list) {
      const parts = path.split('.');
      const method = parts.pop() as string;
      const api = parts.reduce((o: any, k) => o[k], chrome as any);
      const real = api[method].bind(api);
      api[method] = (...args: unknown[]) => {
        const note = () => w.answered!.push(args[0]);
        return real(...args).then(
          (value: unknown) => {
            note();
            return value;
          },
          (err: unknown) => {
            note();
            throw err;
          },
        );
      };
    }
  }, paths);
  return () => page.evaluate(() => (window as unknown as { answered: unknown[] }).answered);
}

/** Resolves when the page has had more than `since` answers of the calls `recordAnswers` watches. */
const waitAnswerAfter = (page: Page, since: number): Promise<void> =>
  waitUntil(page, (n) => (window as unknown as { answered: unknown[] }).answered.length > n, since);

describe('the source is read from Chrome before it is moved (finding 1)', () => {
  test('a tab that left for another window while the list still shows it is not moved back into this strip', async () => {
    const ids = await seedTabs(s, ['A', 'B', 'C', 'D']);
    const other = await seedWindow(s, 'Other');
    await seedTabs(s, ['P', 'Q', 'R', 'S'], other.windowId);
    const [a, , , d] = ids as [number, number, number, number];
    const page = await openList(ids);
    await startKeyboard(page, rowSelector(a));
    await arrowTo(page, 'ArrowDown', `t${ids[2]}`, `t${d}`);
    const mine = await chromeOrder();
    await holdNextCall(page, 'windows.getCurrent', 'before');
    try {
      await s.run(async (id, w) => void (await chrome.tabs.move(id, { index: 0, windowId: w })), a, other.windowId);
      await waitHeld(page);
      const there = await windowTabIds(s, other.windowId);
      expect(there[0]).toBe(a);
      expect(await page.$(rowSelector(a))).not.toBeNull(); // the list still shows it: the detach handler is held
      const moves = await recordCalls(page, ['tabs.move', 'tabGroups.move']);
      await page.keyboard.press('Enter');
      // The drop was cancelled and asked for the list again: the row goes while the detach handler is still held.
      await waitUntil(page, (id) => !document.querySelector(`[data-tab-id="${id}"]`), a);
      expect(await moves()).toEqual([]);
      expect(await windowTabIds(s, other.windowId)).toEqual(there);
      expect(await chromeOrder()).toEqual(mine.filter((id) => id !== a));
    } finally {
      await releaseHold(page);
    }
  });
});

describe('the drop goes where the tab next to the box is now (finding 2)', () => {
  test('a closed tab that the list still shows before the box does not count: E lands between A and C', async () => {
    const ids = await seedTabs(s, ['A', 'B', 'C', 'D', 'E']);
    const [a, b, c, d, e] = ids as [number, number, number, number, number];
    const page = await openList(ids);
    const driver = (await chromeOrder())[0]!;
    const seeded = (): Promise<number[]> =>
      chromeOrder().then((order) => order.filter((id) => id === driver || ids.includes(id))); // other tabs (this page's own, the slow mode's cover page) are not the test's
    await startKeyboard(page, rowSelector(e));
    await arrowTo(page, 'ArrowUp', `t${b}`, `t${c}`);
    await holdNextCall(page, 'windows.getCurrent', 'before');
    try {
      await s.run(async (id) => void (await chrome.tabs.remove(id)), b);
      await waitHeld(page);
      expect(await page.$(rowSelector(b))).not.toBeNull(); // still listed
      await page.keyboard.press('Enter');
      await waitForValue(seeded, [driver, a, e, c, d]);
    } finally {
      await releaseHold(page);
    }
  });
});

describe('a drop that changes nothing in Chrome arms nothing (finding 7)', () => {
  test('a group dropped where it already is in Chrome, then members swapped by somebody else: the list follows', async () => {
    const ids = await seedTabs(s, ['A', 'B', 'C', 'D', 'E']);
    const [a, b, c, d, e] = ids as [number, number, number, number, number];
    const g = await seedGroup(s, [b, c], 'Pair');
    const page = await openList(ids);
    await startKeyboard(page, `[data-group-id="${g}"] .tab-group-header`);
    await arrowTo(page, 'ArrowDown', `t${d}`, `t${e}`);
    const driver = (await chromeOrder())[0]!;
    await holdNextCall(page, 'windows.getCurrent', 'before');
    try {
      // Chrome moves D in front of the group; the list still shows D after it, so the box is "after D" in the list and
      // "between D and E" in Chrome's strip, where the group already is.
      await s.run(async (id) => void (await chrome.tabs.move(id, { index: 2 })), d);
      await waitHeld(page);
      const moves = await recordCalls(page, ['tabGroups.move']);
      await recordAnswers(page, ['tabs.query']);
      await page.keyboard.press('Enter');
      await waitAnswerAfter(page, 0); // the drop's one read of the strip; only microtasks are left
      expect(await moves()).toEqual([]); // the group is where the box is: nothing to ask Chrome for
      await page.evaluate(() => document.querySelectorAll('.data-container').forEach((r) => ((r as any).stale = true)));
      await releaseHold(page);
      // The held event renders the list again: new rows, none of them marked.
      await waitUntil(page, () => ![...document.querySelectorAll('.data-container')].some((r) => (r as any).stale));
      await s.run(async (b, c) => void (await chrome.tabs.move(c, { index: (await chrome.tabs.get(b)).index })), b, c);
      const strip = await chromeOrder();
      expect(strip.filter((id) => ids.includes(id))).toEqual([a, d, c, b, e]);
      expect(strip[0]).toBe(driver);
      await waitForValue(() => rowIds(page), strip); // the swap is a change of the list, not an echo of the drop
    } finally {
      await releaseHold(page);
    }
  });
});

describe('a group change is made only if the tab is still as the move left it (finding 13)', () => {
  test('a tab put into another group while the drop waits for its move result is not put into the dropped place', async () => {
    const [a, x, y, p, q] = (await seedTabs(s, ['A', 'X', 'Y', 'P', 'Q'])) as [number, number, number, number, number];
    const target = await seedGroup(s, [x, y], 'Target');
    const newer = await seedGroup(s, [p, q], 'Newer');
    const page = await openList([a, x, y, p, q]);
    await startKeyboard(page, rowSelector(a));
    await arrowTo(page, 'ArrowDown', `t${y}`, '-'); // the end of the group Target: Chrome puts the tab after the group
    const calls = await recordCalls(page, ['tabs.group', 'tabs.ungroup']);
    const reads = await recordAnswers(page, ['tabs.query']);
    await holdNextCall(page, 'tabs.move', 'after'); // Chrome has moved the tab; its answer (ungrouped) is held
    try {
      await page.keyboard.press('Enter');
      await waitHeld(page);
      await s.run(async (id, g) => void (await chrome.tabs.group({ tabIds: [id], groupId: g })), a, newer);
      expect(await groupOf(a)).toBe(newer);
      const seen = (await reads()).length;
      await releaseHold(page);
      await waitAnswerAfter(page, seen); // the drop's second read of the strip; only microtasks are left
      expect(await calls()).toEqual([]);
      expect(await groupOf(a)).toBe(newer);
      expect(await groupOf(x)).toBe(target);
    } finally {
      await releaseHold(page);
    }
  });

  // The last tab of a group dropped right behind it: only its group changes, no move comes first.
  test.each(['put into another group', 'pinned'] as const)(
    'a tab %s while a drop that moves nothing waits for its read of the strip is left alone',
    async (change) => {
      const [a, b, p, q] = (await seedTabs(s, ['A', 'B', 'P', 'Q'])) as [number, number, number, number];
      const old = await seedGroup(s, [a, b], 'Old');
      const newer = await seedGroup(s, [p, q], 'Newer');
      const page = await openList([a, b, p, q]);
      await startKeyboard(page, rowSelector(b));
      await arrowTo(page, 'ArrowDown', `g${old}`, `g${newer}`);
      const calls = await recordCalls(page, ['tabs.move', 'tabs.group', 'tabs.ungroup']);
      const reads = await recordAnswers(page, ['tabs.query']);
      await holdNextCall(page, 'tabs.query', 'after'); // Chrome has answered: B is in the old group; the answer is held
      try {
        await page.keyboard.press('Enter');
        await waitHeld(page);
        await freezeEvents(page);
        if (change === 'pinned') await s.run(async (id) => void (await chrome.tabs.update(id, { pinned: true })), b);
        else await s.run(async (id, g) => void (await chrome.tabs.group({ tabIds: [id], groupId: g })), b, newer);
        await waitForFrozenEvent(page);
        const state = (): Promise<[number, boolean]> =>
          s.run(async (id) => chrome.tabs.get(id).then((t): [number, boolean] => [t.groupId, t.pinned]), b);
        const changed = await state();
        const seen = (await reads()).length;
        await releaseHold(page);
        // The drop has read again (only microtasks are left), or it has made a call, which is the failure.
        await waitForValue(async () => (await calls()).length > 0 || (await reads()).length > seen, true);
        expect(await calls()).toEqual([]);
        expect(await state()).toEqual(changed);
      } finally {
        await unfreezeEvents(page);
        await releaseHold(page);
      }
    },
  );
});

/** The first Chrome call of a drop: its one read of the window's tabs (`planDrop`). */
const FIRST_READ = 'tabs.query';

/** Marks every row; a render builds new rows, so "no row is marked" after a drop means the list was read again. */
const markRows = (page: Page): Promise<void> =>
  page.evaluate(() => document.querySelectorAll('.data-container').forEach((r) => ((r as any).stale = true)));
/** Resolves when the list has been drawn again since `markRows` (rows exist, none is marked). */
const waitForListRead = (page: Page): Promise<void> =>
  waitUntil(page, () => {
    const rows = [...document.querySelectorAll('.data-container')];
    return rows.length > 0 && !rows.some((r) => (r as any).stale);
  });
/** `order` with `moved` (in their order) taken out and put right after `anchor`. */
const putAfter = (order: number[], moved: number[], anchor: number): number[] => {
  const rest = order.filter((id) => !moved.includes(id));
  const at = rest.indexOf(anchor) + 1;
  return [...rest.slice(0, at), ...moved, ...rest.slice(at)];
};
/** The tabs of the strip that the test seeded, and the driver (other tabs: this page, the slow mode's cover page). */
const seededOf = async (ids: number[]): Promise<number[]> => {
  const driver = (await chromeOrder())[0]!;
  return (await chromeOrder()).filter((id) => id === driver || ids.includes(id));
};

// Round 6 (Astra's re-review, R1 to R3): the drop is decided from one complete read of the strip, taken when the drop is
// made, against the whole list as the page showed it. Whenever the strip is not the list in the dragged tabs or in the
// two tabs the box is between (their group, their pin, their being side by side), nothing is moved and the list is read
// again. Each test changes Chrome while the page's event handlers are held (`freezeEvents`), so the list still shows the
// old strip at the drop.
describe('the drop is made only if the strip is as the list shows it (round 6, R1 to R3)', () => {
  const growth = [
    ['a group of two that grew at its head', [1, 2], 0],
    ['a group of two that grew at its tail', [1, 2], 3],
    ['a group of one that grew at its head', [1], 0],
    ['a group of one that grew at its tail', [1], 2],
  ] as const;

  test.each(growth)('R1: %s: nothing is moved and the list is read again', async (_name, members, joiner) => {
    const ids = await seedTabs(s, ['A', 'B', 'C', 'D', 'E', 'F', 'G']);
    const g = await seedGroup(
      s,
      members.map((i) => ids[i]!),
      'Dragged',
    );
    const page = await openList(ids);
    await startKeyboard(page, `[data-group-id="${g}"] .tab-group-header`);
    await arrowTo(page, 'ArrowDown', `t${ids[4]}`, `t${ids[5]}`);
    await freezeEvents(page);
    try {
      await s.run(async (id, g) => void (await chrome.tabs.group({ tabIds: [id], groupId: g })), ids[joiner]!, g);
      await waitForFrozenEvent(page);
      const before = await chromeOrder();
      expect(await page.$$eval('.dragging-group .data-container', (rows) => rows.length)).toBe(members.length); // the list shows the old group
      const moves = await recordCalls(page, ['tabGroups.move', 'tabs.move']);
      await markRows(page);
      await page.keyboard.press('Enter');
      await waitForListRead(page);
      expect(await moves()).toEqual([]);
      expect(await chromeOrder()).toEqual(before);
    } finally {
      await unfreezeEvents(page);
    }
  });

  // Frozen: the page has not heard of the closure, the box is still in the empty wrapper and the drop's own read finds the
  // group gone; the list is read again. Plain: since round 7 (F1) the page takes the empty wrapper out when Chrome says the
  // group is gone, and the box goes with it, so the Enter that follows finds no box: nothing is sent and the drag ends.
  test.each(['frozen', 'plain'] as const)(
    'R2: the last tab of the target group closes (%s): the dropped tab is not moved',
    async (mode) => {
      // The source E is in a group of its own (with F, and G is the canary): a call that takes it out or moves it after the
      // Enter shows in the recorded calls, and in plain mode the canary closed after the Enter orders the reading behind them.
      const ids = await seedTabs(s, ['A', 'B', 'C', 'D', 'E', 'F', 'G']);
      const [, , c, , e, , canary] = ids as [number, number, number, number, number, number, number];
      const group = await seedGroup(s, [c], 'Only');
      const own = await seedGroup(s, [e, ids[5]!], 'Source');
      const page = await openList(ids);
      await startKeyboard(page, rowSelector(e));
      await arrowTo(page, 'ArrowUp', '-', `t${c}`); // just inside the start of the group
      if (mode === 'frozen') await freezeEvents(page);
      // Plain: reads are recorded too (no Chrome call at all after the Enter); frozen: the drop's own read is expected.
      const calls = await recordCalls(
        page,
        mode === 'plain' ? [...CHROME_WRITES, ...CHROME_READS, ...CHROME_STORAGE_WRITES] : CHROME_WRITES,
      );
      try {
        await s.run(async (id) => void (await chrome.tabs.remove(id)), c);
        if (mode === 'frozen') await waitForFrozenEvent(page);
        else await waitUntil(page, (g) => !document.querySelector(`[data-group-id="${g}"]`), group); // the box went with the wrapper
        const before = await chromeOrder();
        await markRows(page);
        if (mode === 'frozen') {
          await page.keyboard.press('Enter');
          await waitForListRead(page);
        } else {
          // The source's group folds and the focus is moved on (Tab): the reset must bring it to the group's header, the
          // row is inert there (round 11, finding 20). The folded group's content is inert, so Tab goes to the canary.
          await waitForGlides(page); // a gliding header is not where the click lands
          await page.click(`[data-group-id="${own}"] .tab-group-header`);
          await waitUntil(
            page,
            (g) => !!document.querySelector(`[data-group-id="${g}"].collapsed .tab-group-content[inert]`),
            own,
          );
          await waitForTransitions(page);
          await page.keyboard.press('Tab');
          expect(await page.evaluate(() => (document.activeElement as HTMLElement | null)?.dataset['tabId'])).toBe(
            String(canary),
          );
          await enterWithNoMarker(s, page, calls, e, canary, own);
        }
        expect(writesOf(await calls())).toEqual([]);
        expect(await groupOf(e)).toBe(own);
        expect(await chromeOrder()).toEqual(mode === 'plain' ? before.filter((id) => id !== canary) : before);
      } finally {
        if (mode === 'frozen') await unfreezeEvents(page);
      }
    },
  );

  test.each(['around the gap', 'out of the gap'] as const)(
    'R2: a group formed (or dissolved) at the gap: nothing is moved (%s)',
    async (kind) => {
      const ids = await seedTabs(s, ['A', 'B', 'C', 'D', 'E', 'F']);
      const [, b, c, d, , f] = ids as [number, number, number, number, number, number];
      if (kind === 'out of the gap') await seedGroup(s, [c, d], 'Pair');
      const page = await openList(ids);
      await startKeyboard(page, rowSelector(f));
      // 'around': the box is between B and C in the list; 'out of': first in the group [C D], before C.
      if (kind === 'around the gap') await arrowTo(page, 'ArrowUp', `t${b}`, `t${c}`);
      else await arrowTo(page, 'ArrowUp', '-', `t${c}`);
      await freezeEvents(page);
      try {
        if (kind === 'around the gap') await seedGroup(s, [b, c], 'Fresh');
        else await s.run(async (id) => void (await chrome.tabs.ungroup(id)), c);
        await waitForFrozenEvent(page);
        const before = await chromeOrder();
        const calls = await recordCalls(page, ['tabs.move', 'tabs.group', 'tabs.ungroup']);
        await markRows(page);
        await page.keyboard.press('Enter');
        await waitForListRead(page);
        expect(await calls()).toEqual([]);
        expect(await chromeOrder()).toEqual(before);
        expect(await groupOf(f)).toBe(-1);
      } finally {
        await unfreezeEvents(page);
      }
    },
  );

  test('R3: a closed neighbour does not hide that a tab beside the gap was pinned: nothing is moved', async () => {
    const ids = await seedTabs(s, ['A', 'B', 'C', 'D', 'E', 'F']);
    const [, b, c, , e, f] = ids as [number, number, number, number, number, number];
    const page = await openList(ids);
    await startKeyboard(page, rowSelector(f));
    await arrowTo(page, 'ArrowUp', `t${b}`, `t${c}`);
    await freezeEvents(page);
    try {
      await s.run(
        async (b, c, e) => {
          await chrome.tabs.remove(c);
          await chrome.tabs.update(b, { pinned: true });
          await chrome.tabs.update(e, { pinned: true });
        },
        b,
        c,
        e,
      );
      await waitForFrozenEvent(page);
      const before = await chromeOrder();
      const calls = await recordCalls(page, ['tabs.move']);
      await markRows(page);
      await page.keyboard.press('Enter');
      await waitForListRead(page);
      expect(await calls()).toEqual([]);
      expect(await chromeOrder()).toEqual(before);
    } finally {
      await unfreezeEvents(page);
    }
  });

  test('R3: a pinned tab dropped where the neighbour before the gap was unpinned and the one after moved away: nothing is moved', async () => {
    const ids = await seedTabs(s, ['A', 'B', 'C', 'D', 'E', 'F']);
    const [a, b, c] = ids as [number, number, number, number, number, number];
    await s.run(
      async (ids) => {
        for (const id of ids) await chrome.tabs.update(id, { pinned: true });
      },
      [a, b, c],
    );
    const page = await openList(ids);
    await startKeyboard(page, rowSelector(a));
    await arrowTo(page, 'ArrowDown', `t${b}`, `t${c}`);
    await freezeEvents(page);
    try {
      await s.run(
        async (b, c) => {
          await chrome.tabs.remove(b);
          await chrome.tabs.update(c, { pinned: false });
          await chrome.tabs.move(c, { index: 4 });
        },
        b,
        c,
      );
      await waitForFrozenEvent(page);
      const before = await chromeOrder();
      const calls = await recordCalls(page, ['tabs.move']);
      await markRows(page);
      await page.keyboard.press('Enter');
      await waitForListRead(page);
      expect(await calls()).toEqual([]);
      expect(await chromeOrder()).toEqual(before);
    } finally {
      await unfreezeEvents(page);
    }
  });

  test('control: a tab opened and another closed far from the gap do not cancel the drop', async () => {
    const ids = await seedTabs(s, ['A', 'B', 'C', 'D', 'E', 'F']);
    const [a, b, c, , , f] = ids as [number, number, number, number, number, number];
    const page = await openList(ids);
    await startKeyboard(page, rowSelector(f));
    await arrowTo(page, 'ArrowUp', `t${b}`, `t${c}`);
    await freezeEvents(page);
    try {
      await s.run(async (a) => {
        await chrome.tabs.remove(a);
        await chrome.tabs.create({ url: 'about:blank', active: false, index: 0 });
      }, a);
      await waitForFrozenEvent(page);
      await page.keyboard.press('Enter');
      const driverAndSeeded = async (): Promise<number[]> =>
        (await chromeOrder()).filter((id) => ids.includes(id) && id !== a);
      await waitForValue(driverAndSeeded, [b, f, c, ...ids.slice(3, 5)]);
    } finally {
      await unfreezeEvents(page);
    }
  });
});

// Round 6 (R4, R5a, R5b): drops reach Chrome one at a time, and a drop never acts on a strip that something else has changed
// since its own read.
describe('a drop never overwrites a newer change (round 6, R4, R5)', () => {
  const answers = ['pin', 'move away', 'close the group', 'nothing'] as const;

  test.each(answers)('R4: the answer of the move is late and the tab was changed meanwhile (%s)', async (change) => {
    const [a, x, y, p, q] = (await seedTabs(s, ['A', 'X', 'Y', 'P', 'Q'])) as [number, number, number, number, number];
    const target = await seedGroup(s, [x, y], 'Target');
    await seedGroup(s, [p, q], 'Newer');
    const page = await openList([a, x, y, p, q]);
    await startKeyboard(page, rowSelector(a));
    await arrowTo(page, 'ArrowDown', `t${y}`, '-'); // the end of the group Target
    const calls = await recordCalls(page, ['tabs.group', 'tabs.ungroup']);
    const reads = await recordAnswers(page, ['tabs.query', 'tabs.get']);
    await holdNextCall(page, 'tabs.move', 'after'); // Chrome has moved the tab; the answer (ungrouped, unpinned) is held
    try {
      await page.keyboard.press('Enter');
      await waitHeld(page);
      await freezeEvents(page); // the list lags Chrome, and no render of the page answers a read in the drop's place
      if (change === 'pin') await s.run(async (id) => void (await chrome.tabs.update(id, { pinned: true })), a);
      if (change === 'move away') await s.run(async (id) => void (await chrome.tabs.move(id, { index: -1 })), a);
      if (change === 'close the group') await s.run(async (x, y) => void (await chrome.tabs.remove([x, y])), x, y);
      if (change !== 'nothing') await waitForFrozenEvent(page);
      const seen = (await reads()).length;
      await releaseHold(page);
      await waitAnswerAfter(page, seen); // the drop's second read; only microtasks are left
      if (change === 'nothing') {
        await waitForValue(() => groupOf(a), target);
        expect((await calls()).map((c) => c.path)).toEqual(['tabs.group']);
      } else {
        expect(await calls()).toEqual([]);
        expect(await groupOf(a)).toBe(-1);
        if (change === 'pin') expect(await s.run(async (id) => (await chrome.tabs.get(id)).pinned, a)).toBe(true);
      }
    } finally {
      await unfreezeEvents(page);
      await releaseHold(page);
    }
  });

  test.each(['tab', 'group'] as const)(
    'R4: a second drop made while the first one waits for Chrome is made after it, and the last one counts (%s)',
    async (kind) => {
      const ids = await seedTabs(s, ['A', 'B', 'C', 'D', 'E', 'F']);
      const [a, b, c, d, e, f] = ids as [number, number, number, number, number, number];
      const g = kind === 'group' ? await seedGroup(s, [a, b], 'Pair') : null;
      const page = await openList(ids);
      const source = g === null ? rowSelector(a) : `[data-group-id="${g}"] .tab-group-header`;
      const moved = g === null ? [a] : [a, b];
      await startKeyboard(page, source);
      await arrowTo(page, 'ArrowDown', `t${c}`, `t${d}`);
      await holdNextCall(page, FIRST_READ, 'after');
      try {
        await page.keyboard.press('Enter');
        await waitHeld(page);
        await waitUntil(page, () => !document.querySelector('.dragging, .dragging-group'));
        await startKeyboard(page, source);
        await arrowTo(page, 'ArrowDown', `t${e}`, `t${f}`);
        await page.keyboard.press('Enter');
        await releaseHold(page);
        const order = await chromeOrder();
        const expected = putAfter(order, moved, e);
        await waitForValue(
          () => seededOf(ids),
          expected.filter((id) => id === order[0] || ids.includes(id)),
        );
        await waitForValue(() => rowIds(page), await chromeOrder());
      } finally {
        await releaseHold(page);
      }
    },
  );

  test.each(['tab', 'group'] as const)(
    'R5a: the list is drawn again between the drop and the answer of Chrome: it is read again at the end (%s)',
    async (kind) => {
      const ids = await seedTabs(s, ['A', 'B', 'C', 'D', 'E', 'F', 'G']);
      const [a, b, c, d, , , last] = ids as [number, number, number, number, number, number, number];
      const g = kind === 'group' ? await seedGroup(s, [a, b], 'Pair') : null;
      const page = await openList(ids);
      await startKeyboard(page, g === null ? rowSelector(a) : `[data-group-id="${g}"] .tab-group-header`);
      await arrowTo(page, 'ArrowDown', `t${c}`, `t${d}`);
      await holdNextCall(page, FIRST_READ, 'after');
      try {
        await page.keyboard.press('Enter');
        await waitHeld(page);
        await s.run(async (id) => void (await chrome.tabs.move(id, { index: -1 })), last);
        const now = await chromeOrder();
        await waitForValue(() => rowIds(page), now); // the list is drawn again from the strip: the dropped tab is back at the top
        await releaseHold(page);
        const expected = putAfter(now, g === null ? [a] : [a, b], c);
        await waitForValue(chromeOrder, expected);
        await waitForValue(() => rowIds(page), expected);
      } finally {
        await releaseHold(page);
      }
    },
  );

  test('R5b: a move that Chrome puts elsewhere than asked leaves no entry that swallows the next real move', async () => {
    const ids = await seedTabs(s, ['A', 'B', 'C', 'D', 'E', 'F']);
    const [a, b, c, , , f] = ids as [number, number, number, number, number, number];
    const page = await openList(ids);
    const driver = (await chromeOrder())[0]!;
    await startKeyboard(page, rowSelector(f));
    await arrowTo(page, 'ArrowUp', `t${driver}`, `t${a}`); // index 1
    const answered = await recordAnswers(page, ['tabs.move']);
    await holdNextCall(page, 'tabs.move', 'before');
    try {
      await page.keyboard.press('Enter');
      await waitHeld(page);
      // Two tabs pinned while the call is held: Chrome keeps pinned tabs first, so it puts F at index 2, not at 1.
      await s.run(
        async (b, c) => {
          await chrome.tabs.update(b, { pinned: true });
          await chrome.tabs.update(c, { pinned: true });
        },
        b,
        c,
      );
      await releaseHold(page);
      await waitAnswerAfter(page, 0);
      expect((await answered()).length).toBe(1);
      const clamped = await chromeOrder();
      await waitForValue(() => rowIds(page), clamped); // the list was read again
      // Within the 500 ms an echo of the drop was expected: the real move of F to index 1 is somebody else's.
      await s.run(
        async (b, c, f) => {
          // The last pinned tab first: an unpinned tab that is not at the boundary is moved to it, which is an event of its own.
          await chrome.tabs.update(c, { pinned: false });
          await chrome.tabs.update(b, { pinned: false });
          await chrome.tabs.move(f, { index: 1 });
        },
        b,
        c,
        f,
      );
      const final = await chromeOrder();
      expect(final.indexOf(f)).toBe(1);
      await waitForValue(() => rowIds(page), final);
    } finally {
      await releaseHold(page);
    }
  });
});

describe('every place a tab or a group can be dropped at (regression matrix of the review)', () => {
  const cases = [
    ['loose-before', 0],
    ['loose-after', 6],
    ['member-other-group', 4],
    ['whole-group', 4],
  ] as const;

  test.each(cases)('%s', async (kind, sourceIndex) => {
    const failures: string[] = [];
    const slots =
      kind === 'whole-group'
        ? (['before-group', 'after-group'] as const)
        : (['before-group', 'group-first', 'group-middle', 'group-last', 'after-group'] as const);
    for (const slot of slots) {
      s.assertPagesClean(); // the reset forgets the pages opened so far, and the check after the test sees only the last
      await s.reset();
      const ids = await seedTabs(s, ['A', 'B', 'C', 'D', 'E', 'F', 'G']);
      const [, b, c, d, , f] = ids as [number, number, number, number, number, number, number];
      const g = await seedGroup(s, [b, c], 'Target');
      const h = await seedGroup(s, [ids[4]!, f], 'Second');
      const page = await openList(ids);
      const old = await chromeOrder();
      const wholeGroup = kind === 'whole-group';
      const source = ids[sourceIndex]!;
      await startKeyboard(page, wholeGroup ? `[data-group-id="${h}"] .tab-group-header` : rowSelector(source));
      const next =
        slot === 'before-group'
          ? `g${g}`
          : slot === 'after-group'
            ? `t${d}`
            : slot === 'group-first'
              ? `t${b}`
              : slot === 'group-middle'
                ? `t${c}`
                : '-';
      const inGroup = slot.startsWith('group-');
      let reached = false;
      for (let i = 0; i < 30 && !reached; i++) {
        const place = await placeNow(page);
        const group = await page.evaluate(() =>
          document.querySelector('.drop-placeholder')?.closest('.tab-group-container')?.getAttribute('data-group-id'),
        );
        // The group the box is in must be the target group: the end of the dragged tab's own group looks the same.
        reached = place?.next === next && (inGroup ? group === String(g) : !group);
        if (!reached) await page.keyboard.press('ArrowDown');
      }
      expect(reached).toBe(true);
      const moved = wholeGroup ? [source, f] : [source];
      const rest = old.filter((id) => !moved.includes(id));
      const at =
        slot === 'before-group' || slot === 'group-first'
          ? rest.indexOf(b)
          : slot === 'group-middle'
            ? rest.indexOf(c)
            : rest.indexOf(d);
      const expected = [...rest.slice(0, at), ...moved, ...rest.slice(at)];
      const ungrouped = -1;
      const shouldGroup = wholeGroup ? h : inGroup ? g : ungrouped;
      await page.keyboard.press('Enter');
      await waitUntil(page, () => !document.querySelector('.drop-placeholder'));
      // Chrome's answer is the end of the drop: wait for the order (and the group) the drop must produce.
      await waitForValue(chromeOrder, expected);
      await waitForValue(() => groupOf(source), shouldGroup);
      const final = await chromeOrder();
      if (JSON.stringify(final) !== JSON.stringify(expected))
        failures.push(JSON.stringify({ kind, slot, expected, final }));
    }
    expect(failures).toEqual([]);
  });
});
