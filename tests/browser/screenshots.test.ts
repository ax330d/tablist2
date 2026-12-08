/**
 * Screenshots of the main views, compared with the approved reference images (CI only, see helpers/screenshots.ts):
 * the new tab page in the light and dark theme, round and square style, with a folded and an open group; Help,
 * About, Shortcuts; an action dialog; the options page.
 */
import type { Page } from 'puppeteer';
import { type Session, startSession } from './helpers/session';
import { seedGroup, seedTabs } from './helpers/seed';
import { checkScreenshot, type Comparison } from './helpers/screenshots';
import { rowSelector } from './helpers/tabs';
import { waitUntil, waitForElement } from './helpers/wait';

let s: Session;
beforeAll(async () => {
  s = await startSession();
});
afterAll(async () => {
  await s?.close();
});
beforeEach(() => s.reset());

/** A sentence per screenshot for the test log: what was compared, so "no reference" is visible and not silent. */
const results: string[] = [];
async function shot(page: Page, name: string): Promise<void> {
  const c: Comparison = await checkScreenshot(s, page, name);
  results.push(`${name}: ${c.kind}${'pixels' in c ? ` (${c.pixels} pixels differ)` : ''}`);
  if (c.kind === 'different') {
    throw new Error(`${name} differs from its reference; see tests/browser/__output__/diff/${name}.png`);
  }
}
afterAll(() => {
  // The one report of what each screenshot was compared with and how many pixels differed (0 on a clean run).
  console.log(results.join('\n'));
});

/** Seeds a fixed set of tabs and groups, stores the look, and opens the new tab page. */
async function openStyled(theme: 'light_mode' | 'dark_mode', style: 'square_style' | 'round_style'): Promise<Page> {
  const ids = await seedTabs(s, ['Alpha tab', 'Beta tab', 'Gamma tab', 'Delta tab', 'Epsilon tab']);
  const open = await seedGroup(s, [ids[1]!, ids[2]!], 'Open group', 'green');
  const folded = await seedGroup(s, [ids[3]!, ids[4]!], 'Folded group', 'red');
  await s.run(
    async (theme, style) => {
      await chrome.storage.sync.set({ theme_switch: theme, selected_style: style });
    },
    theme,
    style,
  );
  const { page } = await s.openPage();
  await waitForElement(page, `[data-group-id="${open}"] .data-container`);
  await waitUntil(
    page,
    (theme, ui) => {
      const root = document.documentElement;
      return (
        !document.body.classList.contains('preload') &&
        root.getAttribute('color-mode') === (theme === 'dark_mode' ? 'dark' : 'light') &&
        root.getAttribute('ui-style') === ui
      );
    },
    theme,
    style,
  );
  await page.click(`[data-group-id="${folded}"] .tab-group-header`);
  await waitForElement(page, `[data-group-id="${folded}"].collapsed`);
  return page;
}

test.each([
  ['light_mode', 'square_style'],
  ['light_mode', 'round_style'],
  ['dark_mode', 'square_style'],
  ['dark_mode', 'round_style'],
] as const)('new tab page, %s, %s', async (theme, style) => {
  const page = await openStyled(theme, style);
  await shot(page, `newtab-${theme.replace('_mode', '')}-${style.replace('_style', '')}`);
});

test.each([
  ['help', '#footer-help', '#menu-help'],
  ['about', '#footer-about', '#menu-about'],
  ['shortcuts', '#footer-a11y', '#menu-a11y'],
] as const)('%s dialog', async (name, link, dialog) => {
  const page = await openStyled('light_mode', 'square_style');
  await page.click(link);
  await waitForElement(page, `${dialog}.active`);
  await shot(page, `dialog-${name}`);
});

test('the action dialog', async () => {
  const page = await openStyled('light_mode', 'square_style');
  const id = await page.$eval('.data-container[data-tab-id]:not(.tab-group-content *)', (e) =>
    Number((e as HTMLElement).dataset['tabId']),
  );
  await page.focus(rowSelector(id));
  await page.keyboard.press('s');
  await page.keyboard.press('Enter');
  await page.keyboard.press('s');
  await waitForElement(page, '#action-dialog[open]');
  await shot(page, 'dialog-action');
});

test('the options page', async () => {
  const { page } = await s.openPage('options.html');
  await waitUntil(page, () => !document.body.classList.contains('preload'));
  await shot(page, 'options');
});
