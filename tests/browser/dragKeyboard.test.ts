/**
 * The keyboard drag steps through the places of the page as it is at each key press (M6 step 4): between two presses a tab
 * closes, a group folds, a tab is pinned or a row is hidden, and the next press goes on from where the placeholder is
 * without an error. Real Chrome and real keys; the unit tests (tests/unit/lib/keyboardDrag.test.ts) cover the order of the
 * places. Each test reads the placeholder's place from the page and, where it matters, the order Chrome has after the drop.
 */
import type { KeyInput, Page } from 'puppeteer';
import { type Session, startSession } from './helpers/session';
import { seedGroup, seedTabs } from './helpers/seed';
import { rowIds, rowSelector } from './helpers/tabs';
import { waitForGlides } from './helpers/drag';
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
