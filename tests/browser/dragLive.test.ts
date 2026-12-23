/**
 * M6 step 1: the places of a mouse drag come from the page as it is now. Each test holds the pointer at a fixed height
 * (`pointAt`: the `dragover` at that height, then two animation frames), so the answer cannot depend on a search that
 * "moves until it arrives". Fixed points are measured from the boxes of rows before the drag. docs/design.md §5.
 */
import type { Page } from 'puppeteer';
import { type Session, startSession } from './helpers/session';
import { seedGroup, seedTabs } from './helpers/seed';
import { rowIds, rowSelector } from './helpers/tabs';
import {
  edge,
  gateFrames,
  glideCalls,
  holdFrames,
  makeRoomBelow,
  movePointer,
  placeNow,
  pointAt,
  recordGlides,
  startGroupDrag,
  startMouseDrag,
  waitForFrames,
  waitForTransitions,
  waitUntilGroupSettled,
  watchLiveDrag,
} from './helpers/drag';
import { startsWithin100ms, waitForGroupRemovalHandled, watchEventHandlers, watchGroupRemoval } from './helpers/events';
import { waitForValue, waitUntil } from './helpers/wait';

let s: Session;
let page: Page;
beforeAll(async () => {
  s = await startSession();
});
beforeEach(() => s.reset());
afterAll(async () => {
  await s?.close();
});

const chromeOrder = (): Promise<number[]> =>
  s.run(async () => (await chrome.tabs.query({ currentWindow: true })).map((t) => t.id as number));
const t = (id: number): string => `t${id}`;
const ready = async (last: number, height = 1400): Promise<void> => {
  ({ page } = await s.openPage());
  await page.setViewport({ width: 1200, height });
  await waitUntil(page, (id) => !!document.querySelector(`[data-tab-id="${id}"]`), last);
  await watchLiveDrag(page);
};
const moveAfter = (order: number[], moved: number, after: number): number[] => {
  const rest = order.filter((id) => id !== moved);
  return [...rest.slice(0, rest.indexOf(after) + 1), moved, ...rest.slice(rest.indexOf(after) + 1)];
};

