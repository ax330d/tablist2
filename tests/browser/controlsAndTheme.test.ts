/**
 * What a person sees and presses on a line and in the theme controls (M4 release review, findings 9, 14 and 15):
 * Shift+arrow over a hidden TabList row, the pin and mute buttons' names, the theme radio and "Follow OS" when the
 * system colour scheme changes on an open page. docs/design.md §3.1 and §5.
 */
import { type Session, startSession } from './helpers/session';
import { seedTabs } from './helpers/seed';
import { rowSelector } from './helpers/tabs';
import { waitForElement, waitUntil } from './helpers/wait';

let s: Session;
beforeAll(async () => {
  s = await startSession();
});
afterAll(async () => {
  await s?.close();
});
beforeEach(() => s.reset());

test('finding 9: Shift+ArrowDown goes past a hidden TabList row to the next visible one', async () => {
  const [a] = await seedTabs(s, ['Visible A']);
  const hidden = await s.run(
    async (url) => (await chrome.tabs.create({ url, active: false })).id!,
    s.extensionUrl('newtab.html'),
  );
  const [b] = await seedTabs(s, ['Visible B']);
  await s.run(async () => {
    await chrome.storage.sync.set({ hide_tablist: true });
  });
  const { page } = await s.openPage();
  await waitForElement(page, `${rowSelector(hidden)}.hidden`);
  await page.focus(rowSelector(a!));
  await page.keyboard.down('Shift');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.up('Shift');
  expect(await page.evaluate(() => Number((document.activeElement as HTMLElement)?.dataset['tabId']))).toBe(b);
});

test('finding 14: a pinned, muted tab has buttons that say Unpin tab and Unmute tab', async () => {
  const [id] = await seedTabs(s, ['controls']);
  await s.run(async (id) => {
    await chrome.tabs.update(id, { pinned: true, muted: true });
  }, id!);
  const { page } = await s.openPage();
  const read = (name: string) =>
    page.$eval(`${rowSelector(id!)} .options-container-${name}`, (e) => [
      e.getAttribute('aria-label'),
      (e as HTMLElement).title,
    ]);
  expect(await read('pin')).toEqual(['Unpin tab', 'Unpin tab']);
  expect(await read('mute')).toEqual(['Unmute tab', 'Unmute tab']);
});

test('finding 15: the saved dark theme is the checked radio', async () => {
  await s.run(async () => {
    await chrome.storage.sync.set({ theme_switch: 'dark_mode' });
  });
  const { page } = await s.openPage();
  expect(await page.evaluate(() => document.documentElement.getAttribute('color-mode'))).toBe('dark');
  expect(await page.evaluate(() => document.querySelector<HTMLInputElement>('#dark_mode')?.checked)).toBe(true);
});

test.each(['newtab.html', 'options.html'])(
  'finding 15: under Follow OS an open %s follows a change of the system colour scheme',
  async (file) => {
    await s.run(async () => {
      await chrome.storage.sync.set({ theme_switch: 'follow_os' });
    });
    const { page } = await s.openPage(file);
    const current = () => page.evaluate(() => document.documentElement.getAttribute('color-mode'));
    for (const value of ['dark', 'light', 'dark'] as const) {
      await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value }]);
      await waitUntil(page, (v) => document.documentElement.getAttribute('color-mode') === v, value);
      expect(await current()).toBe(value);
    }
  },
);
