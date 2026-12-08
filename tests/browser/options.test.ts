/**
 * The options page: every control saves only its own key, a value set on another options page is not rolled back,
 * Restore Defaults writes the contract's 21 keys after a confirmation, and the theme reaches the new tab page.
 * docs/design.md §3.
 */
import type { Page } from 'puppeteer';
import { type Session, startSession } from './helpers/session';
import { STORED_DEFAULTS } from './helpers/contract';
import { releaseHold, waitHeld } from './helpers/hold';
import { waitUntil, waitForElement } from './helpers/wait';

let s: Session;
let page: Page;

beforeAll(async () => {
  s = await startSession();
});
afterAll(async () => {
  await s?.close();
});
beforeEach(async () => {
  await s.reset();
  ({ page } = await s.openPage('options.html'));
});

const stored = (): Promise<Record<string, unknown>> => s.run(async () => chrome.storage.sync.get(null));

/** Waits until storage has at least `n` keys: the save is asynchronous. */
const waitForKeys = (n: number): Promise<unknown> =>
  waitUntil(s.driver, async (n: number) => Object.keys(await chrome.storage.sync.get(null)).length >= n, n);

/** Select all text of the focused field and type over it, then leave the field (the `change` event). */
async function retype(selector: string, text: string): Promise<void> {
  await page.click(selector, { count: 3 });
  await page.keyboard.type(text);
  await page.keyboard.press('Tab');
}

/** Picks a theme radio button with the keyboard (the round buttons sit in a corner where the mouse is easily covered). */
async function chooseTheme(id: string): Promise<void> {
  await page.focus(`#${id}`);
  await page.keyboard.press('Space');
}

/** A control, how a person changes it, and the one key and value that must be written. */
const CONTROLS: Array<[string, () => Promise<void>, string, unknown]> = [
  ['show-full-title', () => page.click('label:has(#show-full-title)'), 'show_full_title', true],
  ['show-full-url', () => page.click('label:has(#show-full-url)'), 'show_full_url', true],
  ['hide-tablist', () => page.click('label:has(#hide-tablist)'), 'hide_tablist', true],
  ['keep-one-tablist', () => page.click('label:has(#keep-one-tablist)'), 'keep_one_tablist', true],
  ['sync-group-folding', () => page.click('label:has(#sync-group-folding)'), 'sync_group_folding', true],
  ['title-font-size', () => retype('#title-font-size', '2'), 'title_font_size', 2],
  ['info-font-size', () => retype('#info-font-size', '1.5'), 'info_font_size', 1.5],
  ['round_style', () => page.click('label[for="round_style"]'), 'selected_style', 'round_style'],
  [
    'light-radius',
    async () => {
      await page.focus('#light-radius');
      await page.keyboard.press('ArrowRight');
    },
    'light_radius',
    46,
  ],
  [
    'dark-radius',
    async () => {
      await page.focus('#dark-radius');
      await page.keyboard.press('ArrowRight');
    },
    'dark_radius',
    46,
  ],
  ['light-from-color-hex', () => retype('#light-from-color-hex', '#112233'), 'light_from_color', '#112233'],
  ['light-to-color-hex', () => retype('#light-to-color-hex', '#445566'), 'light_to_color', '#445566'],
  ['dark-from-color-hex', () => retype('#dark-from-color-hex', '#778899'), 'dark_from_color', '#778899'],
  ['dark-to-color-hex', () => retype('#dark-to-color-hex', '#aabbcc'), 'dark_to_color', '#aabbcc'],
  [
    'light-from-color (picker)',
    // The colour picker is the browser's own window and cannot be driven; its `input` and `change` events can.
    () =>
      page.$eval('#light-from-color', (e) => {
        const input = e as HTMLInputElement;
        input.value = '#abcdef';
        input.dispatchEvent(new Event('input', { bubbles: true }));
        input.dispatchEvent(new Event('change', { bubbles: true }));
      }),
    'light_from_color',
    '#abcdef',
  ],
  ['dark_mode', () => chooseTheme('dark_mode'), 'theme_switch', 'dark_mode'],
];