// Red on 8d7c864: the hidden row's all-zero box wins and the place jumps to the end of the list. Green since M6 step 3.
test('a hidden row is never a place: Hide TabList on, page scrolled, the pointer held', async () => {
  await s.run(async () => {
    await chrome.storage.sync.set({ hide_tablist: true });
  });
  const ids = await seedTabs(s, ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J']);
  await ready(ids[9]!, 500);
  const [, b, , d] = ids as [number, number, number, number];
  const scroll = Math.round((await edge(page, rowSelector(b))).bottom - 82);
  await page.evaluate((y) => scrollTo(0, y), scroll);
  await waitUntil(page, (y) => scrollY === y, scroll);
  const before = await chromeOrder();
  const { x } = await startMouseDrag(page, d);
  await pointAt(page, x, 59); // B's bottom edge is at viewport 82: 59 is in B's lower half
  // twice at the same height: the answer does not change
  expect((await placeNow(page))?.prev).toBe(t(b));
  await pointAt(page, x + 1, 59);
  expect((await placeNow(page))?.prev).toBe(t(b));
  await page.mouse.up();
  await waitForValue(chromeOrder, moveAfter(before, d, b));
});

// Red on 8d7c864: the place stays at the closed row's old position. Green since M6 step 3.
test('a row that closes during the drag: the place stays at the row under the pointer', async () => {
  const ids = await seedTabs(s, ['A', 'B', 'C', 'D', 'E', 'F']);
  await ready(ids[5]!);
  const [a, b, c] = ids as [number, number, number];
  const { x } = await startMouseDrag(page, a);
  await pointAt(page, x, Math.round((await edge(page, rowSelector(a))).bottom));
  await waitUntil(
    page,
    (id) =>
      document.querySelector('.drop-placeholder')?.previousElementSibling?.getAttribute('data-tab-id') === String(id),
    a,
  );
  await s.run(async (id) => void (await chrome.tabs.remove(id)), b);
  await waitUntil(page, (id) => !document.querySelector(`[data-tab-id="${id}"]`), b);
  // no animation of ours is running yet (the glide comes in step 5; decision 7 covers a release inside it)
  await waitUntil(page, () => document.getAnimations().every((a) => a.id !== 'glide'));
  const box = await edge(page, rowSelector(c));
  await pointAt(page, x, Math.round(box.top + box.height / 2 + 10)); // 10 px into the lower half of C
  expect((await placeNow(page))?.prev).toBe(t(c));
  const before = await chromeOrder();
  await page.mouse.up();
  await waitForValue(chromeOrder, moveAfter(before, a, c));
});

// Red on 8d7c864: Chrome scrolls with no drag event, so the place stays where the pointer was. Green since M6 step 3.
test('autoscroll with the pointer held at the bottom edge: after every scroll the place is next to the row under the pointer', async () => {
  const ids = await seedTabs(
    s,
    Array.from({ length: 40 }, (_, i) => `T${i}`),
  );
  await ready(ids[39]!, 500);
  // Chrome scrolls the page with no drag event while the pointer rests near the edge (observed, Chrome for Testing 159).
  // Two frames after each `scroll` event (the page's own frame has run by then) the page records how far the placeholder
  // is from the pointer: it is a row (95 px) or less away, whatever the page's scroll. The last 150 px of the page are
  // left out: the pointer is then below the last row.
  await page.evaluate(() => {
    const w = window as unknown as { __checks: Array<{ ok: boolean; y: number; away: number }> };
    w.__checks = [];
    window.addEventListener('scroll', () =>
      requestAnimationFrame(() =>
        requestAnimationFrame(() => {
          if (scrollY + innerHeight > document.documentElement.scrollHeight - 150) return;
          const r = document.querySelector('.drop-placeholder')?.getBoundingClientRect();
          const away = r ? Math.abs((r.top + r.bottom) / 2 - 494) : Infinity;
          w.__checks.push({ ok: away <= 95, y: Math.round(scrollY), away: Math.round(away) });
        }),
      ),
    );
  });
  const { x } = await startMouseDrag(page, ids[2]!);
  await page.mouse.move(x, 494, { steps: 10 });
  type Checks = Array<{ ok: boolean; y: number; away: number }>;
  await waitUntil(page, () => scrollY > 600 && (window as unknown as { __checks: Checks }).__checks.length >= 20);
  const checks = await page.evaluate(() => (window as unknown as { __checks: Checks }).__checks);
  await page.mouse.up();
  expect(checks.filter((c) => !c.ok)).toEqual([]);
  expect(checks.at(-1)!.y).toBeGreaterThan(600);
});

// Red on 8d7c864: the place stays inside the folded group and the tab joins it. Green since M6 step 3.
test('a group folds during the drag: the place leaves the folded group and the tab does not join it', async () => {
  const ids = await seedTabs(s, ['A', 'B', 'C', 'D', 'E', 'F', 'G']);
  const g = await seedGroup(s, [ids[2]!, ids[3]!, ids[4]!], 'Trio');
  await ready(ids[6]!);
  await waitUntilGroupSettled(page, g, ids[4]!);
  const { x } = await startMouseDrag(page, ids[0]!);
  const d = await edge(page, rowSelector(ids[3]!));
  await pointAt(page, x, Math.round(d.top + 60)); // between D and E, inside the group
  expect((await placeNow(page))?.in).toBe('group');
  await s.run(async (g) => void (await chrome.storage.session.set({ groupStates: { [g]: true } })), g);
  // the fold is a CSS transition of the group's `height`: rows move until it ends, with no change of the DOM
  await waitUntil(page, () => !!document.querySelector('.tab-group-container.collapsed'));
  await waitForTransitions(page);
  // the pointer does not move and sends no event: the page looks at the list again because it changed
  await waitForFrames(page, 2);
  expect((await placeNow(page))?.in).toBe('list');
  await page.mouse.up();
  await waitUntil(page, () => !document.querySelector('.dragging'));
  expect(await s.run(async (id) => (await chrome.tabs.get(id)).groupId, ids[0]!)).toBe(-1);
});

// With the placeholder in the flow it pushes the rows after it, so a pointer inside the band the placeholder occupies has
// two stable places, by the way it came (decision 1, M6 Approach 2). At the middle of B, arriving from above the place
// is before B (the placeholder is above B and has pushed it down: the pointer is over the placeholder); arriving from
// below it is after B. What must hold in both: the drop lands where the placeholder is shown.
test.each([
  ['from above', 1, 'before'],
  ['from below', -1, 'after'],
] as const)('released at the middle of a row %s: the drop lands at the place shown', async (_direction, dir, side) => {
  const ids = await seedTabs(s, ['A', 'B', 'C', 'D', 'E']);
  await ready(ids[4]!);
  const [a, b, , d] = ids as [number, number, number, number];
  const { x } = await startMouseDrag(page, d);
  const box = await edge(page, rowSelector(b));
  // Rounded up: a middle rounded down lies in the upper half, where the place from below is before B (seen on Chrome 132).
  const mid = Math.ceil((box.top + box.bottom) / 2);
  await page.mouse.move(x, mid - dir * 12, { steps: 10 });
  await pointAt(page, x, mid - dir * 12);
  await pointAt(page, x, mid - dir);
  await pointAt(page, x, mid);
  const place = await placeNow(page);
  const before = await chromeOrder();
  await page.mouse.up();
  const expected = side === 'before' ? moveAfter(before, d, a) : moveAfter(before, d, b);
  expect(place).toMatchObject(side === 'before' ? { next: t(b) } : { prev: t(b) });
  await waitForValue(chromeOrder, expected);
});

/** Every tab of the window in Chrome's order, with its group (-1: none). */
type Strip = Array<[number, number]>;
const chromeStrip = (): Promise<Strip> =>
  s.run(async () =>
    (await chrome.tabs.query({ currentWindow: true })).map((t): [number, number] => [t.id as number, t.groupId]),
  );
/** Every row of the list in the list's order, with the group container it is in (-1: none). */
const listStrip = (): Promise<Strip> =>
  page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>('.data-container[data-tab-id]')].map((row): [number, number] => [
      Number(row.dataset['tabId']),
      Number(row.closest<HTMLElement>('.tab-group-container')?.dataset['groupId'] ?? -1),
    ]),
  );
