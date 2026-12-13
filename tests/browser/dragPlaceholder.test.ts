/**
 * Where the drop placeholder goes for a pointer position during a real mouse drag (docs/design.md §5, M6 decision 2):
 * the nearer half of the row under the pointer as it is drawn now, on a group header the upper half is before the group
 * and the lower half first in it. The placeholder pushes the rows below it down, so the same height can have two
 * stable places by the way the pointer came; the cases name the way. Also on a scrolled page. Only the placeholder is
 * looked at; the order of tabs after a drop is in dragDrop.test.ts.
 */
import type { Page } from 'puppeteer';
import { type Session, startSession } from './helpers/session';
import {
  edge,
  moveUntil,
  placeNow,
  pointAt,
  startMouseDrag,
  waitUntilGroupSettled,
  watchDragEvents,
  watchLiveDrag,
} from './helpers/drag';
import { seedGroup, seedTabs } from './helpers/seed';
import { rowSelector } from './helpers/tabs';
import { waitUntil } from './helpers/wait';

let s: Session;
let page: Page;
let ids: number[];
let group: number;

beforeAll(async () => {
  s = await startSession();
});
afterAll(async () => {
  await s?.close();
});

/** How far the pointer goes between two looks of the page: less than the placeholder takes, as a hand moves. */
const STEP = 45;

/**
 * Drags the line of `source` by its handle to the viewport height `y`, in steps of STEP px with the page's frames in
 * between (`pointAt`: the `dragover` at that height and two animation frames), holds the pointer there and returns the
 * names of the rows around the placeholder. The place is the one reached by that path: the placeholder pushes the rows
 * below it, so a step jumped in one move would give the place of a list the page never showed. The button is released
 * afterwards.
 */
async function dragToY(source: number, y: number): Promise<{ prev: string; next: string }> {
  const start = await startMouseDrag(page, source);
  const dir = Math.sign(y - Math.round(start.y + 20));
  let at = Math.round(start.y + 20);
  while (Math.abs(y - at) > STEP) {
    at += dir * STEP;
    await pointAt(page, start.x, at);
  }
  await pointAt(page, start.x, y);
  const { prev, next } = (await placeNow(page)) ?? { prev: 'none', next: 'none' };
  await page.mouse.up();
  await waitUntil(page, () => !document.querySelector('.dragging'));
  return { prev, next };
}

