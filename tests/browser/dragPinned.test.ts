/**
 * Dragging across the pinned boundary (release review of 2.0.4): Chrome keeps pinned tabs before the others, so a pinned
 * tab is offered only the places among the pinned tabs and any other tab only those after the last pinned one, with the
 * mouse and with the keyboard. Each test looks at the place the page shows while the pointer is on the wrong side (or
 * the key is pressed once too often), drops, and then compares the order of the list with the order Chrome has.
 * Chrome's behaviour is observed in Chrome for Testing 159 (not stated on developer.chrome.com): `tabs.move` to an index
 * among the pinned tabs puts an unpinned tab at the first unpinned index, and one dropped where it already is sends no
 * `onMoved`, so the list stayed as shown. docs/design.md §5.
 */
import type { KeyInput, Page } from 'puppeteer';
import { type Session, startSession } from './helpers/session';
import { seedTabs } from './helpers/seed';
import { rowIds, rowSelector } from './helpers/tabs';
import { edge, moveUntil, startMouseDrag, watchDragEvents } from './helpers/drag';
import { waitForValue, waitUntil } from './helpers/wait';

let s: Session;
let page: Page;
let ids: number[];
const [A, B, C, D] = [0, 1, 2, 3] as const;

beforeAll(async () => {
  s = await startSession();
});
afterAll(async () => {
  await s?.close();
});

/** The tab ids of the window in Chrome's order, all tabs (the page's own tab included). */
const chromeOrder = (): Promise<number[]> =>
  s.run(async () => (await chrome.tabs.query({ currentWindow: true })).map((t) => t.id as number));

/** What is before and after the placeholder (tab ids, `0` for none), read from the page. */
const placeholderPlace = (): Promise<{ prev: number; next: number } | null> =>
  page.evaluate(() => {
    const p = document.querySelector('.drop-placeholder');
    if (!p) return null;
    const id = (e: Element | null) => Number((e as HTMLElement | null)?.dataset['tabId'] ?? 0);
    return { prev: id(p.previousElementSibling), next: id(p.nextElementSibling) };
  });

/** Waits until Chrome and the list show `expected` (all tabs of the window, in order). */
async function expectOrder(expected: number[]): Promise<void> {
  await waitForValue(chromeOrder, expected);
  await waitForValue(() => rowIds(page), expected);
}

/** `order` with `moved` taken out and put right after `after` (0: first). */
const moveAfter = (order: number[], moved: number, after: number): number[] => {
  const rest = order.filter((id) => id !== moved);
  const at = after === 0 ? 0 : rest.indexOf(after) + 1;
  return [...rest.slice(0, at), moved, ...rest.slice(at)];
};

/** The list's order before a drag: A and B pinned, then the page's own tab, C, D and the page opened for the test. */
let start: number[];

beforeEach(async () => {
  await s.reset();
  ids = await seedTabs(s, ['A', 'B', 'C', 'D']);
  ({ page } = await s.openPage());
  await waitUntil(page, (id) => !!document.querySelector(`[data-tab-id="${id}"]`), ids[D]);
  await s.run(
    async (a, b) => {
      await chrome.tabs.update(a, { pinned: true });
      await chrome.tabs.update(b, { pinned: true });
    },
    ids[A]!,
    ids[B]!,
  );
  start = await chromeOrder();
  expect(start.slice(0, 2)).toEqual([ids[A], ids[B]]);
  await waitForValue(() => rowIds(page), start);
});

/**
 * Presses on `source`, moves the pointer to the viewport height `y` and waits until a `drag` event at that height has been
 * handled; returns the place the page shows, with the button still down. With `until`, a pointer going down goes on in
 * small steps until that is true (the marker moves on only a gap below the edge it is meant for: `moveUntil`).
 */
async function dragTowards(
  source: number,
  y: number,
  until: (place: { prev: number; next: number } | null) => boolean = () => true,
): Promise<{ prev: number; next: number } | null> {
  await watchDragEvents(page);
  const { x, y: from } = await startMouseDrag(page, source);
  await moveUntil(page, x, from, y, async () => until(await placeholderPlace()));
  return placeholderPlace();
}

describe('the mouse', () => {
  test('a tab that is not pinned, dragged above the first pinned tab, is offered the place after the last pinned one', async () => {
    const source = ids[C]!;
    const y = (await edge(page, rowSelector(ids[A]!))).top + 2;
    expect(await dragTowards(source, y)).toEqual({ prev: ids[B], next: start[2] }); // after B, before the page's own tab
    await page.mouse.up();
    await expectOrder(moveAfter(start, source, ids[B]!));
  });

  test('the first tab that is not pinned, dropped above the first pinned tab, stays where it is and the list agrees with Chrome', async () => {
    // Chrome sends no `onMoved` for a move that leaves the tab in place, so a list that took the drop literally stayed
    // wrong. First tab after the pinned ones: C.
    await s.run(async (c) => void (await chrome.tabs.move(c, { index: 2 })), ids[C]!);
    const first = await chromeOrder();
    await waitForValue(() => rowIds(page), first);
    const y = (await edge(page, rowSelector(ids[A]!))).top + 2;
    expect(await dragTowards(ids[C]!, y)).toEqual({ prev: ids[B], next: ids[C] });
    await page.mouse.up();
    await expectOrder(first);
  });

  test('a pinned tab, dragged to the bottom of the list, is offered the place after the last pinned tab', async () => {
    const source = ids[A]!;
    const last = start[start.length - 1]!;
    const y = (await edge(page, rowSelector(last))).bottom - 10;
    expect(await dragTowards(source, y)).toEqual({ prev: ids[B], next: start[2] });
    await page.mouse.up();
    await expectOrder(moveAfter(start, source, ids[B]!));
  });

  test('a drop among the pinned tabs and a drop among the others still move the tab', async () => {
    const y = (await edge(page, rowSelector(ids[A]!))).bottom + 2; // between A and B
    expect(await dragTowards(ids[B]!, y)).toEqual({ prev: ids[A], next: ids[B] });
    await page.mouse.up();
    await expectOrder(start);
    const below = (await edge(page, rowSelector(ids[D]!))).bottom + 2; // below D
    await waitUntil(page, () => !document.querySelector('.dragging'));
    // Coming down from C the marker is pushed along: the pointer goes on until the marker is after D.
    expect(await dragTowards(ids[C]!, below, (place) => place?.prev === ids[D])).toMatchObject({ prev: ids[D] });
    await page.mouse.up();
    await expectOrder(moveAfter(start, ids[C]!, ids[D]!));
  });
});