/** `strip` with the tabs of `group` moved, as one block, to just before the row the box stood before (`next`: `t<id>`, `g<id>` or `-`). */
function groupMovedBefore(strip: Strip, group: number, next: string): Strip {
  const rest = strip.filter(([, g]) => g !== group);
  const at = next === '-' ? rest.length : rest.findIndex(([id, g]) => next === `t${id}` || next === `g${g}`);
  expect(at).toBeGreaterThanOrEqual(0);
  return [...rest.slice(0, at), ...strip.filter(([, g]) => g === group), ...rest.slice(at)];
}

// The expected strip is built from the box that is shown before the release, and both Chrome and the list must reach it,
// tab by tab and group by group: members that are only still next to each other pass a Chrome call that never happened.
test.each(['up', 'down'] as const)(
  'a group dragged %s by its header is placed among the top-level rows only, never inside another group',
  async (direction) => {
    const ids = await seedTabs(s, ['A', 'B', 'C', 'D', 'E', 'F']);
    const g1 = await seedGroup(s, [ids[1]!, ids[2]!], 'One');
    const g2 = await seedGroup(s, [ids[4]!, ids[5]!], 'Two');
    await ready(ids[5]!);
    await waitUntilGroupSettled(page, g1, ids[2]!);
    await waitUntilGroupSettled(page, g2, ids[5]!);
    const [dragged, over, overTab] = direction === 'up' ? [g2, g1, ids[2]!] : [g1, g2, ids[5]!];
    const { x } = await startGroupDrag(page, dragged);
    // the middle of the other group's last tab: for a tab a place inside the group, for a group one of its two sides
    const c = await edge(page, rowSelector(overTab));
    await pointAt(page, x, Math.round(c.top + c.height / 2 - 10));
    const place = await placeNow(page);
    expect(place?.in).toBe('list');
    const before = await chromeStrip();
    const expected = groupMovedBefore(before, dragged, place!.next);
    expect(expected).not.toEqual(before); // the drop moves something: a drop that sent nothing could not pass
    expect(expected.filter(([, g]) => g === over).length).toBe(2); // and the other group keeps its two tabs
    await page.mouse.up();
    await waitUntil(page, () => !document.querySelector('.dragging-group'));
    await waitForValue(chromeStrip, expected);
    await waitForValue(listStrip, expected);
  },
);

test('a folded group is one place: before or after it, never inside, and it stays folded', async () => {
  const ids = await seedTabs(s, ['A', 'B', 'C', 'D', 'E']);
  const g = await seedGroup(s, [ids[1]!, ids[2]!], 'Pair', 'blue', true);
  await ready(ids[4]!);
  // The page folds the group after the rows are drawn, and the rows below it move for 300 ms: the press must come after.
  await waitUntil(page, (id) => !!document.querySelector(`[data-group-id="${id}"].collapsed`), g);
  const { x } = await startMouseDrag(page, ids[4]!);
  const gb = await edge(page, `[data-group-id="${g}"]`);
  // from below: the lower half is "after the group", then the upper half is "before it" (the placeholder is in the flow,
  // so a pointer inside the band it takes has two places by the way it came: the test goes the way it names)
  await pointAt(page, x, Math.round(gb.top + gb.height * 0.75));
  expect(await placeNow(page)).toMatchObject({ in: 'list', prev: `g${g}` });
  await pointAt(page, x, Math.round(gb.top + gb.height * 0.25));
  expect(await placeNow(page)).toMatchObject({ in: 'list', next: `g${g}` });
  await page.mouse.up();
  await waitUntil(page, () => !document.querySelector('.dragging'));
  expect(await s.run(async (id) => (await chrome.tabs.get(id)).groupId, ids[4]!)).toBe(-1);
  expect(
    await page.evaluate((g) => document.querySelector(`[data-group-id="${g}"]`)?.classList.contains('collapsed'), g),
  ).toBe(true);
});

