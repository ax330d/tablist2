/**
 * Dragging with the real mouse inside the list: a tab to another place, into a group and out of a group; the order and
 * the group of every tab are read from Chrome. Keyboard drag is in navigation.test.ts. docs/design.md §5.
 */
import type { Page } from 'puppeteer';
import { type Session, startSession } from './helpers/session';
import { seedGroup, seedTabs } from './helpers/seed';
import { rowIds, rowSelector } from './helpers/tabs';
import { waitForElement, waitForValue, waitUntil } from './helpers/wait';

let s: Session;
let page: Page;
let ids: number[];

beforeAll(async () => {
  s = await startSession();
});
afterAll(async () => {
  await s?.close();
});

/** `[tab id, group id]` of each of our tabs in Chrome's order (group -1: none). */
async function tabsInChrome(): Promise<Array<[number, number]>> {
  const tabs = await s.run(async () =>
    (await chrome.tabs.query({ currentWindow: true })).map((t) => [t.id, t.groupId]),
  );
  return (tabs as Array<[number, number]>).filter(([id]) => ids.includes(id));
}

/** Waits until Chrome has our tabs in `expected` order and groups, and the page's list shows the same order. */
async function expectTabs(expected: Array<[number, number]>): Promise<void> {
  await waitForValue(tabsInChrome, expected);
  await waitForValue(
    async () => (await rowIds(page)).filter((id) => ids.includes(id)),
    expected.map(([id]) => id),
  );
}

/** Where a drag ends: right below the element `after`, or right above the element `before` (a CSS selector). */
type DropAt = { after: string } | { before: string };

/**
 * Presses on the drag handle of a tab and starts the drag: moves 1 px at a time, 20 px in all, staying inside the
 * row, then waits until the page marks the row as dragged. Chrome starts a drag only if the move that first passes
 * its drag threshold is still over the dragged row (a first move of 50 px past the row starts none; observed in Chrome
 * for Testing 158 on macOS), and the threshold is larger on Linux than on macOS (observed in the same Chrome version
 * on CI run 48118038544: three 1 px moves started no drag there). No documentation states the threshold; both
 * observations hold for that Chrome version only. Returns the x of the handle.
 */
async function startDrag(tabId: number): Promise<number> {
  await page.hover(rowSelector(tabId));
  const box = await (await page.$(`${rowSelector(tabId)} .drag-handle`))?.boundingBox();
  if (!box) throw new Error('the drag handle has no box');
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x, y + 20, { steps: 20 });
  await waitForElement(page, `${rowSelector(tabId)}.dragging`);
  return x;
}

/**
 * Drags the line of `tabId` by its handle with the real mouse to `at` and drops it there, once the page shows its drop
 * placeholder there. The page moves the placeholder on the `drag` events Chrome sends while the button is down, which
 * come at their own pace, so the button is released only when the placeholder is where a person would see it.
 * Puppeteer's `mouse` sends real input events, and Chrome starts and ends a real drag. https://pptr.dev/api/puppeteer.mouse
 */
async function dragTo(tabId: number, at: DropAt): Promise<void> {
  const [selector, side, y] =
    'after' in at
      ? ([at.after, 'previousElementSibling', (await edge(at.after)).bottom] as const)
      : ([at.before, 'nextElementSibling', (await edge(at.before)).top + 2] as const);
  const x = await startDrag(tabId);
  await page.mouse.move(x, y, { steps: 10 });
  await waitUntil(
    page,
    (side, selector) => document.querySelector('.drop-placeholder')?.[side]?.matches(selector) === true,
    side,
    selector,
  );
  await page.mouse.up();
}

/** The top and bottom edge of an element, in page coordinates. */
const edge = (selector: string): Promise<{ top: number; bottom: number }> =>
  page.$eval(selector, (e) => {
    const { top, bottom } = e.getBoundingClientRect();
    return { top, bottom };
  });

/**
 * Waits until the group's box reaches below its last tab: right after it is drawn, the group is as tall as its tabs
 * and grows by its padding a moment later, and the drop positions of a drag are measured when the drag starts.
 */
async function waitUntilGroupSettled(group: number, lastTab: number): Promise<void> {
  await waitUntil(
    page,
    (group, lastTab) =>
      document.querySelector(`[data-group-id="${group}"]`)!.getBoundingClientRect().bottom >
      document.querySelector(`[data-tab-id="${lastTab}"]`)!.getBoundingClientRect().bottom + 4,
    group,
    lastTab,
  );
}

beforeEach(async () => {
  await s.reset();
  ids = await seedTabs(s, ['A', 'B', 'C', 'D']);
  ({ page } = await s.openPage());
  await waitUntil(page, (id) => !!document.querySelector(`[data-tab-id="${id}"]`), ids[3]);
});

test('a tab dragged below another one moves there', async () => {
  const [a, b, c, d] = ids as [number, number, number, number];
  await dragTo(a, { after: rowSelector(c) });
  await expectTabs([
    [b, -1],
    [c, -1],
    [a, -1],
    [d, -1],
  ]);
});

test('a tab dragged above the first one moves to the top', async () => {
  const [a, b, c, d] = ids as [number, number, number, number];
  await dragTo(d, { before: rowSelector(a) });
  await expectTabs([
    [d, -1],
    [a, -1],
    [b, -1],
    [c, -1],
  ]);
});

