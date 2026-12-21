/**
 * M6 Drag round 8 (Astra's 2.0.4 release review, A and B). A: an open group's box had a fixed height limit and hid its
 * overflow, so rows that joined it without a full redraw (the selection dialog moving the tabs of one group into the next,
 * tabs grouped by another extension or the browser) were cut off; since round 9 the box has no limit, and every row must
 * be wholly inside it. B: a drag whose
 * own row sat in a group's box ends when that box goes (the group is ungrouped), and moves nothing.
 */
import type { Page } from 'puppeteer';
import { type Session, startSession } from './helpers/session';
import { seedGroup, seedTabs } from './helpers/seed';
import { rowIds, rowSelector } from './helpers/tabs';
import { placeNow, startGroupDrag, waitForTransitions } from './helpers/drag';
import { startsWithin100ms, waitForGroupRemovalHandled, watchEventHandlers, watchGroupRemoval } from './helpers/events';
import { waitForElement, waitForValue, waitUntil } from './helpers/wait';

let s: Session;
let page: Page;

beforeAll(async () => {
  s = await startSession();
});
afterAll(async () => {
  await s?.close();
});
beforeEach(() => s.reset());

const strip = (): Promise<{ id: number; group: number }[]> =>
  s.run(async () =>
    (await chrome.tabs.query({ currentWindow: true })).map((t) => ({ id: t.id as number, group: t.groupId })),
  );
const chromeOrder = async (): Promise<number[]> => (await strip()).map((t) => t.id);

/** The group id of every row of the list, in order (-1 for a loose row). */
const listGroups = (): Promise<number[]> =>
  page.evaluate(() =>
    [...document.querySelectorAll('#tabs-container .data-container')].map((e) => {
      const g = e.closest('.tab-group-container') as HTMLElement | null;
      return g ? Number(g.dataset['groupId']) : -1;
    }),
  );

/** Waits until the list shows the strip's order and grouping, and no transition runs in the list (not the theme buttons' motion: see `waitForTransitions`). */
async function agree(): Promise<void> {
  await waitForValue(() => rowIds(page), await chromeOrder());
  await waitForValue(
    listGroups,
    (await strip()).map((t) => t.group),
  );
  await waitForTransitions(page);
}

/** How many px of each shown row of the group's box lie outside the box (0 for a row wholly inside). */
const clipped = (group: number): Promise<{ id: string; outside: number }[]> =>
  page.evaluate((g) => {
    const box = document.querySelector(`[data-group-id="${g}"] .tab-group-content`)!.getBoundingClientRect();
    return [...document.querySelectorAll(`[data-group-id="${g}"] .tab-group-content .data-container`)]
      .filter((r) => !r.classList.contains('hidden'))
      .map((r) => {
        const b = r.getBoundingClientRect();
        const inside = Math.max(0, Math.min(b.bottom, box.bottom) - Math.max(b.top, box.top));
        return { id: (r as HTMLElement).dataset['tabId']!, outside: Math.round(b.height - inside) };
      });
  }, group);

async function open(ids: number[]): Promise<void> {
  ({ page } = await s.openPage());
  await waitUntil(page, (id) => !!document.querySelector(`[data-tab-id="${id}"]`), ids[ids.length - 1]!);
  await agree();
}

