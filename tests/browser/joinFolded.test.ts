/**
 * M6 Drag round 10 (Astra's round 9 check, finding 9): a focused line that joins a folded group. The group's content is
 * `inert`, so the line cannot keep the focus; without a rule the focus fell to the page body and `d` did nothing. The
 * group's header takes the focus then, and the line keeps it when the group is open.
 * https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Global_attributes/inert
 */
import type { Page } from 'puppeteer';
import { type Session, startSession } from './helpers/session';
import { seedGroup, seedTabs } from './helpers/seed';
import { rowSelector } from './helpers/tabs';
import { waitForTransitions } from './helpers/drag';
import { waitForElement, waitUntil } from './helpers/wait';

let s: Session;
let page: Page;

beforeAll(async () => {
  s = await startSession();
});
afterAll(async () => {
  await s?.close();
});
beforeEach(() => s.reset());

/** A [B C] D E, the group folded or open, the page open on it. */
async function open(collapsed: boolean): Promise<{ d: number; e: number; group: number }> {
  const [, b, c, d, e] = await seedTabs(s, ['A', 'B', 'C', 'D', 'E']);
  const group = await seedGroup(s, [b!, c!], 'G', 'blue', collapsed);
  ({ page } = await s.openPage());
  await waitUntil(page, (id) => !!document.querySelector(`[data-tab-id="${id}"]`), d);
  await waitUntil(page, (g) => !!document.querySelector(`[data-group-id="${g}"] .tab-group-header`), group);
  if (collapsed) {
    await waitUntil(
      page,
      (g) => !!document.querySelector(`[data-group-id="${g}"].collapsed .tab-group-content[inert]`),
      group,
    );
  }
  await waitForTransitions(page);
  return { d: d!, e: e!, group };
}

/** Waits until D's line is inside the group. */
const waitForJoin = (d: number, group: number): Promise<void> =>
  waitUntil(
    page,
    (id, g) => !!document.querySelector(`[data-group-id="${g}"] .data-container[data-tab-id="${id}"]`),
    d,
    group,
  );

/** The group id whose header holds the focus, `null` when the focus is elsewhere (the body included). */
const headerFocused = (): Promise<string | null> =>
  page.evaluate(() => {
    const active = document.activeElement;
    return active?.classList.contains('tab-group-header')
      ? (active.closest<HTMLElement>('.tab-group-container')?.dataset['groupId'] ?? null)
      : null;
  });

const joinInChrome = (d: number, group: number): Promise<void> =>
  s.run(async (id, g) => void (await chrome.tabs.group({ tabIds: [id], groupId: g })), d, group);

test('the selection dialog moves the focused line into a folded group: the header has the focus and `d` drags the group', async () => {
  const { d, group } = await open(true);
  await page.focus(rowSelector(d));
  await page.keyboard.press('s');
  await page.keyboard.press('Enter');
  await waitForElement(page, `${rowSelector(d)}.selected`);
  await page.keyboard.press('s');
  await waitForElement(page, '#action-dialog[open]');
  await page.click('#action-dialog button[value="move"]');
  await waitForElement(page, '#name-move-dialog[open]');
  await page.click(`#name-move-dialog label[for="group-${group}"]`);
  await page.click('#name-move-dialog button.confirm');
  await waitUntil(page, () => !document.querySelector('#name-move-dialog'));
  await waitForJoin(d, group);
  await waitForTransitions(page);
  expect(await headerFocused()).toBe(String(group));
  await page.keyboard.press('d');
  await waitUntil(page, () => !!document.querySelector('.dragging-group'));
  expect(await page.evaluate(() => !!document.querySelector('.drop-placeholder'))).toBe(true);
  await page.keyboard.press('Escape');
});

test('a join made in Chrome into a folded group while the line has the focus: the header has the focus', async () => {
  const { d, group } = await open(true);
  await page.focus(rowSelector(d));
  await joinInChrome(d, group);
  await waitForJoin(d, group);
  await waitForTransitions(page);
  expect(await headerFocused()).toBe(String(group));
});

test('guard: the same join into an open group keeps the focus on the line', async () => {
  const { d, group } = await open(false);
  await page.focus(rowSelector(d));
  await joinInChrome(d, group);
  await waitForJoin(d, group);
  await waitForTransitions(page);
  expect(await page.evaluate(() => (document.activeElement as HTMLElement | null)?.dataset['tabId'])).toBe(String(d));
});

test('a control inside the line has the focus when the line joins a folded group: the header has the focus', async () => {
  const { d, group } = await open(true);
  await page.focus(rowSelector(d));
  await page.keyboard.press('ArrowRight'); // opens the line's options and focuses the first button (design §5)
  await waitUntil(page, () => !!document.activeElement?.closest('.options-container.options-open'));
  await joinInChrome(d, group);
  await waitForJoin(d, group);
  await waitForTransitions(page);
  expect(await headerFocused()).toBe(String(group));
});

// Finding 17 (Astra, round 10 check): a line that joins a folded group takes the focus only when the focus was in that line.
// With the focus on another row, that row keeps it, and its shortcuts still work.
/** Marks the node that has the focus, so the test can tell the same node from another one. */
const markFocused = (): Promise<void> =>
  page.evaluate(() => void ((document.activeElement as HTMLElement).dataset['kept'] = 'yes'));

/** Waits for the move, then asserts the focus is still on the row marked by `markFocused`, and that `d` drags that row. */
async function expectFocusKept(d: number, e: number, group: number): Promise<void> {
  await waitForJoin(d, group);
  await waitForTransitions(page);
  expect(await page.evaluate(() => (document.activeElement as HTMLElement | null)?.dataset['kept'])).toBe('yes');
  expect(await page.evaluate(() => (document.activeElement as HTMLElement | null)?.dataset['tabId'])).toBe(String(e));
  await page.keyboard.press('d');
  await waitUntil(page, (id) => document.querySelector('.dragging')?.getAttribute('data-tab-id') === String(id), e);
  await page.keyboard.press('Escape');
}

test('the selection dialog moves D into a folded group while E has the focus: E keeps it and `d` drags E', async () => {
  const { d, e, group } = await open(true);
  await page.focus(rowSelector(d));
  await page.keyboard.press('s');
  await page.keyboard.press('Enter');
  await waitForElement(page, `${rowSelector(d)}.selected`);
  await page.focus(rowSelector(e));
  await markFocused();
  await page.keyboard.press('s');
  await waitForElement(page, '#action-dialog[open]');
  await page.click('#action-dialog button[value="move"]');
  await waitForElement(page, '#name-move-dialog[open]');
  await page.click(`#name-move-dialog label[for="group-${group}"]`);
  await page.click('#name-move-dialog button.confirm');
  await waitUntil(page, () => !document.querySelector('#name-move-dialog'));
  await expectFocusKept(d, e, group);
});

test('a join of D made in Chrome into a folded group while E has the focus: E keeps it', async () => {
  const { d, e, group } = await open(true);
  await page.focus(rowSelector(e));
  await markFocused();
  await joinInChrome(d, group);
  await expectFocusKept(d, e, group);
});
