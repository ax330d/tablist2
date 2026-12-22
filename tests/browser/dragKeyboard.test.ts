/**
 * The keyboard drag steps through the places of the page as it is at each key press (M6 step 4): between two presses a tab
 * closes, a group folds, a tab is pinned or a row is hidden, and the next press goes on from where the placeholder is
 * without an error. Real Chrome and real keys; the unit tests (tests/unit/lib/keyboardDrag.test.ts) cover the order of the
 * places. Each test reads the placeholder's place from the page and, where it matters, the order Chrome has after the drop.
 */
import type { KeyInput, Page } from 'puppeteer';
import { type Session, startSession } from './helpers/session';
import { pageUrl, seedGroup, seedTabs } from './helpers/seed';
import {
  CHROME_READS,
  CHROME_STORAGE_WRITES,
  CHROME_WRITES,
  EVERY_CHROME_WRITE,
  barrierByClosing,
  enterWithNoMarker,
  type RecordedCall,
  recordCalls,
  rowIds,
  rowSelector,
  writesOf,
} from './helpers/tabs';
import { glideCalls, holdGlides, placeNow, waitForGlides, waitForTransitions } from './helpers/drag';
import {
  startsWithin100ms,
  waitForFoldWrites,
  waitForGroupRemovalHandled,
  waitForMembershipHandled,
  watchEventHandlers,
  watchGroupRemoval,
} from './helpers/events';
import { waitForValue, waitUntil } from './helpers/wait';

let s: Session;
let page: Page;
let ids: number[];

beforeAll(async () => {
  s = await startSession();
});
afterAll(async () => {
  await s?.close();
});

const chromeOrder = (): Promise<number[]> =>
  s.run(async () => (await chrome.tabs.query({ currentWindow: true })).map((t) => t.id as number));
const press = (key: KeyInput): Promise<void> => page.keyboard.press(key);

/** What follows the placeholder among the rows that are shown: `t<id>`, `g`, `end` or `end-of-group`; `none` without one. */
const whereIs = (): Promise<string> =>
  page.evaluate(() => {
    const marker = document.querySelector('.drop-placeholder');
    if (!marker) return 'none';
    let next = marker.nextElementSibling;
    while (next?.classList.contains('hidden')) next = next.nextElementSibling;
    if (next) return (next as HTMLElement).dataset['tabId'] ? `t${(next as HTMLElement).dataset['tabId']}` : 'g';
    return marker.parentElement?.id === 'tabs-container' ? 'end' : 'end-of-group';
  });
const t = (id: number): string => `t${id}`;

async function startDrag(tabId: number): Promise<void> {
  await page.focus(rowSelector(tabId));
  await press('d');
  await waitUntil(page, () => !!document.querySelector('.drop-placeholder'));
}

/** Waits until Chrome and the list show the same `expected` order. */
async function expectOrder(expected: number[]): Promise<void> {
  await waitForValue(chromeOrder, expected);
  await waitForValue(() => rowIds(page), expected);
}

beforeEach(async () => {
  await s.reset();
  ids = await seedTabs(s, ['A', 'B', 'C', 'D', 'E']);
  ({ page } = await s.openPage());
  await waitUntil(page, (id) => !!document.querySelector(`[data-tab-id="${id}"]`), ids[4]!);
});

test('a tab that closes between two presses: the next press goes on from where the placeholder is, and the drop lands there', async () => {
  const [a, b, c, d] = ids as [number, number, number, number, number];
  await startDrag(a);
  await press('ArrowDown');
  expect(await whereIs()).toBe(t(c)); // after A is before B, one step on is before C
  await s.run(async (id) => void (await chrome.tabs.remove(id)), b);
  await waitUntil(page, (id) => !document.querySelector(`[data-tab-id="${id}"]`), b);
  await press('ArrowDown');
  expect(await whereIs()).toBe(t(d));
  const before = await chromeOrder();
  await press('Enter');
  const rest = before.filter((id) => id !== a);
  await expectOrder([...rest.slice(0, rest.indexOf(c) + 1), a, ...rest.slice(rest.indexOf(c) + 1)]);
});

test('a group that folds while the placeholder is in it: the placeholder leaves it and no place is inside it', async () => {
  const [a, b, c, d] = ids as [number, number, number, number, number];
  const group = await seedGroup(s, [b, c], 'G');
  await waitUntil(page, (g) => !!document.querySelector(`[data-group-id="${g}"] .data-container`), group);
  await startDrag(a);
  await press('ArrowDown'); // after A is before the group: one step on is inside it, before B
  expect(await whereIs()).toBe(t(b));
  await waitForGlides(page); // a gliding header is not where the click would land
  await page.click(`[data-group-id="${group}"] .tab-group-header`);
  await waitUntil(
    page,
    (g) => !!document.querySelector(`[data-group-id="${g}"].collapsed .tab-group-content[inert]`),
    group,
  );
  await press('ArrowDown');
  expect(await whereIs()).toBe(t(d)); // from after A (before the folded group), one step on: past the folded group
  const seen: string[] = [];
  for (let i = 0; i < 6; i++) {
    seen.push(await whereIs());
    expect(
      await page.evaluate(() => !!document.querySelector('.drop-placeholder')?.closest('.tab-group-content')),
    ).toBe(false);
    await press('ArrowDown');
  }
  expect(seen).not.toContain(t(b));
  expect(seen).not.toContain(t(c));
  expect(seen).not.toContain('end-of-group');
  await press('Escape');
});