// Pinning a tab that Chrome moves to the front makes the page draw the list again, which ends the drag (a render that
// replaces the dragged row, `cancelIfOriginGone`; observed on 8d7c864 and the prototype). The first tab is already in
// front: pinning it moves nothing, so only `data-pinned` changes while the drag runs, the case this test is about.
// Red on 8d7c864: the pinned boundary is the one at drag start, so the place is before the pinned row. Green since M6 step 3.
test('the first tab pinned during the drag: the boundary is the one now, not the one at the start', async () => {
  const ids = await seedTabs(s, ['A', 'B', 'C', 'D']);
  await ready(ids[3]!);
  const d = ids[3]!;
  const first = (await rowIds(page))[0]!;
  const { x } = await startMouseDrag(page, d);
  await s.run(async (id) => void (await chrome.tabs.update(id, { pinned: true })), first);
  await waitUntil(
    page,
    (id) => document.querySelector(`[data-tab-id="${id}"]`)?.getAttribute('data-pinned') === 'true',
    first,
  );
  const top = await edge(page, '#tabs-container > :first-child');
  await pointAt(page, x, Math.round(top.top + 5)); // above every row, where "before the first row" would be
  const place = await placeNow(page);
  // not before the pinned first row (Chrome would put the tab after the pinned ones): after it
  expect(place).toMatchObject({ prev: t(first) });
  const before = await chromeOrder();
  await page.mouse.up();
  const rest = before.filter((id) => id !== d);
  await waitForValue(chromeOrder, [rest[0]!, d, ...rest.slice(1)]);
  await waitForValue(() => rowIds(page), [rest[0]!, d, ...rest.slice(1)]);
});

test("the page's own tab is a row like the others, as a place and as the dragged row", async () => {
  const ids = await seedTabs(s, ['A', 'B', 'C']);
  await ready(ids[2]!);
  const own = await page.evaluate(async () => (await chrome.tabs.getCurrent())!.id!);
  const [a, , c] = ids as [number, number, number];
  const moveBefore = (order: number[], moved: number, target: number): number[] => {
    const rest = order.filter((id) => id !== moved);
    return [...rest.slice(0, rest.indexOf(target)), moved, ...rest.slice(rest.indexOf(target))];
  };
  // as a place: C dragged to the top of the page's own tab's upper half
  const start = await chromeOrder();
  const ob = await edge(page, rowSelector(own));
  const drag = await startMouseDrag(page, c);
  await pointAt(page, drag.x, Math.round(ob.top + 8));
  expect(await placeNow(page)).toMatchObject({ next: t(own) });
  await page.mouse.up();
  await waitUntil(page, () => !document.querySelector('.dragging'));
  const afterFirst = moveBefore(start, c, own);
  await waitForValue(chromeOrder, afterFirst);
  await waitForValue(() => rowIds(page), afterFirst);
  // as the dragged row: the page's own tab dragged to the lower half of A
  const { x } = await startMouseDrag(page, own);
  const ab = await edge(page, rowSelector(a));
  await pointAt(page, x, Math.round(ab.bottom - 8));
  expect(await placeNow(page)).toMatchObject({ prev: t(a) });
  await page.mouse.up();
  await waitUntil(page, () => !document.querySelector('.dragging'));
  const afterSecond = moveAfter(afterFirst, own, a);
  await waitForValue(chromeOrder, afterSecond);
  await waitForValue(() => rowIds(page), afterSecond);
});

// Red on 8d7c864: the old top-fifth rule keeps the place after B above its middle (decision 2). Green since M6 step 3.
test('fractional row heights (79.37 px rows): the middle of a row is the middle as drawn', async () => {
  const ids = await seedTabs(s, ['A', 'B', 'C', 'D', 'E']);
  await ready(ids[4]!);
  // rows 79.6 px high are what the page has by default; this makes every box fractional and not a multiple of a pixel
  await page.addStyleTag({
    content: '.data-container { height: 79.37px !important; margin-top: 15.43px !important; }',
  });
  const [, b, , d] = ids as [number, number, number, number];
  const { x } = await startMouseDrag(page, d);
  const box = await page.$eval(rowSelector(b), (e) => {
    const r = e.getBoundingClientRect();
    return { top: r.top, bottom: r.bottom };
  });
  const mid = (box.top + box.bottom) / 2; // a fraction: 2 px either side are on a definite side
  await page.mouse.move(x, Math.round(mid + 40), { steps: 10 });
  await pointAt(page, x, Math.round(mid + 2));
  expect(await placeNow(page)).toMatchObject({ prev: t(b) });
  await pointAt(page, x, Math.round(mid - 2));
  expect(await placeNow(page)).toMatchObject({ next: t(b) });
  await page.mouse.up();
  await waitUntil(page, () => !document.querySelector('.dragging'));
});

// Red on 8d7c864: `drag` events keep placing the marker while the pointer is outside the list (the drop does nothing either way). Green since M6 step 3.
test.each([
  ['above', -30],
  ['below the end-of-list band', 30], // decision 9: the band is one row tall; this is 30 px under it
] as const)('the pointer %s the list: no place is shown and the drop moves nothing', async (side, dy) => {
  const ids = await seedTabs(s, ['A', 'B', 'C']);
  await ready(ids[2]!);
  await makeRoomBelow(page);
  const { x } = await startMouseDrag(page, ids[0]!);
  const list = await edge(page, '#tabs-container');
  await pointAt(page, x, Math.round(list.top + 120)); // inside: a place is shown
  expect(await placeNow(page)).not.toBeNull();
  const band = (await edge(page, rowSelector(ids[1]!))).height;
  await pointAt(page, x, Math.round(side === 'above' ? list.top + dy : list.bottom + band + dy));
  expect(await placeNow(page)).toBeNull();
  const before = await chromeOrder();
  await page.mouse.up();
  await waitUntil(page, () => !document.querySelector('.dragging'));
  expect(await chromeOrder()).toEqual(before);
});