describe('a control saves only its own key', () => {
  test.each(CONTROLS)('%s', async (_name, change, key, value) => {
    expect(await stored()).toEqual({});
    await change();
    await waitForKeys(1);
    // Storage was empty, so any write of the whole form would show up as many keys.
    expect(await stored()).toEqual({ [key]: value });
  });
});

test('a value set on a second options page is not rolled back by a save from the first', async () => {
  const second = (await s.openPage('options.html')).page;
  await waitForElement(second, '#show-full-url');
  await second.click('label:has(#show-full-url)');
  await waitForKeys(1);
  // The first page learns the new value from storage; `waitUntil` asks from the test side, so it does not matter that
  // this page is now in the background.
  await waitUntil(page, () => (document.querySelector('#show-full-url') as HTMLInputElement).checked);
  await page.bringToFront();

  await retype('#title-font-size', '3');
  await waitForKeys(2);
  expect(await stored()).toEqual({ show_full_url: true, title_font_size: 3 });
});

test('before the page has read its settings it is hidden and a click changes nothing; after, the click saves its key', async () => {
  const { page: held } = await s.openPage('options.html', { path: 'storage.sync.get', mode: 'before' });
  await waitHeld(held); // Chrome has not answered: the page cannot have its settings yet.
  expect(await held.evaluate(() => getComputedStyle(document.body).opacity)).toBe('0');

  // A real mouse click on the control's place. The page ignores it (`.preload` sets `pointer-events: none`); a page
  // without `.preload` would toggle the control here with no listener attached to save it.
  const box = await (await held.$('label:has(#show-full-url)'))?.boundingBox();
  if (!box) throw new Error('the show-full-url label has no box');
  await held.mouse.click(box.x + box.width / 2, box.y + box.height / 2);

  expect(await held.$eval('#show-full-url', (e) => (e as HTMLInputElement).checked)).toBe(false);

  await releaseHold(held);
  // `.preload` goes when the settings are read and the controls are wired (`checkUserTheme`).
  await waitUntil(held, () => !document.body.classList.contains('preload'));
  expect(await held.$eval('#show-full-url', (e) => (e as HTMLInputElement).checked)).toBe(false);
  expect(await stored()).toEqual({});

  await held.click('label:has(#show-full-url)');
  await waitForKeys(1);
  expect(await stored()).toEqual({ show_full_url: true });
});

describe('Restore Defaults', () => {
  test('after Cancel nothing is written; after OK the 21 keys of the contract are', async () => {
    await page.click('label:has(#show-full-url)');
    await waitForKeys(1);

    page.once('dialog', (d) => void d.dismiss());
    await page.click('#restore-defaults');
    // Ordered barrier: a later save arrives after a (wrongly) accepted restore would have.
    await retype('#info-font-size', '1.2');
    await waitForKeys(2);
    expect(await stored()).toEqual({ show_full_url: true, info_font_size: 1.2 });

    page.once('dialog', (d) => void d.accept());
    await page.click('#restore-defaults');
    await waitForKeys(21);
    expect(await stored()).toEqual(STORED_DEFAULTS);
    await waitUntil(page, () => !(document.querySelector('#show-full-url') as HTMLInputElement).checked);
  });
});

describe('the theme reaches the new tab page', () => {
  test('a page that is already open follows, and one opened later starts in the theme', async () => {
    // Known bug B1 (see pageOpen.test.ts): `openPage` makes the second page with `browser.newPage()`, a tab that is
    // `about:blank` for a moment, and the page that is already open lists it and logs the error for its favicon.
    s.expectConsoleError(/Invalid URL for favicon: about:blank/);
    const tabs = (await s.openPage()).page;
    expect(await tabs.$eval('html', (e) => e.getAttribute('color-mode'))).toBe('light');

    await chooseTheme('dark_mode');
    await waitUntil(tabs, () => document.documentElement.getAttribute('color-mode') === 'dark');
    expect(await s.run(async () => (await chrome.storage.sync.get('theme_switch'))['theme_switch'])).toBe('dark_mode');

    const later = (await s.openPage()).page;
    expect(await later.$eval('html', (e) => e.getAttribute('color-mode'))).toBe('dark');
    expect(await later.evaluate(() => localStorage.getItem('theme_switch'))).toBe('dark_mode');
  });
});