// Finding 8 (M6 Drag review, round 9): the dragged tab's own group folds. The folded group stands in for the dragged row,
// so the next arrow starts from the place right after that group and takes one step, as it does from after the source.
describe("the dragged tab's own group folds (round 9, finding 8)", () => {
  type Tab = { id: number; index: number; groupId: number; pinned: boolean };
  const strip = (): Promise<Tab[]> =>
    s.run(async () =>
      (await chrome.tabs.query({ currentWindow: true })).map((x) => ({
        id: x.id as number,
        index: x.index,
        groupId: x.groupId,
        pinned: x.pinned,
      })),
    );

  /** Seeds F and G and moves them right behind E: other tabs of the window (the page's own, the slow mode's cover tab) come after G. */
  async function seedFG(after: number): Promise<[number, number]> {
    const [f, g] = (await seedTabs(s, ['F', 'G'])) as [number, number];
    await s.run(
      async (tabs, last) => {
        const index = (await chrome.tabs.get(last)).index;
        await chrome.tabs.move(tabs, { index: index + 1 });
      },
      [f, g],
      after,
    );
    await waitForValue(() => rowIds(page), await chromeOrder());
    return [f, g];
  }

  /** A B [C D E] F G, D dragged, the group folded by a click on its header and settled; returns the ids and the group. */
  async function foldedAfterStart(
    fold = true,
    second = false,
  ): Promise<Record<'a' | 'b' | 'c' | 'd' | 'e' | 'f' | 'g' | 'group' | 'other', number>> {
    const [a, b, c, d, e] = ids as [number, number, number, number, number];
    const [f, g] = await seedFG(e);
    const group = await seedGroup(s, [c, d, e], 'G');
    await waitUntil(page, (id) => !!document.querySelector(`[data-tab-id="${id}"]`), g);
    await waitUntil(
      page,
      (id, last) => !!document.querySelector(`[data-group-id="${id}"] [data-tab-id="${last}"]`),
      group,
      e,
    );
    let other = -1; // `second`: F and G in a group of their own, made before the drag (a group made during it redraws the list)
    if (second) {
      other = await seedGroup(s, [f, g], 'H');
      await waitUntil(
        page,
        (id, last) => !!document.querySelector(`[data-group-id="${id}"] [data-tab-id="${last}"]`),
        other,
        g,
      );
    }
    await waitForTransitions(page);
    await startDrag(d);
    await waitForGlides(page); // a gliding header is not where the click would land
    if (fold) await foldByClick(group);
    return { a, b, c, d, e, f, g, group, other };
  }

  /** Clicks a group's header and waits until the group is folded, `inert` and the motion over. */
  async function foldByClick(group: number): Promise<void> {
    await page.click(`[data-group-id="${group}"] .tab-group-header`);
    await waitUntil(
      page,
      (id) => !!document.querySelector(`[data-group-id="${id}"].collapsed .tab-group-content[inert]`),
      group,
    );
    await waitForTransitions(page);
  }

  /** Waits until the marker is placed after an arrow: in the list, outside every folded group, no glide running. */
  async function waitForMarker(): Promise<void> {
    await waitUntil(page, () => {
      const m = document.querySelector('.drop-placeholder');
      return !!m && !m.closest('.tab-group-content[inert]');
    });
    await waitForGlides(page);
  }

  /**
   * The whole strip after the drop of `source` (round 11, finding 18): `before`, every tab of the window as it was before the
   * key, with only `source` taken out and put right behind `after`, in `group` (-1: loose). Chrome's strip (ids, groups, pins,
   * in order) and the list's rows must both be exactly that, so another tab in the gap, or any other tab moved, fails.
   */
  async function expectMove(before: Tab[], source: number, after: number, group: number): Promise<void> {
    const rest = before.filter((x) => x.id !== source);
    rest.splice(rest.findIndex((x) => x.id === after) + 1, 0, {
      ...before.find((x) => x.id === source)!,
      groupId: group,
    });
    const expected = rest.map(({ id, groupId, pinned }) => ({ id, groupId, pinned }));
    const inOrder = async () =>
      (await strip()).sort((x, y) => x.index - y.index).map(({ id, groupId, pinned }) => ({ id, groupId, pinned }));
    await waitForValue(inOrder, expected);
    await waitForValue(
      () => rowIds(page),
      expected.map((x) => x.id),
    );
    // Round 11, finding 21: the list must show Chrome's strip too, row by row: the id, the group the row is in (the
    // nearest `.tab-group-container`, -1 for none) and the pin flag. A row in the wrong box, or marked pinned, is wrong.
    await waitForValue(() => rowTriples(), expected);
    await waitUntil(page, () => !document.querySelector('.dragging'));
  }

  /** The rows of the list in page order, as `{ id, groupId, pinned }` (the shape of `expected` in `expectMove`). */
  const rowTriples = (): Promise<Pick<Tab, 'id' | 'groupId' | 'pinned'>[]> =>
    page.$$eval('.data-container[data-tab-id]', (rows) =>
      rows.map((r) => ({
        id: Number((r as HTMLElement).dataset['tabId']),
        groupId: Number(r.closest('.tab-group-container')?.getAttribute('data-group-id') ?? -1),
        pinned: (r as HTMLElement).dataset['pinned'] === 'true',
      })),
    );

  // Finding 16 (M6 Drag review, round 10): after a keyboard drop, Escape or a refused Enter, the focus goes to the dragged
  // row, or to the header of the folded group the row is in (the row is inert there). The fold had given the focus to that
  // header; when the user moved it away (Tab, a click on blank space, a click on another header), the reset focused the
  // inert row, which does nothing, and the next `d` took the row the focus had been left on.
  const FOCUS_LEAVES: [string, () => Promise<void>][] = [
    ['Tab moves the focus to the next row', () => press('Tab')],
    [
      'a click on blank space puts the focus on the body',
      () =>
        page.evaluate(() => ({ w: innerWidth, h: innerHeight })).then(({ w, h }) => page.mouse.click(w - 150, h - 120)),
    ],
  ];
  const ENDS: [string, KeyInput][] = [
    ['Escape', 'Escape'],
    ['a refused Enter', 'Enter'],
  ];

  async function expectHeaderHasFocus(group: number): Promise<void> {
    expect(
      await page.evaluate(
        (id) => document.activeElement === document.querySelector(`[data-group-id="${id}"] .tab-group-header`),
        group,
      ),
    ).toBe(true);
  }

  async function endDragAndCheck(key: KeyInput, group: number, before: Tab[]): Promise<void> {
    const calls = await recordCalls(page, CHROME_WRITES);
    await press(key);
    await waitUntil(page, () => !document.querySelector('.dragging'));
    await waitForTransitions(page);
    expect(await calls()).toEqual([]);
    expect(await strip()).toEqual(before);
    await waitForValue(
      () => rowIds(page),
      before.map((x) => x.id),
    );
    await expectHeaderHasFocus(group);
    await press('d');
    await waitUntil(
      page,
      (id) => document.querySelector('.dragging-group')?.getAttribute('data-group-id') === String(id),
      group,
    );
    await press('Escape');
  }

  describe.each(ENDS)('finding 16: %s after the focus left the folded source group', (_end, key) => {
    test.each(FOCUS_LEAVES)('%s', async (_name, leave) => {
      const { group } = await foldedAfterStart();
      await leave();
      expect(await page.evaluate(() => document.activeElement?.classList.contains('tab-group-header'))).toBe(false);
      await endDragAndCheck(key, group, await strip());
    });

    test('a click on another group header (which folds it) moves the focus there', async () => {
      const { group, other } = await foldedAfterStart(true, true);
      await foldByClick(other);
      expect(await page.evaluate((id) => !!document.activeElement?.closest(`[data-group-id="${id}"]`), other)).toBe(
        true,
      );
      await endDragAndCheck(key, group, await strip());
    });
  });

  test('control: the group open, the focus moved away, Escape: the focus is back on the dragged row', async () => {
    const { d } = await foldedAfterStart(false);
    await press('Tab');
    expect(await page.evaluate(() => (document.activeElement as HTMLElement | null)?.dataset['tabId'])).not.toBe(
      String(d),
    );
    await press('Escape');
    await waitUntil(page, () => !document.querySelector('.dragging'));
    expect(await page.evaluate(() => (document.activeElement as HTMLElement | null)?.dataset['tabId'])).toBe(String(d));
  });

  test('ArrowDown then Enter: the group stands in for D, so D goes after F (A B [C E] F D G)', async () => {
    const { d, f } = await foldedAfterStart();
    const before = await strip();
    await press('ArrowDown');
    await waitForMarker();
    await press('Enter');
    await expectMove(before, d, f, -1);
  });

  test('ArrowUp then Enter: D leaves the group and goes before it (A B D [C E] F G)', async () => {
    const { b, d } = await foldedAfterStart();
    const before = await strip();
    await press('ArrowUp');
    await waitForMarker();
    await press('Enter');
    await expectMove(before, d, b, -1);
  });

  test('guard: Enter straight after the fold cancels, no tab moves and the focus is not on the body', async () => {
    await foldedAfterStart();
    const before = await strip();
    await press('Enter');
    await waitUntil(page, () => !document.querySelector('.dragging'));
    expect(await page.evaluate(() => document.activeElement === document.body)).toBe(false);
    await waitForTransitions(page);
    expect(await strip()).toEqual(before);
  });

  test('guard: a marker moved to the gap between F and G survives the fold and Enter drops D there', async () => {
    const [, , c, d, e] = ids as [number, number, number, number, number];
    const [f, g] = await seedFG(e);
    const group = await seedGroup(s, [c, d, e], 'G');
    await waitUntil(
      page,
      (id, last) => !!document.querySelector(`[data-group-id="${id}"] [data-tab-id="${last}"]`),
      group,
      e,
    );
    await waitUntil(page, (id) => !!document.querySelector(`[data-tab-id="${id}"]`), g);
    await waitForTransitions(page);
    await startDrag(d);
    for (let i = 0; i < 30 && (await whereIs()) !== t(g); i++) await press('ArrowDown');
    expect(await whereIs()).toBe(t(g));
    await waitForGlides(page);
    await page.click(`[data-group-id="${group}"] .tab-group-header`);
    await waitUntil(
      page,
      (id) => !!document.querySelector(`[data-group-id="${id}"].collapsed .tab-group-content[inert]`),
      group,
    );
    await waitForTransitions(page);
    expect(await whereIs()).toBe(t(g));
    const before = await strip();
    await press('Enter');
    await expectMove(before, d, f, -1);
  });
});

