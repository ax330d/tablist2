/**
 * Where the drop placeholder goes for a pointer position during a real mouse drag (docs/design.md §5): the rows are
 * taken as they are shown, so the placeholder, which pushes the rows below it down, makes the marker move on later
 * going down than going up; going up it is where it always was. Also on a scrolled page. Only the placeholder is
 * looked at; the order of tabs after a drop is in dragDrop.test.ts.
 */
import type { Page } from 'puppeteer';
import { type Session, startSession } from './helpers/session';
import { edge, moveUntil, startMouseDrag, waitUntilGroupSettled, watchDragEvents } from './helpers/drag';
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

/** What the page showed after one `drag` event: the pointer height and the neighbours of the placeholder. */
interface Seen {
  clientY: number;
  prev: string;
  next: string;
}

/** Records, after the page's own handlers, where the placeholder is on every `drag` event. */
async function recordDragEvents(): Promise<void> {
  await page.evaluate(() => {
    const name = (e: Element | null): string => {
      const d = (e as HTMLElement | null)?.dataset;
      return !d ? '-' : d['tabId'] ? `t${d['tabId']}` : d['groupId'] ? `g${d['groupId']}` : '?';
    };
    const seen: Seen[] = [];
    (window as unknown as { __seen: Seen[] }).__seen = seen;
    // On `document`, so it runs after the list's own listener of the same event (bubbling order).
    document.addEventListener('drag', (e) => {
      const p = document.querySelector('.drop-placeholder');
      seen.push({
        clientY: e.clientY,
        prev: p ? name(p.previousElementSibling) : 'none',
        next: p ? name(p.nextElementSibling) : 'none',
      });
    });
  });
}

/**
 * Drags the line of `source` by its handle to the viewport height `y` and returns what the page showed on the first
 * `drag` event at that height. Chrome sends the `drag` event of a move with the previous pointer position and sends
 * none while the pointer rests (observed in Chrome for Testing 158 on macOS), so the last moves are 3 px and the
 * wait is for an event within 3 px of `y`, never a fixed pause. The button is released afterwards.
 */
async function dragToY(source: number, y: number): Promise<Seen> {
  await recordDragEvents();
  const start = await startMouseDrag(page, source);
  const dir = Math.sign(y - (start.y + 20));
  let at = start.y + 20;
  while (Math.abs(y - at) > 12) {
    at += dir * 6;
    await page.mouse.move(start.x, at);
  }
  const before = await page.evaluate(() => (window as unknown as { __seen: Seen[] }).__seen.length);
  while (at !== y) {
    at += dir * Math.min(3, Math.abs(y - at));
    await page.mouse.move(start.x, at);
  }
  await waitUntil(
    page,
    (y, before) => {
      const seen = (window as unknown as { __seen: Seen[] }).__seen;
      return seen.length > before && Math.abs(seen[seen.length - 1]!.clientY - y) <= 3;
    },
    y,
    before,
  );
  const seen = await page.evaluate(() => (window as unknown as { __seen: Seen[] }).__seen.at(-1)!);
  await page.mouse.up();
  await waitUntil(page, () => !document.querySelector('.dragging'));
  return seen;
}

beforeEach(async () => {
  await s.reset();
  ids = await seedTabs(s, ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H']);
  group = await seedGroup(s, [ids[3]!, ids[4]!, ids[5]!], 'Trio');
  ({ page } = await s.openPage());
  await waitUntil(page, (id) => !!document.querySelector(`[data-tab-id="${id}"]`), ids[7]);
  await waitUntilGroupSettled(page, group, ids[5]!);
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

// The rows are 80 px high with 15 px between them. The nearest edge splits the gap at its middle, and the first tab of
// a group drops before it only in its top 20 % (16 px); every point is at least 6 px from such a boundary. The heights
// are those of the rows at drag start and are the answer going up; going down the marker pushes the rows below it down
// by GAP, so the pointer must be GAP lower for the same place (the first test of the file shows that GAP is true).
const cases: Case[] = [
  { name: 'B top+10', y: top(() => row(1), 10), expect: () => ({ prev: t(0), next: t(1) }) },
  { name: 'B top+60', y: top(() => row(1), 60), expect: () => ({ prev: t(1), next: t(2) }) },
  { name: 'C bottom+6', y: bottom(() => row(2), 6), expect: () => ({ prev: t(2), next: g() }) },
  {
    name: 'D top+10 (first in the group, upper 20 %)',
    y: top(() => row(3), 10),
    expect: () => ({ prev: '-', next: t(3) }),
  },
  {
    name: 'D top+20 (first in the group, past 20 % and short of 30 %)',
    y: top(() => row(3), 20),
    expect: () => ({ prev: t(3), next: t(4) }),
  },
  {
    name: 'D top+25 (first in the group, below 20 %)',
    y: top(() => row(3), 25),
    expect: () => ({ prev: t(3), next: t(4) }),
  },
  { name: 'E top+10', y: top(() => row(4), 10), expect: () => ({ prev: t(3), next: t(4) }) },
  { name: 'E top+60', y: top(() => row(4), 60), expect: () => ({ prev: t(4), next: t(5) }) },
  { name: 'F bottom+1 (inside the group)', y: bottom(() => row(5), 1), expect: () => ({ prev: t(5), next: '-' }) },
  { name: 'group bottom-1 (below the group)', y: bottom(grp, -1), expect: () => ({ prev: g(), next: t(6) }) },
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
    const seen = await dragToY(ids[sourceIndex]!, y);
    expect({ prev: seen.prev, next: seen.next }).toEqual(c.expect());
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
    const seen = await dragToY(ids[source]!, y);
    expect({ prev: seen.prev, next: seen.next }).toEqual({ prev: t(place[0]!), next: t(place[1]!) });
  });
});