describe('every row of an open group is inside its box after tabs join it (round 8, A)', () => {
  test('the selection dialog moves the tabs of one group into the next; a keyboard drag can then drop at its last place', async () => {
    const ids = await seedTabs(s, ['A', 'B', 'C', 'D', 'E', 'F', 'G']);
    const [a, b, c, d, e, f] = ids as [number, number, number, number, number, number, number];
    await seedGroup(s, [b, c, d], 'G1', 'blue');
    const g2 = await seedGroup(s, [e, f], 'G2', 'red');
    await open(ids);

    await page.focus(rowSelector(b));
    await page.keyboard.press('s');
    for (const id of [b, c, d]) {
      await page.focus(rowSelector(id));
      await page.keyboard.press('Enter');
      await waitForElement(page, `${rowSelector(id)}.selected`);
    }
    await page.keyboard.press('s');
    await waitForElement(page, '#action-dialog[open]');
    await page.click('#action-dialog button[value="move"]');
    await waitForElement(page, '#name-move-dialog[open]');
    await page.click(`#name-move-dialog label[for="group-${g2}"]`);
    await page.click('#name-move-dialog button.confirm');
    await waitUntil(page, () => !document.querySelector('#name-move-dialog'));
    await waitForValue(async () => (await strip()).filter((t) => t.group === g2).length, 5);
    await agree();
    expect((await clipped(g2)).filter((r) => r.outside > 0)).toEqual([]);

    await page.focus(rowSelector(a));
    await page.keyboard.press('d');
    await waitUntil(page, () => !!document.querySelector('.drop-placeholder'));
    for (let i = 0; i < 30; i++) {
      const place = await placeNow(page);
      if (place?.in === 'group' && place.prev === `t${f}` && place.next === '-') break;
      await page.keyboard.press('ArrowDown');
    }
    expect(await placeNow(page)).toEqual({ prev: `t${f}`, next: '-', in: 'group' });
    const marker = await page.evaluate((g) => {
      const box = document.querySelector(`[data-group-id="${g}"] .tab-group-content`)!.getBoundingClientRect();
      const m = document.querySelector('.drop-placeholder')!.getBoundingClientRect();
      return {
        height: m.height,
        outside: m.height - Math.max(0, Math.min(m.bottom, box.bottom) - Math.max(m.top, box.top)),
      };
    }, g2);
    expect(marker.height).toBeGreaterThan(0);
    expect(Math.round(marker.outside)).toBe(0);

    await page.keyboard.press('Enter');
    const want = [b, c, d, e, f, a, ids[6]!];
    const mine = async () => (await strip()).filter((t) => ids.includes(t.id));
    await waitForValue(async () => (await mine()).map((t) => t.id), want);
    expect((await mine()).map((t) => t.group)).toEqual([g2, g2, g2, g2, g2, g2, -1]);
    await waitUntil(page, () => !document.querySelector('.dragging'));
  });

  test('loose tabs grouped into an open group by another caller (no tabs.onMoved)', async () => {
    const ids = await seedTabs(s, ['A', 'B', 'C', 'D', 'E', 'F']);
    const [, b, c, d, e] = ids as [number, number, number, number, number, number];
    const g = await seedGroup(s, [b, c], 'G1', 'blue');
    await open(ids);
    await s.run(
      async (t, gid) => void (await chrome.tabs.group({ tabIds: t as [number, ...number[]], groupId: gid })),
      [d, e],
      g,
    );
    await waitForValue(async () => (await strip()).filter((t) => t.group === g).length, 4);
    await agree();
    expect(await clipped(g)).toHaveLength(4);
    expect((await clipped(g)).filter((r) => r.outside > 0)).toEqual([]);
  });
});

describe('a drag whose own row was in the box that goes ends (round 8, B)', () => {
  async function seed(): Promise<{ ids: number[]; group: number }> {
    const ids = await seedTabs(s, ['A', 'B', 'C', 'D', 'E']);
    const group = await seedGroup(s, [ids[2]!], 'Only');
    await open(ids);
    return { ids, group };
  }

  async function ungroupAndWait(c: number, group: number): Promise<void> {
    await watchEventHandlers(page);
    await watchGroupRemoval(page);
    await s.run(async (id) => void (await chrome.tabs.ungroup(id)), c);
    await waitUntil(page, (g) => !document.querySelector(`[data-group-id="${g}"]`), group);
    await waitForGroupRemovalHandled(page);
    // No redraw is on its way: only the removal's own handler can have ended the drag (a redraw does that too, later).
    expect(await startsWithin100ms(page)).toEqual({ started: 0, queries: 0 });
  }

  test('keyboard: the group is dragged, its tab is ungrouped; no marker, no drag, nothing moved', async () => {
    const { ids, group } = await seed();
    const [, , c, d, e] = ids as [number, number, number, number, number];
    await page.focus(`[data-group-id="${group}"] .tab-group-header`);
    await page.keyboard.press('d');
    await waitUntil(page, () => !!document.querySelector('.drop-placeholder'));
    for (let i = 0; i < 20; i++) {
      const place = await placeNow(page);
      if (place?.prev === `t${d}` && place.next === `t${e}`) break;
      await page.keyboard.press('ArrowDown');
    }
    expect(await placeNow(page)).toMatchObject({ prev: `t${d}`, next: `t${e}` });
    const before = await chromeOrder();
    await ungroupAndWait(c, group);
    expect(await page.evaluate(() => document.querySelectorAll('.drop-placeholder').length)).toBe(0);
    expect(await page.evaluate(() => document.querySelectorAll('.dragging, .dragging-group').length)).toBe(0);
    await page.focus(rowSelector(d));
    await page.keyboard.press('d');
    await waitUntil(page, () => !!document.querySelector('.drop-placeholder'));
    await page.keyboard.press('Escape');
    expect(await chromeOrder()).toEqual(before);
    expect((await strip()).every((t) => t.group === -1)).toBe(true);
  });

  // Already true before round 8 (the mouse drag follows the pointer and ends itself): kept as a guard for the call B adds.
  test('mouse: the group is dragged, its tab is ungrouped; the drag ends and nothing moved', async () => {
    const { ids, group } = await seed();
    const [, , c] = ids as [number, number, number, number, number];
    const before = await chromeOrder();
    const { x, y } = await startGroupDrag(page, group);
    await ungroupAndWait(c, group);
    expect(await page.evaluate(() => document.querySelectorAll('.drop-placeholder').length)).toBe(0);
    expect(await page.evaluate(() => document.querySelectorAll('.dragging, .dragging-group').length)).toBe(0);
    await page.mouse.move(x, y + 40, { steps: 5 });
    await page.mouse.up();
    expect(await chromeOrder()).toEqual(before);
    expect((await strip()).every((t) => t.group === -1)).toBe(true);
  });
});