test('a tab pinned between two presses moves the boundary: the wrap round the end skips the places before it', async () => {
  // The first row of the window is not one of the seeded tabs; pinning it sends no move, so the rows stay as they are.
  const first = (await rowIds(page))[0]!;
  const second = (await rowIds(page))[1]!;
  await startDrag(ids[0]!);
  for (let i = 0; i < 30 && (await whereIs()) !== 'end'; i++) await press('ArrowDown');
  expect(await whereIs()).toBe('end');
  await s.run(async (id) => void (await chrome.tabs.update(id, { pinned: true })), first);
  await waitUntil(
    page,
    (id) => document.querySelector(`[data-tab-id="${id}"]`)?.getAttribute('data-pinned') === 'true',
    first,
  );
  await press('ArrowDown'); // the first place was before the first row; that tab is pinned now, so it is the one after it
  expect(await whereIs()).toBe(t(second));
  await press('Escape');
});

test('a row hidden between two presses is no place', async () => {
  await s.run(async () => void (await chrome.storage.sync.set({ hide_tablist: true })));
  const [a, b] = ids as [number, number, number, number, number];
  await page.reload();
  await waitUntil(page, (id) => !!document.querySelector(`[data-tab-id="${id}"]`), ids[4]!);
  const c = ids[2]!;
  await startDrag(a); // before B
  // B becomes a TabList page: Hide TabList hides its row
  await s.run(async (id) => void (await chrome.tabs.update(id, { url: 'chrome://newtab/' })), b);
  await waitUntil(page, (id) => !!document.querySelector(`[data-tab-id="${id}"].hidden`), b);
  await press('ArrowDown');
  expect(await whereIs()).toBe(t(ids[3]!)); // from before B (now hidden, the place before C), one step on is before D
  await press('ArrowUp');
  await press('ArrowUp');
  expect(await whereIs()).toBe(t(a)); // before the first row, not before the hidden B
  expect(c).toBeGreaterThan(0);
  await press('Escape');
});