test('a tab dragged between two tabs of a group joins the group', async () => {
  const [a, b, c, d] = ids as [number, number, number, number];
  const group = await seedGroup(s, [c, d], 'Pair');
  await waitForElement(page, `[data-group-id="${group}"] [data-tab-id="${d}"]`);
  await dragTo(a, { after: rowSelector(c) });
  await expectTabs([
    [b, -1],
    [c, group],
    [a, group],
    [d, group],
  ]);
});

test('a tab dragged out of a group to the top of the list leaves the group and moves there', async () => {
  const [a, b, c, d] = ids as [number, number, number, number];
  const group = await seedGroup(s, [b, c], 'Pair');
  await waitForElement(page, `[data-group-id="${group}"] [data-tab-id="${c}"]`);
  await dragTo(b, { before: rowSelector(a) });
  await expectTabs([
    [b, -1],
    [a, -1],
    [c, group],
    [d, -1],
  ]);
});

test('a tab dragged out of a group between two loose tabs leaves the group and moves there', async () => {
  const [a, b, c, d] = ids as [number, number, number, number];
  const group = await seedGroup(s, [c, d], 'Pair');
  await waitForElement(page, `[data-group-id="${group}"] [data-tab-id="${d}"]`);
  await dragTo(c, { after: rowSelector(a) });
  await expectTabs([
    [a, -1],
    [c, -1],
    [b, -1],
    [d, group],
  ]);
});

// N3: Chrome's own `tabs.move` already puts a tab into a group when the target index is between two tabs of it, and
// takes it out when the target is outside the group's range, so the tests above pass without the page's `tabs.group` or
// `tabs.ungroup` call. At the end of a group the move alone leaves the tab where it was: only the page's call changes
// the group. https://developer.chrome.com/docs/extensions/reference/api/tabs#method-move
test('a tab dragged to the end of a group, below its last tab, joins the group', async () => {
  const [a, b, c, d] = ids as [number, number, number, number];
  const group = await seedGroup(s, [c, d], 'Pair');
  await waitForElement(page, `[data-group-id="${group}"] [data-tab-id="${d}"]`);
  await waitUntilGroupSettled(group, d);
  await dragTo(a, { after: rowSelector(d) });
  await expectTabs([
    [b, -1],
    [c, group],
    [d, group],
    [a, group],
  ]);
});

test('the last tab of a group dragged to just below the group leaves the group and stays where it is', async () => {
  const [a, b, c, d] = ids as [number, number, number, number];
  const group = await seedGroup(s, [b, c], 'Pair');
  await waitForElement(page, `[data-group-id="${group}"] [data-tab-id="${c}"]`);
  await waitUntilGroupSettled(group, c);
  await dragTo(c, { after: `[data-group-id="${group}"]` });
  await expectTabs([
    [a, -1],
    [b, group],
    [c, -1],
    [d, -1],
  ]);
});

test('a tab of a group dragged to just below the group leaves the group', async () => {
  const [a, b, c, d] = ids as [number, number, number, number];
  const group = await seedGroup(s, [b, c], 'Pair');
  await waitForElement(page, `[data-group-id="${group}"] [data-tab-id="${c}"]`);
  await waitUntilGroupSettled(group, c);
  await dragTo(b, { after: `[data-group-id="${group}"]` });
  await expectTabs([
    [a, -1],
    [c, group],
    [b, -1],
    [d, -1],
  ]);
});

describe('a drag that TabList did not start', () => {
  /**
   * Presses at `from`, drags to the middle of line `toId` and, with the button still down, reports what the page shows
   * and what Chrome started to drag (the `dragstart` target), so that a test cannot pass because no drag began.
   */
  async function dragAndLook(
    from: { x: number; y: number },
    toId: number,
  ): Promise<{ placeholder: boolean; dragged: string | null }> {
    const target = await (await page.$(rowSelector(toId)))?.boundingBox();
    if (!target) throw new Error('the target line has no box');
    await page.evaluate(() => {
      const w = window as unknown as { __dragged: string | null; __drags: number };
      w.__dragged = null;
      w.__drags = 0;
      document.addEventListener('dragstart', (e) => (w.__dragged = (e.target as Node).nodeName), { once: true });
      for (const type of ['drag', 'dragover', 'dragenter']) document.addEventListener(type, () => w.__drags++);
    });
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(from.x + 5, target.y + target.height / 2, { steps: 15 });
    // The page's drag handlers run on Chrome's `drag` events, which come at their own pace: wait for a few of them.
    await waitUntil(page, () => (window as unknown as { __drags: number }).__drags >= 5);
    const seen = await page.evaluate(() => ({
      placeholder: !!document.querySelector('.drop-placeholder'),
      dragged: (window as unknown as { __dragged: string | null }).__dragged,
    }));
    await page.mouse.up();
    return seen;
  }

  const unchanged = async (): Promise<void> => expectTabs(ids.map((id) => [id, -1] as [number, number]));

  test('dragging the favicon image onto another line logs no error and shows no placeholder', async () => {
    const box = await (await page.$(`${rowSelector(ids[0]!)} .favicon-container-image`))?.boundingBox();
    if (!box) throw new Error('the favicon has no box');
    const seen = await dragAndLook({ x: box.x + box.width / 2, y: box.y + box.height / 2 }, ids[2]!);
    expect(seen).toEqual({ placeholder: false, dragged: 'IMG' });
    await unchanged();
  });
});
