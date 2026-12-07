/**
 * Selection mode (`s`, Shift+click), the action dialog and the dialogs after it, with page text that contains markup
 * (tab titles, group names, window titles are untrusted: AGENTS.md "Text from web pages is untrusted").
 */
import type { Page } from 'puppeteer';
import { type Session, startSession } from './helpers/session';
import { seedGroup, seedTabs, seedWindow } from './helpers/seed';
import { rowSelector, tabState } from './helpers/tabs';

let s: Session;
let page: Page;

beforeAll(async () => {
  s = await startSession();
});
afterAll(async () => {
  await s?.close();
});
beforeEach(() => s.reset());

async function openWith(titles: string[]): Promise<number[]> {
  const ids = await seedTabs(s, titles);
  ({ page } = await s.openPage());
  await page.waitForFunction((id) => !!document.querySelector(`[data-tab-id="${id}"]`), {}, ids[ids.length - 1]);
  return ids;
}

/** Selects the lines with `s` and Enter, then `s` again; the action dialog opens. */
async function selectByKeys(ids: number[]): Promise<void> {
  await page.focus(rowSelector(ids[0]!));
  await page.keyboard.press('s');
  for (const id of ids) {
    await page.focus(rowSelector(id));
    await page.keyboard.press('Enter');
    await page.waitForSelector(`${rowSelector(id)}.selected`);
  }
  await page.keyboard.press('s');
  await page.waitForSelector('#action-dialog[open]');
}

const MARKUP = '<img src=x id=evil-img><b id=evil-b>bold</b>';

describe('selection', () => {
  test('s, Enter on lines, s opens the action dialog with the actions for tabs; Esc leaves everything as it was', async () => {
    const ids = await openWith(['A', 'B', 'C']);
    await selectByKeys([ids[0]!, ids[1]!]);
    const values = await page.$$eval('#action-dialog button', (b) => b.map((x) => (x as HTMLButtonElement).value));
    expect(values).toEqual(['create', 'move', 'window', 'new-window', 'cancel']);
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('#action-dialog'));
    expect(await page.$$eval('.data-container.selected', (e) => e.length)).toBe(0);
    expect(await tabState(s, ids[0]!)).toMatchObject({ groupId: -1 });
  });

  test('Shift+click selects lines and releasing Shift opens the action dialog', async () => {
    const ids = await openWith(['A', 'B', 'C']);
    await page.keyboard.down('Shift');
    await page.click(`${rowSelector(ids[0]!)} .text-container`);
    await page.click(`${rowSelector(ids[1]!)} .text-container`);
    await page.waitForSelector(`${rowSelector(ids[1]!)}.selected`);
    await page.keyboard.up('Shift');
    await page.waitForSelector('#action-dialog[open]');
    await page.keyboard.press('Escape');
  });

  test('Move to new group creates a group named with the typed text, shown as text', async () => {
    const ids = await openWith(['A', 'B', 'C']);
    await selectByKeys([ids[0]!, ids[1]!]);
    await page.click('#action-dialog button[value="create"]');
    await page.waitForSelector('#name-create-dialog[open]');
    await page.type('#name-create-dialog .dialog-name-input', MARKUP);
    await page.click('#name-create-dialog button.confirm');
    await s.driver.waitForFunction(
      async (title: string) => (await chrome.tabGroups.query({ title })).length === 1,
      { polling: 50 },
      MARKUP,
    );
    await page.waitForFunction(
      (text) => [...document.querySelectorAll('.tab-group-header-title')].some((e) => e.textContent === text),
      {},
      MARKUP,
    );
    expect(await page.$$('#evil-img, #evil-b')).toHaveLength(0);
  });
});

describe('page text with markup is shown as text', () => {
  test('a tab title with markup in the list and a group name and window title in the dialogs', async () => {
    const [t, u] = await seedTabs(s, [`Tab ${MARKUP}`, 'Plain']);
    const group = await seedGroup(s, [u!], `Group ${MARKUP}`);
    await seedWindow(s, `Window ${MARKUP}`);
    ({ page } = await s.openPage());
    await page.waitForSelector(`[data-group-id="${group}"] .data-container`);

    // The list.
    expect(await page.$eval(`${rowSelector(t!)} .text-container-title`, (e) => e.textContent)).toBe(`Tab ${MARKUP}`);
    expect(await page.$$('#evil-img, #evil-b')).toHaveLength(0);

    // The group list of "Move to existing group" and the window list of "Move to other window".
    await selectByKeys([t!]);
    await page.click('#action-dialog button[value="move"]');
    await page.waitForSelector('#name-move-dialog[open]');
    expect(await page.$eval('#name-move-dialog .dialog-group-name', (e) => e.textContent)).toBe(`Group ${MARKUP}`);
    expect(await page.$$('#evil-img, #evil-b')).toHaveLength(0);
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('#name-move-dialog'));

    await selectByKeys([t!]);
    await page.click('#action-dialog button[value="window"]');
    await page.waitForSelector('#window-selection-dialog[open]');
    expect(await page.$eval('#window-selection-dialog .dialog-window-title', (e) => e.textContent)).toContain(
      `Window ${MARKUP}`,
    );
    expect(await page.$$('#evil-img, #evil-b')).toHaveLength(0);
    await page.keyboard.press('Escape');
  });
});