// Finding 11 (M6 Drag review, round 4): the focus after a keyboard drop. A group's focus was lost (the container has no
// tabindex), so `d` did nothing after it; the header has the focus now, and a tab's row keeps it.
test('a group dropped with the keyboard: the focus is on its header and `d` starts the next drag at once', async () => {
  const [, b, c] = ids as [number, number, number, number, number];
  const group = await seedGroup(s, [b, c], 'G');
  await waitUntil(page, (g) => !!document.querySelector(`[data-group-id="${g}"] .data-container`), group);
  const header = `[data-group-id="${group}"] .tab-group-header`;
  await page.focus(header);
  await press('d');
  await waitUntil(page, () => !!document.querySelector('.drop-placeholder'));
  await press('ArrowDown'); // from its own place, one place on
  const before = await chromeOrder();
  await press('Enter');
  await waitForValue(() => chromeOrder().then((order) => order.join() !== before.join()), true);
  await waitUntil(page, () => !document.querySelector('.dragging-group'));
  expect(await page.evaluate(() => document.activeElement?.className)).toBe('tab-group-header');
  await press('d');
  await waitUntil(page, () => !!document.querySelector('.dragging-group'));
  await press('Escape');
});

test('a tab dropped with the keyboard keeps the focus on its row', async () => {
  const [a] = ids as [number, number, number, number, number];
  await startDrag(a);
  await press('ArrowDown');
  await press('Enter');
  await waitUntil(page, () => !document.querySelector('.dragging'));
  expect(await page.evaluate(() => (document.activeElement as HTMLElement | null)?.dataset['tabId'])).toBe(String(a));
});