beforeEach(async () => {
  await s.reset();
  ids = await seedTabs(s, ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H']);
  group = await seedGroup(s, [ids[3]!, ids[4]!, ids[5]!], 'Trio');
  ({ page } = await s.openPage());
  await waitUntil(page, (id) => !!document.querySelector(`[data-tab-id="${id}"]`), ids[7]);
  await waitUntilGroupSettled(page, group, ids[5]!);
  await watchLiveDrag(page);
});

/** How far the placeholder pushes the rows after it down: its 44 px (half a row and its 2 px borders) and the 15 px spacing. */
const GAP = 59;

/** The list: this page's own tab, A, B, C, group (D, E, F), G, H. `t(i)` names ids[i], `g()` the group. */
const t = (i: number): string => `t${ids[i]}`;
const g = (): string => `g${group}`;
const row = (i: number): string => rowSelector(ids[i]!);
const grp = (): string => `[data-group-id="${group}"]`;

interface Case {
  name: string;
  /** The pointer height, from the box of a line before the drag: `dy` px below its top or bottom. */
  y: (page: Page) => Promise<number>;
  /** What must be before and after the placeholder: the same from above and from below. */
  expect: () => { prev: string; next: string };
}
const top = (selector: () => string, dy: number) => async (p: Page) => (await edge(p, selector())).top + dy;
const bottom = (selector: () => string, dy: number) => async (p: Page) => (await edge(p, selector())).bottom + dy;

// The rows are 80 px high with 15 px between them. The nearer half decides (the middle of a gap is its boundary); on the
// first tab of a group the upper half is before it too (no top-fifth rule, M6 decision 2); every point is at least 6 px
// from such a boundary. The heights are those of the rows at drag start and are the answer going up; going down the
// marker pushes the rows below it down by GAP, so the pointer must be GAP lower for the same place (the first test of
// the file shows that GAP is true).
const cases: Case[] = [
  { name: 'B top+10', y: top(() => row(1), 10), expect: () => ({ prev: t(0), next: t(1) }) },
  { name: 'B top+60', y: top(() => row(1), 60), expect: () => ({ prev: t(1), next: t(2) }) },
  { name: 'C bottom+6', y: bottom(() => row(2), 6), expect: () => ({ prev: t(2), next: g() }) },
  {
    name: 'D top+10 (first in the group, upper half)',
    y: top(() => row(3), 10),
    expect: () => ({ prev: '-', next: t(3) }),
  },
  {
    name: 'D top+25 (first in the group, still the upper half)',
    y: top(() => row(3), 25),
    expect: () => ({ prev: '-', next: t(3) }),
  },
  {
    name: 'D top+60 (first in the group, lower half)',
    y: top(() => row(3), 60),
    expect: () => ({ prev: t(3), next: t(4) }),
  },
  { name: 'E top+10', y: top(() => row(4), 10), expect: () => ({ prev: t(3), next: t(4) }) },
  { name: 'E top+60', y: top(() => row(4), 60), expect: () => ({ prev: t(4), next: t(5) }) },
  { name: 'F bottom+1 (inside the group)', y: bottom(() => row(5), 1), expect: () => ({ prev: t(5), next: '-' }) },
  { name: 'group bottom+6 (below the group)', y: bottom(grp, 6), expect: () => ({ prev: g(), next: t(6) }) },
  { name: 'G top+10', y: top(() => row(6), 10), expect: () => ({ prev: g(), next: t(6) }) },
  { name: 'G top+60', y: top(() => row(6), 60), expect: () => ({ prev: t(6), next: t(7) }) },
];

describe.each([
  // The dragged row's 1 px border makes it 2 px taller at drag start, so the rows below it are 2 px lower than measured.
  ['from above', 0, GAP + 2],
  ['from below', 7, 0],
])('a drag %s', (_direction, sourceIndex, push) => {
  beforeEach(() => page.setViewport({ width: 1200, height: 1400 })); // the whole list fits: no scrolling

  test.each(cases.map((c) => [c.name, c] as const))('%s', async (_name, c) => {
    const y = Math.round(await c.y(page)) + push;
    expect(await dragToY(ids[sourceIndex]!, y)).toEqual(c.expect());
  });
});

describe('a page that is scrolled', () => {
  // 500 px of viewport and 300 px scrolled: C, the group and D to F are visible; the source is C or F.
  test.each([
    ['from above', 2, 4, 10 + GAP + 2, [3, 4]],
    ['from below', 5, 4, 60, [4, 5]],
  ] as const)('E %s gives the same place as on a page that is not scrolled', async (_d, source, target, dy, place) => {
    await page.setViewport({ width: 1200, height: 500 });
    await page.evaluate(() => window.scrollTo(0, 300));
    await waitUntil(page, () => window.scrollY === 300);
    const y = Math.round((await edge(page, row(target))).top + dy);
    expect(await dragToY(ids[source]!, y)).toEqual({ prev: t(place[0]!), next: t(place[1]!) });
  });
});

describe('a pointer at the very top of the viewport of a scrolled page', () => {
  // `clientY` 0 is a position there, not the last event of a drag (release review of 2.0.4): the placeholder follows it.
  test('is followed: the placeholder goes to the place under it', async () => {
    await page.setViewport({ width: 1200, height: 500 });
    const rowB = Math.round(await page.$eval(row(1), (e) => e.getBoundingClientRect().top + window.scrollY));
    // 60 px into row B at the top of the viewport: its lower half, so after B; 90 px lower it is the lower half of C.
    await page.evaluate((y) => window.scrollTo(0, y), rowB + 60);
    await waitUntil(page, (y) => window.scrollY === y, rowB + 60);
    const start = await startMouseDrag(page, ids[5]!);
    await pointAt(page, start.x, 90);
    expect(await placeNow(page)).toMatchObject({ prev: t(2) });
    // Held in the top edge, Chrome autoscrolls the page after a short hold: no wait for the glides, read at once.
    await pointAt(page, start.x, 0, false);
    expect(await placeNow(page)).toMatchObject({ prev: t(1) });
    await page.mouse.up();
    await waitUntil(page, () => !document.querySelector('.dragging'));
  });
});

/** Where the placeholder is now (it is there in every test that asks). */
const here = async () => (await placeNow(page))!;

/** What the placeholder is and what it does to the rows after it, read in the page with it in and out of the list. */
function pushNow(): Promise<{ height: number; shifts: number[] }> {
  return page.evaluate(() => {
    const top = (e: HTMLElement): number => {
      let y = 0;
      for (let n: HTMLElement | null = e; n; n = n.offsetParent as HTMLElement | null) y += n.offsetTop;
      return y;
    };
    const p = document.querySelector<HTMLElement>('.drop-placeholder')!;
    const rows = [...document.querySelectorAll<HTMLElement>('#tabs-container .data-container')].filter(
      (r) => !!(p.compareDocumentPosition(r) & Node.DOCUMENT_POSITION_FOLLOWING) && !r.classList.contains('dragging'),
    );
    const parent = p.parentElement!;
    const next = p.nextSibling;
    const height = p.offsetHeight;
    const withP = rows.map(top);
    p.remove();
    const without = rows.map(top);
    parent.insertBefore(p, next); // the page's own state is as it was
    return { height, shifts: withP.map((t, i) => t - without[i]!) };
  });
}

/** Holds the pointer at each of `heights` in turn (`pointAt`) and returns the place after each. */
async function walk(x: number, heights: number[]): Promise<Array<{ prev: string; next: string }>> {
  const out: Array<{ prev: string; next: string }> = [];
  for (const y of heights) {
    await pointAt(page, x, y);
    const { prev, next } = await here();
    out.push({ prev, next });
  }
  return out;
}

describe('what the placeholder takes (the GAP of this file)', () => {
  test('it is 44 px high and pushes every row after it down by 59 px, in the list and in a group', async () => {
    await page.setViewport({ width: 1200, height: 1400 });
    await watchDragEvents(page);
    const start = await startMouseDrag(page, ids[0]!);
    await waitUntil(page, () => !!document.querySelector('.drop-placeholder'));
    const inList = await pushNow(); // after A, the source
    expect(inList.height).toBe(44);
    expect(inList.shifts.length).toBeGreaterThan(5);
    expect(new Set(inList.shifts)).toEqual(new Set([GAP]));
    // into the group: before D, the first tab of the group (the pointer goes on until the marker is there)
    const d = (await edge(page, row(3))).top;
    await moveUntil(page, start.x, start.y + 20, d + 10, async () => (await here()).in === 'group');
    expect((await here()).next).toBe(t(3));
    const inGroup = await pushNow();
    expect(inGroup.height).toBe(44);
    expect(new Set(inGroup.shifts)).toEqual(new Set([GAP]));
    await page.mouse.up();
    await waitUntil(page, () => !document.querySelector('.dragging'));
  });

  test('at the very first place of the list, with the mouse, it pushes by 46 px: its 2 px margin replaces the row margin', async () => {
    await page.setViewport({ width: 1200, height: 1400 });
    await watchDragEvents(page);
    const start = await startMouseDrag(page, ids[1]!);
    const first = (await edge(page, `#tabs-container > :first-child`)).top; // the page's own tab
    await pointAt(page, start.x, Math.round(first + 2));
    expect(await here()).toMatchObject({ prev: '-', in: 'list' });
    const push = await pushNow();
    expect(push.height).toBe(44);
    expect(new Set(push.shifts)).toEqual(new Set([46]));
    // At the first place the marker takes 46 px, so the first row is drawn from first + 46 to first + 126: its middle is
    // first + 86. The pointer holds the place until it is lower than that, and goes past it below.
    expect((await walk(start.x, [Math.round(first + 68), Math.round(first + 100)])).map((p) => p.prev === '-')).toEqual(
      [true, false],
    );
    await page.mouse.up();
    await waitUntil(page, () => !document.querySelector('.dragging'));
  });
});

describe('the placeholder holds the place of the pointer that is over it, and the rows move as they are drawn', () => {
  // Rows are 80 px high with 15 px between them; B is the row after the source A. At drag start B's top is `b` (A's
  // 1 px border makes it 2 px lower); with the marker after A, B is drawn at b + 2 + 59 and its middle is b + 101.
  // Going down the marker moves from after A to after B when the pointer passes that middle; coming back, with the
  // marker after B and B drawn at b + 2, it moves to after A when the pointer passes B's middle at b + 42.
  test('after A until the middle of B as drawn, after B from there; back up it stays after B down to B as it is then drawn', async () => {
    await page.setViewport({ width: 1200, height: 1400 });
    const b = Math.round((await edge(page, row(1))).top);
    const start = await startMouseDrag(page, ids[0]!);
    const afterA = { prev: t(0), next: t(1) };
    const afterB = { prev: t(1), next: t(2) };
    const places = await walk(start.x, [
      b + 40, // over the placeholder: after A
      b + 71, // 10 px into B as it is drawn (b + 61): still after A
      b + 85, // a good way into B, short of its drawn middle
      b + 115, // past the middle: after B
      b + 60, // coming back: B is above the marker again, drawn at b + 2; the pointer is in its lower half
      b + 20, // past its middle (b + 42): after A
    ]);
    expect(places).toEqual([afterA, afterA, afterA, afterB, afterB, afterA]);
    await page.mouse.up();
    await waitUntil(page, () => !document.querySelector('.dragging'));
  });

  test('the same height gives the place the pointer came from, and holding it there changes nothing', async () => {
    await page.setViewport({ width: 1200, height: 1400 });
    const b = Math.round((await edge(page, row(1))).top);
    const start = await startMouseDrag(page, ids[0]!);
    const afterA = { prev: t(0), next: t(1) };
    const afterB = { prev: t(1), next: t(2) };
    const y = b + 70; // between the two boundaries (b + 42 and b + 101)
    expect(await walk(start.x, [b + 20, y])).toEqual([afterA, afterA]); // from above
    await walk(start.x, [b + 115]);
    // from below, and jiggling by a pixel at the same height: no flicker
    expect(await walk(start.x, [y, y + 1, y, y + 1, y])).toEqual([afterB, afterB, afterB, afterB, afterB]);
    await page.mouse.up();
    await waitUntil(page, () => !document.querySelector('.dragging'));
  });

  test('a group header: its upper half is before the group, its lower half first in it', async () => {
    await page.setViewport({ width: 1200, height: 1400 });
    const start = await startMouseDrag(page, ids[0]!);
    const c = Math.round((await edge(page, row(2))).bottom);
    await walk(start.x, [c + 30, c + 75]); // down to the group's header, the marker after C
    const header = await edge(page, `${grp()} .tab-group-header`);
    const upper = Math.round(header.top + header.height / 4);
    expect(await walk(start.x, [upper])).toEqual([{ prev: t(2), next: g() }]); // before the group
    const moved = await edge(page, `${grp()} .tab-group-header`); // pushed down by the placeholder
    const lower = Math.round(moved.top + (moved.height * 3) / 4);
    expect((await walk(start.x, [lower]))[0]).toEqual({ prev: '-', next: t(3) }); // first in the group
    expect((await here()).in).toBe('group');
    await page.mouse.up();
    await waitUntil(page, () => !document.querySelector('.dragging'));
  });
});