// The frame loop must settle: a held pointer re-evaluates only when something changes, and a place that has not changed
// writes nothing (a MutationObserver on the list sees no change at all).
test('a pointer held still for many frames writes nothing after the place is shown', async () => {
  const ids = await seedTabs(s, ['A', 'B', 'C', 'D', 'E']);
  await ready(ids[4]!);
  const { x } = await startMouseDrag(page, ids[0]!);
  const box = await edge(page, rowSelector(ids[3]!));
  await pointAt(page, x, Math.round(box.top + box.height / 2 + 10)); // the lower half of D: the place is after D
  expect(await placeNow(page)).toMatchObject({ prev: t(ids[3]!) });
  // from here on the list is watched: the pointer stays and sends `dragover` again and again, and frames pass
  await page.evaluate(() => {
    const w = window as unknown as { __writes: number };
    w.__writes = 0;
    new MutationObserver((records) => (w.__writes += records.length)).observe(
      document.getElementById('tabs-container')!,
      { childList: true, subtree: true },
    );
  });
  const y = Math.round(box.top + box.height / 2 + 10);
  for (let i = 0; i < 6; i++) await pointAt(page, x, y); // a 1 px jiggle and back: `dragover`, a frame, the same place
  expect(await page.evaluate(() => (window as unknown as { __writes: number }).__writes)).toBe(0);
  await page.mouse.up();
  await waitUntil(page, () => !document.querySelector('.dragging'));
});

// docs/design.md §5 (M6): the places are read from the layout minus the element's own glide. That holds for a row or a
// group header only, so nothing may animate or transform a group container while a drag runs (step 5's glides go on
// rows and headers). Checked at several heights over a group, for a tab drag and a group drag.
test.each([
  ['a tab', false],
  ['a group', true],
] as const)('nothing transforms or animates a group container while %s is dragged', async (_what, groupDrag) => {
  const ids = await seedTabs(s, ['A', 'B', 'C', 'D', 'E', 'F']);
  const g = await seedGroup(s, [ids[2]!, ids[3]!], 'Pair');
  const other = await seedGroup(s, [ids[4]!, ids[5]!], 'Other');
  await ready(ids[5]!);
  await waitUntilGroupSettled(page, g, ids[3]!);
  await recordGlides(page); // from before the press: every glide of the gesture, not the one a look at the page at rest sees
  let x: number;
  if (groupDrag) {
    ({ x } = await startGroupDrag(page, other));
  } else {
    ({ x } = await startMouseDrag(page, ids[0]!));
  }
  const group = await edge(page, `[data-group-id="${g}"]`);
  for (const dy of [5, 40, 80, group.height - 5]) {
    await pointAt(page, x, Math.round(group.top + dy));
    const state = await page.evaluate(() => ({
      transforms: [...document.querySelectorAll('.tab-group-container')].map((e) => getComputedStyle(e).transform),
      animated: document
        .getAnimations()
        .filter((a) => (a.effect as KeyframeEffect | null)?.target?.classList.contains('tab-group-container')).length,
    }));
    expect(state.transforms.every((t) => t === 'none')).toBe(true);
    expect(state.animated).toBe(0);
  }
  // Read before the release: after it, a dropped group's own slide is a glide of its container, which is allowed.
  const glides = await glideCalls(page);
  expect(glides.length).toBeGreaterThan(0); // rows did glide: the recorder sees what a container would have done too
  expect(glides.filter((call) => /^g\d+$/.test(call.target))).toEqual([]);
  await page.mouse.up();
  await waitUntil(page, () => !document.querySelector('.dragging, .dragging-group'));
});