// Finding 15: Escape took the box out while the glide that `d` started was still running, so the row after it was drawn
// 59 px off its place until the glide ended. The glides are held at their start, as in dragMotion.test.ts, so the state
// after Escape is read at once; every glide must be gone and the rows at their layout place.
test('Escape takes the box out and the rows it pushed are at their place at once', async () => {
  const [a, b] = ids as [number, number, number, number, number];
  await holdGlides(page);
  await page.focus(rowSelector(a));
  await press('d');
  await waitUntil(page, () => !!document.querySelector('.drop-placeholder'));
  expect((await glideCalls(page)).length).toBeGreaterThan(0);
  expect(await page.evaluate(() => document.getAnimations().filter((x) => x.id === 'glide').length)).toBeGreaterThan(0);
  await press('Escape');
  await waitUntil(page, () => !document.querySelector('.dragging'));
  expect(await page.evaluate(() => document.getAnimations().filter((x) => x.id === 'glide').length)).toBe(0);
  const gap = (id: number) =>
    page.evaluate((id) => {
      const row = document.querySelector<HTMLElement>(`[data-tab-id="${id}"]`)!;
      return Math.round(row.getBoundingClientRect().top - row.offsetTop + window.scrollY);
    }, id);
  expect(await gap(b)).toBe(await gap(a)); // both are drawn at their layout place: the same offset
});

// Round 6, R7 (Astra's re-review): a drop into or out of a group changes the tab's group, and the page's handler of that
// event used to take the line out of the list and put it back, which dropped the focus to the body; the next `d` then did
// nothing. The line is already in its place, so it is left alone.
describe('the focus after a drop that changes the group (round 6, R7)', () => {
  test.each([
    ['into a group', 'enter'],
    ['out of a group', 'exit'],
  ] as const)(
    '%s: the line has the focus again when the membership event is handled, and the next d starts a drag',
    async (_name, way) => {
      const [a, b, c, d] = ids as [number, number, number, number, number];
      const group = await seedGroup(s, [b, c], 'Pair');
      await waitUntil(page, (g) => !!document.querySelector(`[data-group-id="${g}"] .data-container`), group);
      const source = way === 'enter' ? a : c;
      await startDrag(source);
      for (let i = 0; i < 12; i++) {
        const place = await placeNow(page);
        const there =
          way === 'enter'
            ? place?.prev === t(c) && place.next === '-'
            : place?.prev === `g${group}` && place.next === t(d);
        if (there) break;
        await press('ArrowDown');
      }
      await watchEventHandlers(page);
      await press('Enter');
      await waitForMembershipHandled(page, source);
      await waitForValue(() => rowIds(page), await chromeOrder());
      await waitForGlides(page);
      expect(await page.evaluate(() => document.activeElement?.getAttribute('data-tab-id'))).toBe(String(source));
      await press('d');
      await waitUntil(page, () => !!document.querySelector('.drop-placeholder'));
      await press('Escape');
    },
  );
});

