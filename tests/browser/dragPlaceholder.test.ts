/**
 * Where the drop placeholder goes for a pointer position during a real mouse drag (docs/design.md §5): the same place
 * whether the pointer came from above or from below, and whether the page is scrolled. Only the placeholder is
 * looked at; the order of tabs after a drop is in dragDrop.test.ts.
 */
import type { Page } from 'puppeteer';
import { type Session, startSession } from './helpers/session';
import { edge, startMouseDrag, waitUntilGroupSettled } from './helpers/drag';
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
// a group drops before it only in its top 20 % (16 px); every point is at least 6 px from such a boundary.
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
  ['from above', 0],
  ['from below', 7],
])('a drag %s', (_direction, sourceIndex) => {
  beforeEach(() => page.setViewport({ width: 1200, height: 1400 })); // the whole list fits: no scrolling

  test.each(cases.map((c) => [c.name, c] as const))('%s', async (_name, c) => {
    const y = Math.round(await c.y(page));
    const seen = await dragToY(ids[sourceIndex]!, y);
    expect({ prev: seen.prev, next: seen.next }).toEqual(c.expect());
  });
});

describe('a page that is scrolled', () => {
  // 500 px of viewport and 300 px scrolled: C, the group and D to F are visible; the source is C or F.
  test.each([
    ['from above', 2, 4, 10, [3, 4]],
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