describe('the keyboard', () => {
  const press = (key: KeyInput): Promise<void> => page.keyboard.press(key);
  const startDrag = async (tabId: number): Promise<void> => {
    await page.focus(rowSelector(tabId));
    await press('d');
    await waitUntil(page, () => !!document.querySelector('.drop-placeholder'));
  };

  test('a tab that is not pinned stops at the place after the last pinned tab: one more ArrowUp goes round to the bottom', async () => {
    const source = ids[C]!; // start: A B own C D page; after C, two ArrowUp reach "after B"
    await startDrag(source);
    await press('ArrowUp');
    await press('ArrowUp');
    expect(await placeholderPlace()).toEqual({ prev: ids[B], next: start[2] });
    await press('ArrowUp');
    expect(await placeholderPlace()).toMatchObject({ next: 0 }); // the bottom of the list, not before the pinned tabs
    await press('ArrowDown');
    await press('Enter');
    await expectOrder(moveAfter(start, source, ids[B]!));
  });

  test('a pinned tab has the places among the pinned tabs: ArrowDown goes after the last one, the next one round to the top', async () => {
    const source = ids[A]!;
    await startDrag(source);
    await press('ArrowDown');
    expect(await placeholderPlace()).toEqual({ prev: ids[B], next: start[2] });
    await press('ArrowDown');
    expect(await placeholderPlace()).toEqual({ prev: 0, next: ids[A] });
    await press('ArrowUp');
    await press('Enter');
    await expectOrder(moveAfter(start, source, ids[B]!));
  });
});

// Round 6, R6 (Astra's re-review): with Hide TabList on, a hidden row can lie between the last pinned tab and the first
// shown tab. The place after the last pinned tab is then drawn after that hidden row, and a pinned tab put there lay behind
// an unpinned tab, which Chrome does not take, so the drop was cancelled. A pinned tab goes before the first hidden row that
// is not pinned.
describe('a hidden row right behind the pinned tabs (round 6, R6)', () => {
  beforeEach(async () => {
    await s.run(async () => void (await chrome.storage.sync.set({ hide_tablist: true, keep_one_tablist: false })));
    // C and D become TabList pages, which Hide TabList hides, and stand right behind the pinned tabs: two hidden rows in
    // a row, so a drop that stopped at the nearest one (D) instead of the farthest (C) would show.
    await s.run(
      async (c, d) => {
        await chrome.tabs.update(c, { url: 'chrome://newtab/' });
        await chrome.tabs.update(d, { url: 'chrome://newtab/' });
        await chrome.tabs.move(c, { index: 2 });
        await chrome.tabs.move(d, { index: 3 });
      },
      ids[C]!,
      ids[D]!,
    );
    ({ page } = await s.openPage());
    await waitUntil(
      page,
      (c, d) =>
        !!document.querySelector(`[data-tab-id="${c}"].hidden`) &&
        !!document.querySelector(`[data-tab-id="${d}"].hidden`),
      ids[C]!,
      ids[D]!,
    );
    start = await chromeOrder();
    expect(start.slice(0, 4)).toEqual([ids[A], ids[B], ids[C], ids[D]]);
    await waitForValue(() => rowIds(page), start);
  });

  test('the keyboard: the place after the last pinned tab is behind the hidden rows, and A lands before the first of them', async () => {
    const source = ids[A]!;
    await page.focus(rowSelector(source));
    await page.keyboard.press('d');
    await waitUntil(page, () => !!document.querySelector('.drop-placeholder'));
    await page.keyboard.press('ArrowDown');
    expect(await placeholderPlace()).toEqual({ prev: ids[D], next: start[4] }); // the box is after the hidden rows
    await page.keyboard.press('Enter');
    await expectOrder(moveAfter(start, source, ids[B]!));
    expect(await s.run(async (id) => (await chrome.tabs.get(id)).pinned, source)).toBe(true);
  });

  test('the mouse: the same place, drawn with the pointer on the lower half of the last pinned tab', async () => {
    const source = ids[A]!;
    const y = (await edge(page, rowSelector(ids[B]!))).bottom - 6;
    expect(await dragTowards(source, y, (place) => place?.next === start[4])).toEqual({
      prev: ids[D],
      next: start[4],
    });
    await page.mouse.up();
    await expectOrder(moveAfter(start, source, ids[B]!));
    expect(await s.run(async (id) => (await chrome.tabs.get(id)).pinned, source)).toBe(true);
  });
});