// Round 7, F1 (Astra's round 6 check): when the drop takes the only tab out of its group, Chrome removes the group and the
// page redrew the whole list about 0.1 s later; the row with the focus was replaced, the focus fell to the body and `d`
// did nothing. Now only the empty group's box goes. "No redraw" is read from the page's own calls: a redraw starts with
// `windows.getCurrent` in the debounce timer the removal's handler set, which runs before a timer set after it
// (`startsWithin100ms`); the old row node, kept with a mark, must be the one in the page and the one with the focus.
describe('the focus after a drop that empties the group (round 7, F1)', () => {
  let more: number[];
  let group: number;
  let other: number;

  beforeEach(async () => {
    more = await seedTabs(s, ['F', 'G']);
    await waitUntil(page, (id) => !!document.querySelector(`[data-tab-id="${id}"]`), more[1]!);
    const [, , c, , e] = ids as [number, number, number, number, number];
    group = await seedGroup(s, [c], 'Only');
    other = await seedGroup(s, [e, more[0]!], 'Pair');
    await waitUntil(page, (g) => !!document.querySelector(`[data-group-id="${g}"] .data-container`), other);
  });

  /** Presses ArrowDown until the placeholder is between the named rows (`t<id>`, `g<id>`, `-`). */
  async function arrowTo(prev: string, next: string): Promise<void> {
    for (let i = 0; i < 20; i++) {
      const place = await placeNow(page);
      if (place?.prev === prev && place.next === next) return;
      await press('ArrowDown');
    }
    throw new Error(`the placeholder did not come between ${prev} and ${next}`);
  }

  test.each([
    ['just outside the group, the index unchanged', 'out'],
    ['farther down, between two rows of the list', 'down'],
    ['between the two rows of another group', 'into'],
  ] as const)(
    '%s: the same row has the focus, the list is not redrawn, and the next d starts a drag',
    async (_n, where) => {
      const [, , c, d, e] = ids as [number, number, number, number, number];
      const f = more[0]!;
      await startDrag(c);
      if (where === 'out') await arrowTo(`g${group}`, t(d));
      else if (where === 'down') await arrowTo(t(d), `g${other}`);
      else await arrowTo(t(e), t(f));
      await page.evaluate((id) => {
        for (const row of document.querySelectorAll('.data-container')) (row as any).kept = true;
        (document.querySelector(`[data-tab-id="${id}"]`) as any).kept = 'source';
      }, c);
      await watchEventHandlers(page);
      await watchGroupRemoval(page);
      await press('Enter');
      await waitForMembershipHandled(page, c);
      await waitForGroupRemovalHandled(page);
      const { started, queries } = await startsWithin100ms(page);
      expect({ started, queries }).toEqual({ started: 0, queries: 0 });
      await waitForValue(() => rowIds(page), await chromeOrder());
      await waitForGlides(page);
      expect(await page.evaluate((g) => !!document.querySelector(`[data-group-id="${g}"]`), group)).toBe(false);
      expect(
        await page.evaluate(() => {
          const row = document.activeElement as any;
          return [row?.dataset?.tabId, row?.kept];
        }),
      ).toEqual([String(c), 'source']);
      expect(
        await page.evaluate(() => [...document.querySelectorAll('.data-container')].every((r) => (r as any).kept)),
      ).toBe(true);
      await press('d');
      await waitUntil(page, () => !!document.querySelector('.drop-placeholder'));
      await press('Escape');
    },
  );

  // A drag in progress when an empty group's box goes: it goes on (the redraw used to end it). Design §5: the marker that
  // was in the box leaves with it, and the next arrow starts after the dragged row.
  test('a drag in progress: the group the marker is in empties, the drag goes on and the next arrow starts after the dragged row', async () => {
    const [a, b, c, d] = ids as [number, number, number, number, number];
    await startDrag(a);
    await arrowTo('-', t(c)); // first place inside [C]
    await watchEventHandlers(page);
    await watchGroupRemoval(page);
    await s.run(async (id) => void (await chrome.tabs.remove(id)), c);
    await waitUntil(page, (g) => !document.querySelector(`[data-group-id="${g}"]`), group);
    await waitForGroupRemovalHandled(page);
    expect(await startsWithin100ms(page)).toEqual({ started: 0, queries: 0 });
    expect(await page.evaluate(() => !!document.querySelector('.drop-placeholder'))).toBe(false);
    expect(await page.evaluate(() => !!document.querySelector('.dragging'))).toBe(true);
    await press('ArrowDown'); // after A is before B; one step on is before D (C is gone)
    expect(await whereIs()).toBe(t(d));
    const before = (await chromeOrder()).filter((id) => id !== a);
    await press('Enter');
    await waitUntil(page, () => !document.querySelector('.dragging'));
    await waitForValue(chromeOrder, [
      ...before.slice(0, before.indexOf(b) + 1),
      a,
      ...before.slice(before.indexOf(b) + 1),
    ]);
  });

  // Enter with no marker in the list: nothing is moved and the drag ends. The source is in a group of its own and the
  // page's calls are recorded from before the removal: a call after Enter (a move, a group or an ungroup of the source) would
  // show in the list of calls, and the canary closed afterwards orders the check behind every call the page had started.
  test('Enter after the marker left with its group moves nothing and ends the drag', async () => {
    const [a, b, c, d] = ids as [number, number, number, number, number];
    const own = await seedGroup(s, [a, b], 'Source');
    await waitUntil(page, (g) => !!document.querySelector(`[data-group-id="${g}"] .data-container`), own);
    await startDrag(a);
    await arrowTo('-', t(c));
    await watchEventHandlers(page);
    await watchGroupRemoval(page);
    const calls = await recordCalls(page, [...CHROME_WRITES, ...CHROME_READS, ...CHROME_STORAGE_WRITES]);
    const before = await chromeOrder();
    await s.run(async (id) => void (await chrome.tabs.remove(id)), c);
    await waitUntil(page, (g) => !document.querySelector(`[data-group-id="${g}"]`), group);
    await waitForGroupRemovalHandled(page);
    // The focus is moved to another row: the reset must bring it back to the source (round 11, finding 20).
    await page.focus(rowSelector(d));
    expect(await page.evaluate(() => (document.activeElement as HTMLElement | null)?.dataset['tabId'])).toBe(String(d));
    await enterWithNoMarker(s, page, calls, a, more[1]!);
    expect(writesOf(await calls())).toEqual([]);
    expect(await s.run(async (id) => (await chrome.tabs.get(id)).groupId, a)).toBe(own);
    expect(await chromeOrder()).toEqual(before.filter((id) => id !== c && id !== more[1]));
  });
});