describe('a pointer at the very top of the viewport of a scrolled page', () => {
  // `clientY` 0 is a position there, not the last event of a drag (release review of 2.0.4): the placeholder follows it.
  test('is followed: the placeholder goes to the place under it', async () => {
    await page.setViewport({ width: 1200, height: 500 });
    const rowB = Math.round(await page.$eval(row(1), (e) => e.getBoundingClientRect().top + window.scrollY));
    // 60 px into row B at the top of the viewport: the nearest edge is the bottom of B; 90 px lower it is the bottom of C.
    await page.evaluate((y) => window.scrollTo(0, y), rowB + 60);
    await waitUntil(page, (y) => window.scrollY === y, rowB + 60);
    await recordDragEvents();
    const start = await startMouseDrag(page, ids[5]!);
    const seenAt = (clientY: number) =>
      waitUntil(
        page,
        (clientY) => (window as unknown as { __seen: Seen[] }).__seen.some((s) => s.clientY === clientY),
        clientY,
      );
    for (let y = start.y + 20; y > 90; y -= 6) await page.mouse.move(start.x, y);
    await page.mouse.move(start.x, 90);
    await page.mouse.move(start.x, 91); // Chrome sends each `drag` with the previous position
    await seenAt(90);
    const lower = await page.evaluate(() => (window as unknown as { __seen: Seen[] }).__seen.at(-1)!);
    expect(lower).toMatchObject({ clientY: 90, prev: t(2) });
    await page.mouse.move(start.x, 0);
    await page.mouse.move(start.x, 1);
    await seenAt(0);
    const top = await page.evaluate(() =>
      (window as unknown as { __seen: Seen[] }).__seen.find((s) => s.clientY === 0)!,
    );
    expect(top).toMatchObject({ prev: t(1) });
    await page.mouse.up();
    await waitUntil(page, () => !document.querySelector('.dragging'));
  });
});

/** Where the placeholder is now: the names of the rows around it, and where it is (the list or a group). */
function placeNow(): Promise<{ prev: string; next: string; in: string }> {
  return page.evaluate(() => {
    const name = (e: Element | null): string => {
      const d = (e as HTMLElement | null)?.dataset;
      return !d ? '-' : d['tabId'] ? `t${d['tabId']}` : d['groupId'] ? `g${d['groupId']}` : '?';
    };
    const p = document.querySelector('.drop-placeholder');
    return {
      prev: p ? name(p.previousElementSibling) : 'none',
      next: p ? name(p.nextElementSibling) : 'none',
      in: p?.parentElement?.classList.contains('tab-group-content') ? 'group' : 'list',
    };
  });
}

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