// Astra's 2.0.4 release review, D: a group whose last member is a hidden TabList page (Hide TabList on, `chrome://newtab/`)
// still has a row, hidden: its box is not empty, so the removal of the group redraws. Chrome tells the page about the
// membership change (`tabs.onUpdated`) and the removal (`tabGroups.onRemoved`); each handler asks `windows.getCurrent`
// first. The test answers the removal's call first and keeps the membership handler's answer back until the removal has been
// handled, the order a box that counted only shown rows would take out the hidden row with its box.
describe('a group whose last tab is a hidden TabList page (release review, D)', () => {
  test('the removal is handled before the tab leaves the group: the list is redrawn and keeps every tab', async () => {
    await s.run(async () => void (await chrome.storage.sync.set({ hide_tablist: true, keep_one_tablist: false })));
    const ids = await seedTabs(s, ['A', 'B', 'C']);
    const [, b] = ids as [number, number, number];
    const group = await seedGroup(s, [b], 'Hidden');
    await open(ids);
    // The member becomes a new tab page, which Hide TabList hides; its row stays in the box.
    await page.evaluate((id) => chrome.tabs.update(id, { url: 'chrome://newtab/' }), b);
    await waitUntil(page, (g) => !!document.querySelector(`[data-group-id="${g}"] .data-container.hidden`), group);

    // Arm: the answer of the `windows.getCurrent` call that the membership event started waits for the removal's answer.
    await page.evaluate(() => {
      const w = window as unknown as { __order: { log: string[]; release: () => void } };
      const log: string[] = [];
      let release!: () => void;
      const removalHandled = new Promise<void>((resolve) => (release = resolve));
      w.__order = { log, release };
      const real = chrome.windows.getCurrent.bind(chrome.windows);
      const calls: { held: boolean; removal: boolean }[] = [];
      (chrome.windows as any).getCurrent = async (...args: unknown[]) => {
        const me = { held: false, removal: false };
        calls.push(me);
        const win = await (real as (...a: unknown[]) => Promise<chrome.windows.Window>)(...args);
        if (me.removal) {
          log.push('removal answered');
          setTimeout(() => release(), 0); // the removal's own continuation runs first, in the microtasks after this answer
        } else if (me.held) {
          await removalHandled;
          log.push('membership answered');
        }
        return win;
      };
      // The page's own listeners ran first for each event, so the newest call is the one that event started.
      chrome.tabs.onUpdated.addListener((_id, info) => {
        if (info.groupId === -1) calls.at(-1)!.held = true;
      });
      chrome.tabGroups.onRemoved.addListener(() => (calls.at(-1)!.removal = true));
    });
    // An old row that has nothing to do with the group, and the old box: the redraw replaces both.
    await page.evaluate((g) => {
      const w = window as unknown as { __old: Element[] };
      w.__old = [
        document.querySelector('#tabs-container .data-container:not(.hidden)')!,
        document.querySelector(`[data-group-id="${g}"]`)!,
      ];
    }, group);
    await s.run(async (id) => void (await chrome.tabs.ungroup(id)), b);
    await waitUntil(page, () => ((window as any).__order.log as string[]).length === 2);
    expect(await page.evaluate(() => (window as any).__order.log)).toEqual(['removal answered', 'membership answered']);
    // Both answers are in; the redraw follows. A box that held only the hidden row and was not redrawn leaves the old nodes.
    await waitUntil(page, () => ((window as any).__old as Element[]).every((e) => !e.isConnected));

    await agree();
    expect((await strip()).every((t) => t.group === -1)).toBe(true);
    expect(await rowIds(page)).toEqual(await chromeOrder());
  });
});
