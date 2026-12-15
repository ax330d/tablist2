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
import { recordCalls, rowIds, rowSelector, windowTabIds } from './helpers/tabs';
import { holdNextCall, releaseHold, waitHeld } from './helpers/hold';
import { placeNow } from './helpers/drag';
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

/** Resolves when the page has had an answer for every one of `ids` after the first `since` answers. */
function waitAnswered(read: () => Promise<unknown[]>, ids: number[], since: number): Promise<void> {
  const deadline = Date.now() + 30_000;
  const check = async (): Promise<void> => {
    const answered = (await read()).slice(since);
    if (ids.every((id) => answered.includes(id))) return;
    if (Date.now() > deadline)
      throw new Error(`No answer for all of ${ids.join(', ')}; answered: ${answered.join(', ')}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
    return check();
  };
  return check();
}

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
    s.expectConsoleError(/Cannot read tab/);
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
      const reads = await recordAnswers(page, ['tabs.get']);
      await page.keyboard.press('Enter');
      await waitAnswered(reads, [b, c, d, e], 0);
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
    const reads = await recordAnswers(page, ['tabs.get']);
    await holdNextCall(page, 'tabs.move', 'after'); // Chrome has moved the tab; its answer (ungrouped) is held
    try {
      await page.keyboard.press('Enter');
      await waitHeld(page);
      await s.run(async (id, g) => void (await chrome.tabs.group({ tabIds: [id], groupId: g })), a, newer);
      expect(await groupOf(a)).toBe(newer);
      const seen = (await reads()).length;
      await releaseHold(page);
      await waitAnswered(reads, [a], seen); // the drop's re-read of the tab; only microtasks are left
      expect(await calls()).toEqual([]);
      expect(await groupOf(a)).toBe(newer);
      expect(await groupOf(x)).toBe(target);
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