// Escape ends a drag. A real Escape reaches the page as `dragend` (the browser cancels its own drag; observed in Chrome for
// Testing 159 under Puppeteer: a key pressed during a drag sends no `keydown` to the page and does not cancel the drag,
// so the key cannot be pressed here). The page also listens for the key itself, which this test sends as an event.
test('an Escape key event during the drag: the placeholder goes, the row is shown again, and a release moves nothing', async () => {
  const ids = await seedTabs(s, ['A', 'B', 'C', 'D']);
  await ready(ids[3]!);
  const before = await chromeOrder();
  const { x } = await startMouseDrag(page, ids[0]!);
  const box = await edge(page, rowSelector(ids[2]!));
  await pointAt(page, x, Math.round(box.top + box.height / 2 + 10));
  expect(await placeNow(page)).not.toBeNull();
  await page.evaluate(() => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
  await waitUntil(page, () => !document.querySelector('.dragging') && !document.querySelector('.drop-placeholder'));
  await pointAt(page, x, Math.round(box.top + 5)); // the loop is stopped: nothing is put back
  expect(await placeNow(page)).toBeNull();
  await page.mouse.up();
  await waitUntil(page, () => !document.querySelector('.drop-placeholder'));
  expect(await chromeOrder()).toEqual(before);
});

// The source row's tab closes during the drag: Chrome sends no `dragend` to a row that is gone, so the page ends the drag.
test('the dragged tab closes during the drag: the drag ends, no placeholder is left, nothing else moves', async () => {
  const ids = await seedTabs(s, ['A', 'B', 'C', 'D']);
  await ready(ids[3]!);
  const { x } = await startMouseDrag(page, ids[0]!);
  const box = await edge(page, rowSelector(ids[2]!));
  await pointAt(page, x, Math.round(box.top + box.height / 2 + 10));
  expect(await placeNow(page)).not.toBeNull();
  await s.run(async (id) => void (await chrome.tabs.remove(id)), ids[0]!);
  await waitUntil(page, () => !document.querySelector('.drop-placeholder') && !document.querySelector('.dragging'));
  await page.mouse.up();
  const after = (await chromeOrder()).filter((id) => ids.includes(id));
  expect(after).toEqual([ids[1], ids[2], ids[3]]);
});

// Decision 9 (M6): a band one row tall right below the list is the end of the list. Without it only the 15 px bottom margin
// of a final open group gave "after the group" at the top level (above it is the end of the group, below it the drop
// was cancelled). The band is outside the list's box, so the page watches `dragover` on the document for it.
/**
 * 20 tabs, the last two in an open group at the end of the list, the page scrolled to the bottom, the drag of the 16th tab
 * started. `gated` makes the page's frames holdable before the drag (`gateFrames`).
 */
async function longListEndingInGroup(gated = false): Promise<{ ids: number[]; group: number; x: number }> {
  const ids = await seedTabs(
    s,
    Array.from({ length: 20 }, (_, i) => `T${i}`),
  );
  ({ page } = await s.openPage());
  await page.setViewport({ width: 1200, height: 1000 });
  const group = await seedGroup(s, [ids[18]!, ids[19]!], 'Last');
  await s.run(async (g: number) => void (await chrome.tabGroups.move(g, { index: -1 })), group);
  const gsel = `[data-group-id="${group}"]`;
  await waitUntil(
    page,
    (sel) => {
      const e = document.querySelector(sel);
      return !!e && !e.nextElementSibling;
    },
    gsel,
  );
  await waitUntilGroupSettled(page, group, ids[19]!);
  // Scrolled to the bottom: each check scrolls again, because the page can still grow after a scroll (seen in slow mode,
  // and a single scroll then never reached the bottom on CI, run 49103573380).
  await waitUntil(page, () => {
    window.scrollTo(0, document.documentElement.scrollHeight);
    return scrollY + innerHeight >= document.documentElement.scrollHeight - 1;
  });
  if (gated) await gateFrames(page); // before the drag: a frame asked for earlier must be held too
  await watchLiveDrag(page);
  const { x } = await startMouseDrag(page, ids[15]!);
  return { ids, group, x };
}

test('a long list ending in an open group: half a row below the list is the end of the list, and a drop there lands there', async () => {
  const { ids, group, x } = await longListEndingInGroup();
  await makeRoomBelow(page); // slow mode grows the page after the scroll: the band must stay on screen
  const list = await edge(page, '#tabs-container');
  const row = (await edge(page, rowSelector(ids[15]!))).height;
  await pointAt(page, x, Math.round(list.bottom + row / 2));
  expect(await placeNow(page)).toEqual({ prev: `g${group}`, next: '-', in: 'list' });
  const before = await chromeOrder();
  await page.mouse.up();
  await waitUntil(page, () => !document.querySelector('.dragging'));
  await waitForValue(chromeOrder, moveAfter(before, ids[15]!, ids[19]!));
  expect(await s.run(async (id) => (await chrome.tabs.get(id)).groupId, ids[15]!)).toBe(-1);
});

test('the band edges: its top is the list bottom, one row below it the placeholder is gone', async () => {
  const { ids, group, x } = await longListEndingInGroup();
  await makeRoomBelow(page);
  const list = await edge(page, '#tabs-container');
  const row = (await edge(page, rowSelector(ids[15]!))).height;
  await pointAt(page, x, Math.round(list.bottom + 3));
  expect(await placeNow(page)).toEqual({ prev: `g${group}`, next: '-', in: 'list' });
  await pointAt(page, x, Math.round(list.bottom - 40)); // inside the group's end
  const settled = await edge(page, '#tabs-container');
  await pointAt(page, x, Math.round(settled.bottom + row + 25)); // below the band
  expect(await placeNow(page)).toBeNull();
  const before = await chromeOrder();
  await page.mouse.up();
  await waitUntil(page, () => !document.querySelector('.dragging'));
  expect(await chromeOrder()).toEqual(before);
});

test('a long list ending in an open group: a release once the marker has reached the end of the list drops at the end', async () => {
  const { ids, x } = await longListEndingInGroup();
  await makeRoomBelow(page); // slow mode grows the page after the scroll: the band must stay on screen
  const list = await edge(page, '#tabs-container');
  const row = (await edge(page, rowSelector(ids[15]!))).height;
  const before = await chromeOrder();
  await pointAt(page, x, Math.round(list.bottom + row / 2)); // the `dragover`, then two frames
  await page.mouse.up(); // at once: the `drop` goes to whatever is under the pointer
  await waitUntil(page, () => !document.querySelector('.dragging'));
  await waitForValue(chromeOrder, moveAfter(before, ids[15]!, ids[19]!));
});

// The page places the box once per frame, so a release can come after the pointer moved and before the page had its frame for
// it. The drop lands where the box is shown (docs/design.md §5), not where the pointer is: with the page's frames held, the
// pointer goes into the end band and is released at once, and the tab lands at the box that was shown.
test('a long list ending in an open group: a release in the frame before the placement drops at the box that is shown', async () => {
  const { ids, x } = await longListEndingInGroup(true);
  await makeRoomBelow(page);
  // Chrome scrolls the page while the pointer rests near the window's edge (see the autoscroll test), and the scroll moves
  // the box before the frames are held. At the end of the page the target row is at the window's top: 200 px up from the
  // end puts it and the band under the list well inside the window.
  await waitUntil(page, () => {
    const y = document.documentElement.scrollHeight - innerHeight - 200;
    window.scrollTo(0, y);
    return Math.abs(scrollY - y) <= 1;
  });
  const source = ids[15]!;
  const target = await edge(page, rowSelector(ids[17]!));
  expect(target.top).toBeGreaterThan(100);
  await pointAt(page, x, Math.round(target.top + 5)); // the box is shown somewhere above the end
  const shown = await placeNow(page);
  expect(shown).toMatchObject({
    in: 'list',
    prev: expect.stringMatching(/^t\d+$/),
    next: expect.stringMatching(/^t\d+$/),
  });
  const list = await edge(page, '#tabs-container');
  const row = (await edge(page, rowSelector(source))).height;
  const end = Math.round(list.bottom + row / 2);
  expect(end).toBeLessThan((await page.evaluate(() => innerHeight)) - 100);
  await holdFrames(page); // from here on the page places nothing: the pointer's next place is never asked for
  const before = await chromeOrder();
  await movePointer(page, x, end); // into the end band
  expect(await placeNow(page)).toEqual(shown); // the box has not moved
  await page.mouse.up();
  await waitUntil(page, () => !document.querySelector('.dragging'));
  const expected = moveAfter(before, source, Number(shown!.prev.slice(1)));
  expect(expected).not.toEqual(moveAfter(before, source, ids[19]!)); // the end of the list would be another order
  await waitForValue(chromeOrder, expected);
});

test('a short list: half a row below it is the end of the list; a row and a bit below it is outside', async () => {
  const ids = await seedTabs(s, ['A', 'B', 'C']);
  await ready(ids[2]!);
  await makeRoomBelow(page);
  const { x } = await startMouseDrag(page, ids[0]!);
  const list = await edge(page, '#tabs-container');
  const last = await edge(page, rowSelector(ids[2]!));
  const row = last.height;
  // The list's box is taller than its rows here (it fills the window); `slack` shows it in a failure message.
  const slack = Math.round(list.bottom - last.bottom);
  await pointAt(page, x, Math.round(list.bottom + row / 2));
  // The last row is the tab of this TabList page itself (opened after the seeded ones).
  const lastTab = (await chromeOrder()).at(-1)!;
  expect({ slack, place: await placeNow(page) }).toMatchObject({ place: { prev: t(lastTab), next: '-', in: 'list' } });
  await pointAt(page, x, Math.round((await edge(page, '#tabs-container')).bottom + row + 25));
  expect(await placeNow(page)).toBeNull();
  await page.mouse.up();
  await waitUntil(page, () => !document.querySelector('.dragging'));
});

// Chrome fires `dragleave` with a null `relatedTarget` at the last target when the pointer leaves the window (observed in
// Chrome for Testing 159 for all four sides; the HTML spec gives a `dragleave` a related target only when the target changed:
// https://html.spec.whatwg.org/multipage/dnd.html#dnd). A release there moves nothing, so the box must not stay.
test.each([
  ['right', () => ({ x: 1300, y: 300 })],
  ['below', (x: number) => ({ x, y: 1100 })],
  ['above', (x: number) => ({ x, y: -20 })],
] as const)(
  'the pointer leaves the window (%s): the placeholder is taken out, a release moves nothing, coming back shows it again',
  async (_side, out) => {
    const ids = await seedTabs(s, ['A', 'B', 'C', 'D']);
    await ready(ids[3]!, 1000);
    const { x } = await startMouseDrag(page, ids[0]!);
    const list = await edge(page, '#tabs-container');
    await pointAt(page, x, Math.round(list.top + 150)); // inside: a place is shown
    expect(await placeNow(page)).not.toBeNull();
    const before = await chromeOrder();
    const to = out(x);
    await page.mouse.move(to.x, to.y, { steps: 12 });
    await waitUntil(page, () => !document.querySelector('.drop-placeholder'));
    await pointAt(page, x, Math.round(list.top + 150)); // back in
    expect(await placeNow(page)).not.toBeNull();
    await page.mouse.move(to.x, to.y, { steps: 12 });
    await waitUntil(page, () => !document.querySelector('.drop-placeholder'));
    await page.mouse.up();
    await waitUntil(page, () => !document.querySelector('.dragging'));
    expect(await chromeOrder()).toEqual(before);
  },
);

// Round 7, F1: the only tab of a group dropped out of it with the mouse. Chrome removes the empty group and the page used to
// redraw the whole list about 0.1 s later, which replaced the focused row. Now only the empty box goes (see
// dragKeyboard.test.ts for the keyboard and the way "no redraw" is read).
test('a mouse drop that empties its group: the same row keeps the focus, the list is not redrawn, and d starts a drag', async () => {
  const ids = await seedTabs(s, ['A', 'B', 'C', 'D', 'E']);
  const c = ids[2]!;
  const group = await seedGroup(s, [c], 'Only');
  await ready(ids[4]!);
  await waitUntil(page, (g) => !!document.querySelector(`[data-group-id="${g}"] .data-container`), group);
  await page.focus(rowSelector(c));
  await page.evaluate((id) => {
    for (const row of document.querySelectorAll('.data-container')) (row as any).kept = true;
    (document.querySelector(`[data-tab-id="${id}"]`) as any).kept = 'source';
  }, c);
  await watchEventHandlers(page);
  await watchGroupRemoval(page);
  const { x } = await startMouseDrag(page, c);
  const below = (await edge(page, `[data-group-id="${group}"]`)).bottom + 8;
  await pointAt(page, x, Math.round(below));
  await waitUntil(
    page,
    (g) =>
      document.querySelector('.drop-placeholder')?.previousElementSibling?.getAttribute('data-group-id') === String(g),
    group,
  );
  await page.mouse.up();
  await waitUntil(page, (g) => !document.querySelector(`[data-group-id="${g}"]`), group);
  await waitForGroupRemovalHandled(page);
  expect(await startsWithin100ms(page)).toEqual({ started: 0, queries: 0 });
  await waitForValue(() => rowIds(page), await chromeOrder());
  expect(
    await page.evaluate(() => {
      const row = document.activeElement as any;
      return [row?.dataset?.tabId, row?.kept];
    }),
  ).toEqual([String(c), 'source']);
  expect(
    await page.evaluate(() => [...document.querySelectorAll('.data-container')].every((r) => (r as any).kept)),
  ).toBe(true);
  await page.keyboard.press('d');
  await waitUntil(page, () => !!document.querySelector('.drop-placeholder'));
  await page.keyboard.press('Escape');
});

// Round 7, F1, a drag in progress: the group the marker is in empties and its box goes. The drag goes on (the redraw used
// to end it) and, with the pointer still, the marker is at the place under it at the next frame (design §5).
test('a mouse drag in progress: the group the marker is in empties, the drag goes on and the marker is under the pointer again', async () => {
  const ids = await seedTabs(s, ['A', 'B', 'C', 'D', 'E']);
  const [a, , c] = ids as [number, number, number, number, number];
  const group = await seedGroup(s, [c], 'Only');
  await ready(ids[4]!);
  await waitUntil(page, (g) => !!document.querySelector(`[data-group-id="${g}"] .data-container`), group);
  await page.evaluate(() => {
    for (const row of document.querySelectorAll('.data-container')) (row as any).kept = true;
  });
  await watchEventHandlers(page);
  await watchGroupRemoval(page);
  const { x } = await startMouseDrag(page, a);
  const box = await edge(page, rowSelector(c));
  await pointAt(page, x, Math.round(box.top + 10)); // the upper half of C: the place before C, inside the group
  expect(await placeNow(page)).toEqual({ prev: '-', next: t(c), in: 'group' });
  await s.run(async (id) => void (await chrome.tabs.remove(id)), c);
  await waitUntil(page, (g) => !document.querySelector(`[data-group-id="${g}"]`), group);
  await waitForGroupRemovalHandled(page);
  expect(await startsWithin100ms(page)).toEqual({ started: 0, queries: 0 });
  // The pointer has not moved: the marker is back at the place under it, in the list.
  await waitUntil(page, () => document.querySelector('.drop-placeholder')?.parentElement?.id === 'tabs-container');
  expect(await page.evaluate(() => !!document.querySelector('.dragging'))).toBe(true);
  expect(
    await page.evaluate(() => [...document.querySelectorAll('.data-container')].every((r) => (r as any).kept)),
  ).toBe(true);
  const place = (await placeNow(page))!;
  const rest = (await chromeOrder()).filter((id) => id !== a);
  const at = place.next.startsWith('t') ? rest.indexOf(Number(place.next.slice(1))) : rest.length;
  // The release comes after a `dragover` at the new layout, as in the other live tests (a release with none moved nothing here).
  await pointAt(page, x, Math.round(box.top + 10));
  expect(await placeNow(page)).toEqual(place);
  await page.mouse.up();
  await waitForValue(chromeOrder, [...rest.slice(0, at), a, ...rest.slice(at)]);
});