// Finding 19 (M6 Drag review, round 11 check): a tab that goes to a TabList page is hidden by Hide TabList (`.hidden`, a
// zero box) when the tab's address changes. A keyboard drag of that row ended only when the row left the page, so the drag
// went on with a marker and a dimmed row nobody could see, and the next key moved or ended it. Now the drag ends with the
// hiding: the marker goes, the row looks as before, nothing is sent to Chrome and the focus stays where the user put it.
describe('a dragged row hidden by Hide TabList (round 11 check, finding 19)', () => {
  type Slot = { id: number; groupId: number; pinned: boolean };
  let canary: number;
  const slots = (): Promise<Slot[]> =>
    s.run(async () =>
      (await chrome.tabs.query({ currentWindow: true })).map((x) => ({
        id: x.id as number,
        groupId: x.groupId,
        pinned: x.pinned,
      })),
    );

  async function openWith(hide: boolean): Promise<void> {
    await s.run(
      async (hide) => void (await chrome.storage.sync.set({ hide_tablist: hide, keep_one_tablist: false })),
      hide,
    );
    [canary] = (await seedTabs(s, ['F'])) as [number];
    await page.reload();
    await waitUntil(page, (id) => !!document.querySelector(`[data-tab-id="${id}"]`), canary);
  }

  /** `d` on `source`, arrows until the marker is right before `before`. */
  async function dragUntil(source: number, before: number): Promise<void> {
    await startDrag(source);
    for (let i = 0; i < 12 && (await whereIs()) !== t(before); i++) await press('ArrowDown');
    expect(await whereIs()).toBe(t(before));
  }

  /** The tab goes to the new tab page (the user types it in the tab's address bar). */
  const goToTabList = (id: number): Promise<void> =>
    s.run(async (id) => void (await chrome.tabs.update(id, { url: 'chrome://newtab/' })), id);

  /** Marks the row so that the test can tell the same node from another; focuses it. */
  async function focusRow(id: number): Promise<void> {
    await page.focus(rowSelector(id));
    await page.evaluate(() => ((document.activeElement as any).kept = 'focus'));
  }

  async function expectNoDragLook(): Promise<void> {
    expect(await page.evaluate(() => !!document.querySelector('.drop-placeholder'))).toBe(false);
    expect(await page.evaluate(() => !!document.querySelector('.dragging, .dragging-group'))).toBe(false);
    expect(
      await page.evaluate(
        () =>
          [...document.querySelectorAll<HTMLElement>('.data-container, .tab-group-container')].filter(
            (r) => r.style.opacity !== '' && r.style.opacity !== '1',
          ).length,
      ),
    ).toBe(0);
  }

  const keptHasFocus = (): Promise<boolean> => page.evaluate(() => (document.activeElement as any)?.kept === 'focus');

  /**
   * The recorder of every Chrome write, started after the drag's set-up and before the tab goes to TabList (round 12
   * check, finding 23): the hiding and the end of the drag are inside its interval.
   */
  const recordEveryWrite = (): ReturnType<typeof recordCalls> => recordCalls(page, EVERY_CHROME_WRITE);

  /**
   * Waits until the row is hidden and the drag has ended, and checks that nothing was recorded yet: before any click,
   * focus or key, the cancellation made no Chrome write (a mute, a stored value, a move).
   */
  async function expectCleanEnd(calls: () => Promise<RecordedCall[]>, id: number): Promise<void> {
    await waitUntil(page, (id) => !!document.querySelector(`[data-tab-id="${id}"].hidden`), id);
    await waitUntil(page, () => !document.querySelector('.dragging, .dragging-group, .drop-placeholder'));
    expect(await calls()).toEqual([]);
    await expectNoDragLook();
  }

  /**
   * Esc, or Enter with the focus on the page body: nothing is sent, the strip is as it was, and `d` on `row` drags it.
   * `calls` is the recorder of `recordEveryWrite`, `mark` the number of calls it held when the key's interval began
   * (after any fold writes that the test's own clicks set off). The only call the interval may hold is the page's close
   * of the canary, which is the barrier itself.
   */
  async function endWith(
    key: KeyInput,
    before: Slot[],
    row: number,
    calls: () => Promise<RecordedCall[]>,
    mark: number,
  ): Promise<void> {
    if (key === 'Enter') {
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
      const { w, h } = await page.evaluate(() => ({ w: innerWidth, h: innerHeight }));
      await page.mouse.click(w - 150, h - 120);
      expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true);
    }
    await press(key);
    if (key === 'Escape') expect(await keptHasFocus()).toBe(true);
    await barrierByClosing(s, page, canary);
    expect((await calls()).slice(mark)).toEqual([{ path: 'tabs.remove', firstArg: canary }]);
    expect(await slots()).toEqual(before.filter((x) => x.id !== canary));
    await expectNoDragLook();
    await page.focus(rowSelector(row));
    await press('d');
    await waitUntil(page, (id) => document.querySelector('.dragging')?.getAttribute('data-tab-id') === String(id), row);
    await press('Escape');
  }

  test.each(['Escape', 'Enter'] as const)(
    '(a) a loose row hidden while dragged, then %s: nothing is sent',
    async (key) => {
      const [, b, , , e] = ids as [number, number, number, number, number];
      await openWith(true);
      const before = await slots();
      await dragUntil(b, e);
      await focusRow(e);
      const calls = await recordEveryWrite();
      await goToTabList(b);
      await expectCleanEnd(calls, b);
      expect(await keptHasFocus()).toBe(true);
      await endWith(key, before, e, calls, 0);
    },
  );

  test.each(['Escape', 'Enter'] as const)(
    '(b) its group folded, the row hidden, the group opened again, then %s',
    async (key) => {
      const [, b, c, , e] = ids as [number, number, number, number, number];
      const group = await seedGroup(s, [b, c], 'G');
      await waitUntil(page, (g) => !!document.querySelector(`[data-group-id="${g}"] .data-container`), group);
      await openWith(true);
      await waitForTransitions(page);
      const before = await slots();
      await startDrag(b);
      await waitForGlides(page);
      const header = `[data-group-id="${group}"] .tab-group-header`;
      await page.click(header);
      await waitUntil(page, (g) => !!document.querySelector(`[data-group-id="${g}"].collapsed`), group);
      await waitForTransitions(page);
      await waitForFoldWrites(page);
      const calls = await recordEveryWrite();
      await goToTabList(b);
      await expectCleanEnd(calls, b);
      await page.click(header);
      await waitUntil(page, (g) => !document.querySelector(`[data-group-id="${g}"].collapsed`), group);
      await waitForTransitions(page);
      await waitForFoldWrites(page);
      await focusRow(e);
      await expectNoDragLook();
      await endWith(key, before, e, calls, (await calls()).length);
    },
  );

  // Finding 24 (round 12 check): the cancellation must not move the focus to the folded group's header. The focus is on
  // D, a row outside the group, before the tab goes to TabList, and the next `d` must take D, with no click or focus call
  // in between.
  test('(e) its group folded and the focus on the row after it: the hiding leaves the focus on that same row', async () => {
    const [, b, c, d] = ids as [number, number, number, number, number];
    const group = await seedGroup(s, [b, c], 'G');
    await waitUntil(page, (g) => !!document.querySelector(`[data-group-id="${g}"] .data-container`), group);
    await openWith(true);
    await waitForTransitions(page);
    const before = await slots();
    await startDrag(b);
    await waitForGlides(page);
    await page.click(`[data-group-id="${group}"] .tab-group-header`);
    await waitUntil(page, (g) => !!document.querySelector(`[data-group-id="${g}"].collapsed`), group);
    await waitForTransitions(page);
    await waitForFoldWrites(page);
    await press('Tab');
    const focusIsD = (): Promise<boolean> =>
      page.evaluate((id) => {
        const el = document.activeElement as (HTMLElement & { kept?: string }) | null;
        return el === document.querySelector(`.data-container[data-tab-id="${id}"]`) && el?.kept === 'focus';
      }, d);
    expect(await page.evaluate((id) => document.activeElement?.getAttribute('data-tab-id') === String(id), d)).toBe(
      true,
    );
    await page.evaluate(() => ((document.activeElement as any).kept = 'focus'));
    const calls = await recordEveryWrite();
    await goToTabList(b);
    await expectCleanEnd(calls, b);
    expect(await focusIsD()).toBe(true);
    await press('d');
    await waitUntil(page, (id) => document.querySelector('.dragging')?.getAttribute('data-tab-id') === String(id), d);
    await press('Escape');
    await barrierByClosing(s, page, canary);
    expect(await calls()).toEqual([{ path: 'tabs.remove', firstArg: canary }]);
    expect(await slots()).toEqual(before.filter((x) => x.id !== canary));
  });

  test('(c) control, Hide TabList off: the drag goes on after the same navigation, and Enter drops the row', async () => {
    const [, b, , d, e] = ids as [number, number, number, number, number];
    await openWith(false);
    const before = await slots();
    await dragUntil(b, e);
    await goToTabList(b);
    await waitForValue(
      () => s.run(async (id) => ((await chrome.tabs.get(id)).url ?? '').startsWith('chrome://newtab'), b),
      true,
    );
    // The page has handled the update that would hide the row with the setting on: its row shows the new address.
    await waitUntil(
      page,
      (id) =>
        !!document
          .querySelector(`[data-tab-id="${id}"] .text-container-url`)
          ?.textContent?.startsWith('chrome://newtab'),
      b,
    );
    await press('ArrowUp');
    await press('ArrowDown');
    expect(await whereIs()).toBe(t(e));
    expect(await page.evaluate((id) => !!document.querySelector(`[data-tab-id="${id}"].dragging`), b)).toBe(true);
    await press('Enter');
    const rest = before.filter((x) => x.id !== b);
    rest.splice(
      rest.findIndex((x) => x.id === d) + 1,
      0,
      before.find((x) => x.id === b)!,
    );
    await waitForValue(slots, rest);
    await waitForValue(
      () => rowIds(page),
      rest.map((x) => x.id),
    );
    await waitUntil(page, () => !document.querySelector('.dragging'));
    expect(await page.evaluate(() => (document.activeElement as HTMLElement | null)?.dataset['tabId'])).toBe(String(b));
  });

  test('(d) the tab opens an ordinary page again: its row is shown at full opacity and `d` on it drags it', async () => {
    const [, b, , , e] = ids as [number, number, number, number, number];
    await openWith(true);
    await dragUntil(b, e);
    await goToTabList(b);
    await waitUntil(page, (id) => !!document.querySelector(`[data-tab-id="${id}"].hidden`), b);
    const url = await pageUrl(s, 'B again');
    await s.run(async (id, url) => void (await chrome.tabs.update(id, { url })), b, url);
    await waitUntil(
      page,
      (id) => {
        const row = document.querySelector<HTMLElement>(`[data-tab-id="${id}"]`);
        return !!row && !row.classList.contains('hidden');
      },
      b,
    );
    await expectNoDragLook();
    await page.focus(rowSelector(b));
    await press('d');
    await waitUntil(page, (id) => document.querySelector('.dragging')?.getAttribute('data-tab-id') === String(id), b);
    await press('Escape');
  });
});