/** Moves the pointer through `heights` in turn, each seen by a `drag` event, and returns the place after each. */
async function walk(x: number, from: number, heights: number[]): Promise<Array<{ prev: string; next: string }>> {
  const out: Array<{ prev: string; next: string }> = [];
  let at = from;
  for (const y of heights) {
    await moveUntil(page, x, at, y, async () => true);
    at = Math.round(y);
    const { prev, next } = await placeNow();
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
    await moveUntil(page, start.x, start.y + 20, d + 10, async () => (await placeNow()).in === 'group');
    expect((await placeNow()).next).toBe(t(3));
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
    await moveUntil(page, start.x, start.y + 20, first + 2, async () => (await placeNow()).prev === '-');
    expect(await placeNow()).toMatchObject({ prev: '-', in: 'list' });
    const push = await pushNow();
    expect(push.height).toBe(44);
    expect(new Set(push.shifts)).toEqual(new Set([46]));
    // The marker is measured to push by 46 here, so going down it leaves this place when the pointer is 46 px lower than
    // the top of the first row plus its top fifth (16 px): 62 px. With 59 px, as in the rest of the list, it would
    // stay up to 75 px. 68 px is 6 and 7 px from the two.
    await walk(start.x, Math.round(first + 2), [Math.round(first + 68)]);
    expect((await placeNow()).prev).not.toBe('-');
    await page.mouse.up();
    await waitUntil(page, () => !document.querySelector('.dragging'));
  });
});

describe('dragging down, the marker moves on when the pointer passes the middle of the row as it is shown', () => {
  // Rows are 80 px high with 15 px between them; B is the row after the source A. At drag start B's top is `b` (A's
  // 1 px border makes it 2 px lower); with the marker after A, B is shown at b + 2 + 59. The marker moves from after A
  // to after B at the middle between A's bottom and B's bottom plus GAP: about b + 93. Coming back it moves at b + 34.
  test('after A until about b + 93, after B from there; back up it stays after B down to about b + 34', async () => {
    await page.setViewport({ width: 1200, height: 1400 });
    await watchDragEvents(page);
    const b = Math.round((await edge(page, row(1))).top);
    const start = await startMouseDrag(page, ids[0]!);
    const afterA = { prev: t(0), next: t(1) };
    const afterB = { prev: t(1), next: t(2) };
    const places = await walk(start.x, start.y + 20, [
      b + 40, // above B as it is shown (b + 61): after A (the dragged row)
      b + 71, // 10 px into B as it is shown: still after A (d03e2b6 and 2.0.4 are after B from b + 35)
      b + 85, // a good way into B, short of its shown middle
      b + 101, // past the middle: after B
      b + 60, // coming back: B is above the marker again, its boundary is its own middle (b + 34)
      b + 40,
      b + 20, // past it
    ]);
    expect(places).toEqual([afterA, afterA, afterA, afterB, afterB, afterB, afterA]);
    await page.mouse.up();
    await waitUntil(page, () => !document.querySelector('.dragging'));
  });

  test('the same height gives the place the pointer came from, and holding it there changes nothing', async () => {
    await page.setViewport({ width: 1200, height: 1400 });
    await watchDragEvents(page);
    const b = Math.round((await edge(page, row(1))).top);
    const start = await startMouseDrag(page, ids[0]!);
    const afterA = { prev: t(0), next: t(1) };
    const afterB = { prev: t(1), next: t(2) };
    const y = b + 70; // between the two boundaries (b + 34 and b + 93)
    expect(await walk(start.x, start.y + 20, [y])).toEqual([afterA]); // from above
    await walk(start.x, y, [b + 110]);
    // from below, and jiggling by a pixel at the same height: no flicker
    expect(await walk(start.x, b + 110, [y, y + 1, y, y + 1, y])).toEqual([afterB, afterB, afterB, afterB, afterB]);
    await page.mouse.up();
    await waitUntil(page, () => !document.querySelector('.dragging'));
  });

  test('into a group the marker enters at the shifted boundary, and the top fifth of the first tab is the one as shown', async () => {
    await page.setViewport({ width: 1200, height: 1400 });
    await watchDragEvents(page);
    const d = Math.round((await edge(page, row(3))).top); // D, the first tab of the group
    const start = await startMouseDrag(page, ids[0]!);
    const afterC = { prev: t(2), next: g() };
    const beforeD = { prev: '-', next: t(3) };
    const afterD = { prev: t(3), next: t(4) };
    // Marker after C: the group is shown 59 lower. It is entered about d + 30 (the middle of the gap between C and D,
    // plus GAP); D, shown at d + 61, keeps the marker before it up to its top fifth (d + 61 + 16).
    const places = await walk(start.x, start.y + 20, [d + 10, d + 20, d + 45, d + 70, d + 95]);
    expect(places).toEqual([afterC, afterC, beforeD, beforeD, afterD]);
    // back up: the pointer 15 px into D (inside D as it is when the marker is after it) is in the top fifth: before D
    const back = await walk(start.x, d + 95, [d + 40, d + 10]);
    expect(back[1]).toEqual(beforeD);
    await page.mouse.up();
    await waitUntil(page, () => !document.querySelector('.dragging'));
  });
});
