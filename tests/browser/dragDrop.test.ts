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
 * Drags the line of `tabId` by its handle with the real mouse to `at` and drops it there, once the page shows its drop
 * placeholder there. The page moves the placeholder on the `drag` events Chrome sends while the button is down, which
 * come at their own pace, so the button is released only when the placeholder is where a person would see it.
 * Puppeteer's `mouse` sends real input events, and Chrome starts and ends a real drag. https://pptr.dev/api/puppeteer.mouse
 */
async function dragTo(tabId: number, at: DropAt): Promise<void> {
  await page.hover(rowSelector(tabId));
  const box = await (await page.$(`${rowSelector(tabId)} .drag-handle`))?.boundingBox();
  if (!box) throw new Error('the drag handle has no box');
  const [selector, side, y] =
    'after' in at
      ? ([at.after, 'previousElementSibling', (await edge(at.after)).bottom] as const)
      : ([at.before, 'nextElementSibling', (await edge(at.before)).top + 2] as const);
  const x = box.x + box.width / 2;
  await page.mouse.move(x, box.y + box.height / 2);
  await page.mouse.down();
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
