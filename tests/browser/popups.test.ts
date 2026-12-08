/**
 * Help, About and Shortcuts are modal dialogs: the page behind is inert, keys do not reach it, Esc closes them and
 * keeps a running selection. Also a tab switch with Shift held (Ctrl+Shift+Tab) must not leave selection on.
 * docs/design.md §5.
 */
import type { Page } from 'puppeteer';
import { type Session, startSession } from './helpers/session';
import { seedGroup, seedTabs } from './helpers/seed';
import { barrierByClosing, rowSelector, tabState } from './helpers/tabs';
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
  ids = await seedTabs(s, ['A', 'B', 'Canary']);
  ({ page } = await s.openPage());
  await waitUntil(page, (id) => !!document.querySelector(`[data-tab-id="${id}"]`), ids[2]);
});

/**
 * True when focus is inside the dialog, or has left the document for the browser's own controls (then
 * `activeElement` is the body): the only way out of a modal dialog. Never a line or button of the page behind it.
 * https://developer.mozilla.org/en-US/docs/Web/HTML/Element/dialog#usage_notes
 */
const focusStaysOutOfPage = (dialog: string): Promise<boolean> =>
  page.evaluate(
    (d) =>
      document.activeElement === document.body || document.querySelector(d)?.contains(document.activeElement) === true,
    dialog,
  );

const POPUPS = [
  ['#footer-help', '#menu-help'],
  ['#footer-about', '#menu-about'],
  ['#footer-a11y', '#menu-a11y'],
] as const;

describe.each(POPUPS)('%s opens %s', (link, dialog) => {
  test('as a modal dialog; Tab stays inside, x reaches no tab, Esc closes it', async () => {
    await page.focus(rowSelector(ids[0]!));
    await page.click(link);
    await waitForElement(page, `${dialog}.active`);
    expect(await page.$eval(dialog, (d) => d.matches(':modal'))).toBe(true);
    // Marks the dialog when its `close` event has been delivered. Added after the page's own listener (popup.ts
    // `listen`), so when the mark is there, that listener has run too: it gives focus back to the link (`end`).
    await page.$eval(dialog, (d) =>
      d.addEventListener('close', () => d.setAttribute('data-test-closed', ''), { once: true }),
    );
    // The page behind is inert: a line cannot take focus.
    await page.focus(rowSelector(ids[0]!));
    expect(await focusStaysOutOfPage(dialog)).toBe(true);

    for (let i = 0; i < 12; i++) {
      await page.keyboard.press('Tab');
      await page.keyboard.press('x');
      expect(await focusStaysOutOfPage(dialog)).toBe(true);
    }
    await page.keyboard.down('Shift');
    for (let i = 0; i < 12; i++) await page.keyboard.press('Tab');
    await page.keyboard.up('Shift');
    expect(await focusStaysOutOfPage(dialog)).toBe(true);

    await page.keyboard.press('Escape');
    await waitUntil(page, (d) => !document.querySelector(d)?.matches(':modal'), dialog);
    // `close()` ends `:modal` and puts focus back on the link at once, but Chrome delivers the `close` event with the
    // next animation frame, about 10 ms later (observed in Chrome 158; https://developer.mozilla.org/en-US/docs/Web/API/HTMLDialogElement/close_event).
    // The page's listener then focuses the link again. Pressing keys before that can send `x` to the link instead of
    // the canary line (M3b re-check N1). Wait for the event, then check where focus is.
    await waitForElement(page, `${dialog}[data-test-closed]`);
    expect(await page.evaluate((l) => document.activeElement === document.querySelector(l), link)).toBe(true);
    await barrierByClosing(s, page, ids[2]!);
    for (const id of [ids[0]!, ids[1]!]) expect(await tabState(s, id)).not.toBeNull();
  });
});

test('closing Help keeps a running selection', async () => {
  await page.focus(rowSelector(ids[0]!));
  await page.keyboard.press('s');
  await page.keyboard.press('Enter');
  await waitForElement(page, `${rowSelector(ids[0]!)}.selected`);
  await page.click('#footer-help');
  await waitForElement(page, '#menu-help.active');
  await page.keyboard.press('Escape');
  await waitUntil(page, () => !document.querySelector('#menu-help')?.matches(':modal'));
  expect(await page.$$eval('.data-container.selected', (e) => e.length)).toBe(1);
  // The selection is still on: s ends it and offers the action dialog.
  await page.focus(rowSelector(ids[0]!));
  await page.keyboard.press('s');
  await waitForElement(page, '#action-dialog[open]');
});

test('a tab switch with Shift held (Ctrl+Shift+Tab) does not leave selection mode on', async () => {
  const [a, b] = await seedTabs(s, ['G1', 'G2']);
  const group = await seedGroup(s, [a!, b!], 'Grp');
  await waitForElement(page, `[data-group-id="${group}"] .data-container`);

  // Shift goes down on this page; the key-up will go to the page that is shown next, so it is never sent here.
  // Raw CDP, because Puppeteer's keyboard would remember Shift as held for the later click.
  // https://chromedevtools.github.io/devtools-protocol/tot/Input/#method-dispatchKeyEvent
  const cdp = await page.createCDPSession();
  await cdp.send('Input.dispatchKeyEvent', {
    type: 'keyDown',
    key: 'Shift',
    code: 'ShiftLeft',
    windowsVirtualKeyCode: 16,
    modifiers: 8,
  });
  const pageTab = await s.run(async () => (await chrome.tabs.query({ title: 'TabList' }))[0]?.id as number);
  // The real shortcut is a browser one and cannot be sent to the page; the tab is switched through the API instead.
  await s.run(async (id) => {
    await chrome.tabs.update(id, { active: true });
  }, ids[2]!);
  await waitUntil(page, () => document.visibilityState === 'hidden');
  await s.run(async (id) => {
    await chrome.tabs.update(id, { active: true });
  }, pageTab);
  await waitUntil(page, () => document.visibilityState === 'visible');

  await page.click(`[data-group-id="${group}"] .tab-group-header`);
  await waitForElement(page, `[data-group-id="${group}"].collapsed`);
});
