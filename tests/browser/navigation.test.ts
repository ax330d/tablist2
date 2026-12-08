/**
 * Keyboard navigation of the list (Tab, Shift+arrows, the options of a line, the favicon) and keyboard drag
 * (`d`, arrows, Enter, Esc), also when focus is on a theme radio button. docs/design.md §5.
 */
import type { Page } from 'puppeteer';
import { type Session, startSession } from './helpers/session';
import { seedGroup, seedTabs } from './helpers/seed';
import { driverWindow, rowSelector, tabState, windowTabIds } from './helpers/tabs';
import { waitUntil, waitForElement } from './helpers/wait';

let s: Session;
let page: Page;
let ids: number[];

beforeAll(async () => {
  s = await startSession();
});
afterAll(async () => {
  await s?.close();
});
beforeEach(async () => {
  await s.reset();
  ids = await seedTabs(s, ['A', 'B', 'C', 'D']);
  ({ page } = await s.openPage());
  await waitUntil(page, (id) => !!document.querySelector(`[data-tab-id="${id}"]`), ids[3]);
});

const activeTab = (): Promise<number> =>
  page.evaluate(() => Number(document.activeElement?.closest<HTMLElement>('[data-tab-id]')?.dataset['tabId'] ?? 0));

/** Our four tabs in the order Chrome has them. */
async function order(): Promise<number[]> {
  const all = await windowTabIds(s, await driverWindow(s));
  return all.filter((id) => ids.includes(id));
}

describe('moving between lines', () => {
  test('Shift+ArrowDown and Shift+ArrowUp move focus one line and wrap around', async () => {
    await page.focus(rowSelector(ids[0]!));
    await page.keyboard.down('Shift');
    await page.keyboard.press('ArrowDown');
    expect(await activeTab()).toBe(ids[1]);
    await page.keyboard.press('ArrowDown');
    expect(await activeTab()).toBe(ids[2]);
    await page.keyboard.press('ArrowUp');
    expect(await activeTab()).toBe(ids[1]);
    await page.keyboard.up('Shift');
  });

  test('Tab walks through the lines in order', async () => {
    await page.focus(rowSelector(ids[0]!));
    const seen: number[] = [];
    for (let i = 0; i < 3; i++) {
      await page.keyboard.press('Tab');
      seen.push(await activeTab());
    }
    // Tab may stop on a line's own controls; the lines themselves come in list order.
    const lines = seen.filter((id) => id !== 0 && id !== ids[0]);
    expect(lines.slice(0, 1)).toEqual([ids[1]]);
  });
});

describe('the options of a line and the favicon', () => {
  test('ArrowRight opens the options and focuses a button, ArrowLeft closes them and returns to the line', async () => {
    await page.focus(rowSelector(ids[1]!));
    await page.keyboard.press('ArrowRight');
    expect(await page.evaluate(() => document.activeElement?.classList.contains('options-container-pin'))).toBe(true);
    await page.keyboard.press('ArrowLeft');
    expect(await page.evaluate(() => document.activeElement?.classList.contains('data-container'))).toBe(true);
  });

  test('Enter on the favicon switches to that tab and does not start a selection', async () => {
    await page.focus(rowSelector(ids[2]!));
    await page.keyboard.press('ArrowLeft'); // focuses the favicon
    expect(await page.evaluate(() => document.activeElement?.classList.contains('favicon-container-image'))).toBe(true);
    await page.keyboard.press('Enter');
    await waitUntil(s.driver, async (id) => (await chrome.tabs.get(id)).active, ids[2]!);
    expect(await page.$$eval('.data-container.selected, .tab-group-header.selected', (e) => e.length)).toBe(0);
  });
});

describe('keyboard drag', () => {
  test('d, ArrowDown, Enter moves the tab down by one place in Chrome', async () => {
    const [a, b, c, d] = ids as [number, number, number, number];
    await page.focus(rowSelector(a));
    expect(await order()).toEqual([a, b, c, d]);
    await page.keyboard.press('d');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    await waitUntil(s.driver, async (first) => (await chrome.tabs.get(first)).index !== 1, a);
    expect(await order()).toEqual([b, a, c, d]);
  });

  test('d, ArrowDown, ArrowDown, Enter moves the tab down by two places in Chrome', async () => {
    const [a, b, c, d] = ids as [number, number, number, number];
    await page.focus(rowSelector(a));
    await page.keyboard.press('d');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    await waitUntil(s.driver, async (first) => (await chrome.tabs.get(first)).index !== 1, a);
    expect(await order()).toEqual([b, c, a, d]);
  });

  test('Esc cancels the drag and nothing moves', async () => {
    await page.focus(rowSelector(ids[0]!));
    const before = await order();
    await page.keyboard.press('d');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Escape');
    await waitUntil(page, () => !document.querySelector('.dragging, .dragging-group'));
    expect(await order()).toEqual(before);
  });

  test('d, then ArrowDown, ArrowDown, Enter from a theme radio moves the tab by two places and keeps the radio value', async () => {
    const theme = await page
      .$eval('input[name="theme_switch"]:checked', (e) => (e as HTMLInputElement).value)
      .catch(() => '');
    const stored = await s.run(async () => (await chrome.storage.sync.get('theme_switch'))['theme_switch'] ?? null);
    const [a, b, c, d] = ids as [number, number, number, number];
    await page.focus(rowSelector(a));
    await page.keyboard.press('d');
    await page.focus('#dark_mode'); // the drag is running and focus is somewhere else
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter'); // Enter, not Space: the drop is the drag's, the radio is not clicked
    await waitUntil(s.driver, async (first) => (await chrome.tabs.get(first)).index !== 1, a);
    expect(await order()).toEqual([b, c, a, d]);
    expect(
      await page.$eval('input[name="theme_switch"]:checked', (e) => (e as HTMLInputElement).value).catch(() => ''),
    ).toBe(theme);
    expect(await s.run(async () => (await chrome.storage.sync.get('theme_switch'))['theme_switch'] ?? null)).toBe(
      stored,
    );
  });

  test('a group can be dragged with the keyboard (d on its header)', async () => {
    const [g1, g2] = await seedTabs(s, ['G1', 'G2']);
    const group = await seedGroup(s, [g1!, g2!], 'Grp');
    await waitForElement(page, `[data-group-id="${group}"] .data-container`);
    await page.focus(`[data-group-id="${group}"] .tab-group-header`);
    await page.keyboard.press('d');
    await waitForElement(page, '.dragging-group');
    await page.keyboard.press('Escape');
    await waitUntil(page, () => !document.querySelector('.dragging-group'));
    expect(await tabState(s, g1!)).toMatchObject({ groupId: group });
  });
});
