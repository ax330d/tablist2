/**
 * Drags whose source or kind is not the plain "mouse drag of a row that stays" (M4 release review, findings 4 and 6):
 * the dragged row leaves the list (its tab moved to another window, or a render replaced it) while the mouse drag is
 * running, and a drag that this page did not start (selected text, a favicon image) reaches the list. The order of the
 * tabs is read from Chrome. docs/design.md §5.
 */
import type { Page } from 'puppeteer';
import { type Session, startSession } from './helpers/session';
import { seedTabs, seedWindow } from './helpers/seed';
import { driverWindow, rowSelector, tabState, windowTabIds } from './helpers/tabs';
import { waitForElement, waitUntil } from './helpers/wait';

let s: Session;
beforeAll(async () => {
  s = await startSession();
});
afterAll(async () => {
  await s?.close();
});
beforeEach(() => s.reset());

/** Presses on the drag handle of a tab and moves 20 px in 1 px steps inside the row (see dragDrop.test.ts); returns the handle's centre. */
async function startMouseDrag(page: Page, tabId: number): Promise<{ x: number; y: number }> {
  await page.hover(rowSelector(tabId));
  const box = await (await page.$(`${rowSelector(tabId)} .drag-handle`))?.boundingBox();
  if (!box) throw new Error('the drag handle has no box');
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x, y + 20, { steps: 20 });
  await waitForElement(page, `${rowSelector(tabId)}.dragging`);
  return { x, y };
}

/** Text dragged in from outside, as Chrome would deliver it (no `dragstart` on this page). */
async function dropForeignText(page: Page, over: number): Promise<void> {
  const box = await (await page.$(rowSelector(over)))?.boundingBox();
  if (!box) throw new Error('the row has no box');
  const client = await page.createCDPSession();
  for (const type of ['dragEnter', 'dragOver', 'drop'] as const) {
    await client.send('Input.dispatchDragEvent', {
      type,
      x: box.x + 30,
      y: box.y + 8,
      data: { items: [{ mimeType: 'text/plain', data: 'foreign fixture' }], dragOperationsMask: 1 },
    });
  }
}

/** Records every `chrome.tabs.move` call of the page. */
async function recordMoves(page: Page): Promise<() => Promise<unknown[]>> {
  await page.evaluate(() => {
    const w = window as unknown as { moves: unknown[] };
    w.moves = [];
    const real = chrome.tabs.move.bind(chrome.tabs);
    (chrome.tabs as unknown as { move: unknown }).move = (...args: unknown[]) => {
      w.moves.push(args);
      return (real as (...a: unknown[]) => unknown)(...args);
    };
  });
  return () => page.evaluate(() => (window as unknown as { moves: unknown[] }).moves);
}

test('finding 4: a foreign drop after the dragged tab left the window moves nothing', async () => {
  const [a, b] = await seedTabs(s, ['A', 'B', 'C']);
  const other = await seedWindow(s, 'other');
  await seedTabs(s, ['other2', 'other3'], other.windowId);
  const { page } = await s.openPage();
  await startMouseDrag(page, a!);
  await s.run(
    async (id, windowId) => {
      await chrome.tabs.move(id, { windowId, index: -1 });
    },
    a!,
    other.windowId,
  );
  await waitUntil(page, (id) => !document.querySelector(`[data-tab-id="${id}"]`), a);
  await page.keyboard.press('Escape');
  await page.mouse.up();
  const moves = await recordMoves(page);
  await dropForeignText(page, b!);
  expect(await moves()).toEqual([]);
  expect((await tabState(s, a!))?.windowId).toBe(other.windowId);
});

test('finding 4: a render that replaces the dragged row ends the drag; the list and Chrome stay as they are', async () => {
  const [a, b] = await seedTabs(s, ['A', 'B']);
  const { page } = await s.openPage();
  const win = await driverWindow(s);
  const before = await windowTabIds(s, win);
  const { x } = await startMouseDrag(page, a!);
  await s.run(async () => {
    await chrome.storage.sync.set({ title_font_size: 1.75 });
  });
  await waitUntil(
    page,
    () =>
      document.documentElement.style.getPropertyValue('--dynamic-font-size-title') === '1.75rem' &&
      !document.querySelector('.dragging') &&
      !!document.querySelector('.data-container'),
  );
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.mouse.move(x, 5, { steps: 10 });
  const target = await (await page.$(rowSelector(b!)))?.boundingBox();
  if (!target) throw new Error('the row has no box');
  await page.mouse.move(target.x + 30, target.y + 12, { steps: 15 });
  await page.mouse.up();
  await waitUntil(page, () => !document.querySelector('.dragging, .drop-placeholder'));
  expect(await windowTabIds(s, win)).toEqual(before);
  expect(errors).toEqual([]);
});

test('finding 6: a favicon dragged out of the list during a keyboard drag keeps the placeholder; Enter drops', async () => {
  const [target, foreign] = await seedTabs(s, ['target', 'foreign']);
  const { page } = await s.openPage();
  await page.focus(rowSelector(target!));
  await page.keyboard.press('d');
  await waitForElement(page, '.dragging');
  await waitForElement(page, '.drop-placeholder');
  await page.evaluate(() => {
    const w = window as unknown as { dragEvents: string[] };
    w.dragEvents = [];
    for (const type of ['dragstart', 'dragend'])
      document.addEventListener(type, (e) => w.dragEvents.push(`${type} ${(e.target as Element).nodeName}`));
  });
  const box = await (await page.$(`${rowSelector(foreign!)} img`))?.boundingBox();
  if (!box) throw new Error('the favicon has no box');
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 12, y, { steps: 12 });
  await page.mouse.move(x, 5, { steps: 15 });
  await page.mouse.up();
  await waitUntil(page, () => (window as unknown as { dragEvents: string[] }).dragEvents.includes('dragend IMG'));
  expect(await page.$('.drop-placeholder')).not.toBeNull();
  await page.keyboard.press('Enter');
  await waitUntil(page, () => !document.querySelector('.dragging'));
});
