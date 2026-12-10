/**
 * The wrong-tab cases of M3: an action must never reach a tab the user cannot see on this page. A tab moved into a
 * folded group cannot be focused, reached by Tab or Shift+arrows, or closed with `x`; a tab that moved to another
 * window while the page was acting (`x` waiting for Chrome) is not closed, and one that moved while the page rendered
 * from an older answer is no longer shown and stays open. docs/design.md §5.
 */
import type { Page } from 'puppeteer';
import { type Session, startSession } from './helpers/session';
import { seedGroup, seedTabs, seedWindow } from './helpers/seed';
import { holdNextCall, releaseHold, waitHeld } from './helpers/hold';
import { barrierByClosing, driverWindow, recordCalls, rowIds, rowSelector, tabState } from './helpers/tabs';
import { waitUntil, waitForElement } from './helpers/wait';

let s: Session;
beforeAll(async () => {
  s = await startSession();
});
afterAll(async () => {
  await s?.close();
});
beforeEach(() => s.reset());

/** The tab id of the focused line, or 0. */
const focusedTab = (page: Page): Promise<number> =>
  page.evaluate(() => Number(document.activeElement?.closest<HTMLElement>('[data-tab-id]')?.dataset['tabId'] ?? 0));

test('a tab moved into a folded group is out of reach of Tab, Shift+arrows, focus and x', async () => {
  const [x1, x2, y, t, canary] = await seedTabs(s, ['X1', 'X2', 'Y', 'T', 'Canary']);
  const group = await seedGroup(s, [x1!, x2!], 'Folded');
  const { page } = await s.openPage();
  await waitUntil(page, (n) => document.querySelectorAll('.data-container').length >= n, 7);

  await page.click(`[data-group-id="${group}"] .tab-group-header`);
  await waitForElement(page, `[data-group-id="${group}"].collapsed .tab-group-content[inert]`);

  // Chrome moves T into the group (a drag in the browser's tab strip, another extension).
  await s.run(
    async (tabIds, groupId) => {
      await chrome.tabs.group({ tabIds: tabIds as [number, ...number[]], groupId });
    },
    [t!],
    group,
  );
  await waitForElement(page, `[data-group-id="${group}"] [data-tab-id="${t}"]`);
  expect(await page.$eval(rowSelector(t!), (e) => e.closest('[inert]') !== null)).toBe(true);

  const reachable: number[] = [];
  const note = async () => reachable.push(await focusedTab(page));

  // Focus cannot be put on it, and x with nothing focused acts on nothing.
  await page.focus(rowSelector(t!));
  expect(await focusedTab(page)).not.toBe(t);
  await page.keyboard.press('x');

  // Walk the whole list both ways with Shift+arrows, and with Tab.
  await page.focus(rowSelector(y!));
  for (let i = 0; i < 12; i++) {
    await page.keyboard.down('Shift');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.up('Shift');
    await note();
  }
  await page.focus(rowSelector(y!));
  for (let i = 0; i < 12; i++) {
    await page.keyboard.down('Shift');
    await page.keyboard.press('ArrowUp');
    await page.keyboard.up('Shift');
    await note();
  }
  await page.focus(rowSelector(y!));
  for (let i = 0; i < 30; i++) {
    await page.keyboard.press('Tab');
    await note();
  }
  expect(reachable).not.toContain(t);
  expect(reachable).not.toContain(x1);
  expect(reachable).not.toContain(x2);
  expect(reachable).toContain(y); // the walk did move through the visible lines

  await barrierByClosing(s, page, canary!);
  for (const id of [x1!, x2!, y!, t!]) expect(await tabState(s, id)).not.toBeNull();
});

describe('a tab that moves to another window', () => {
  test('while x is waiting for Chrome is not closed', async () => {
    const [t, canary] = await seedTabs(s, ['T', 'Canary']);
    const other = await seedWindow(s, 'Other');
    const { page } = await s.openPage();
    await waitForElement(page, rowSelector(canary!));
    const removeCalls = await recordCalls(page, ['tabs.remove']);

    // x -> the page asks Chrome for the tab; the page is held right before that call.
    await holdNextCall(page, 'tabs.get', 'before');
    await page.focus(rowSelector(t!));
    await page.keyboard.press('x');
    await waitHeld(page);
    await s.run(
      async (id, windowId) => {
        await chrome.tabs.move(id, { windowId, index: -1 });
      },
      t!,
      other.windowId,
    );
    await releaseHold(page);

    await barrierByClosing(s, page, canary!);
    expect(await tabState(s, t!)).toMatchObject({ windowId: other.windowId });
    expect(await rowIds(page)).not.toContain(t);
    // Never dispatched at all (a held-up call could still land after the canary, which "still open" cannot show).
    expect((await removeCalls()).filter((c) => c.firstArg !== canary)).toEqual([]);
  });

  test('while the list renders from an older answer is not shown any more and stays open', async () => {
    const [t, canary] = await seedTabs(s, ['T', 'Canary']);
    const other = await seedWindow(s, 'Other');
    const { page } = await s.openPage();
    await waitForElement(page, rowSelector(t!));
    const removeCalls = await recordCalls(page, ['tabs.remove']);

    // A render asks for the tabs; Chrome answers (T is in this window); the answer is held back.
    await holdNextCall(page, 'tabs.query', 'after');
    await s.run(async () => {
      await chrome.storage.sync.set({ title_font_size: 1.5 }); // a settings change makes the page render the whole list
    });
    await waitHeld(page);
    await s.run(
      async (id, windowId) => {
        await chrome.tabs.move(id, { windowId, index: -1 });
      },
      t!,
      other.windowId,
    );
    await releaseHold(page);

    // The page rendered T from the older answer; it must take T's line away again, and T stays in the other window.
    await waitUntil(page, (id) => !document.querySelector(`[data-tab-id="${id}"]`), t);
    await barrierByClosing(s, page, canary!);
    expect(await tabState(s, t!)).toMatchObject({ windowId: other.windowId });
    expect(await driverWindow(s)).not.toBe(other.windowId);
    expect((await removeCalls()).filter((c) => c.firstArg !== canary)).toEqual([]);
  });
});
