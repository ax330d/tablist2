/**
 * Starting a real mouse drag of a row and the measurements the drag tests share: the box of an element and the wait
 * for a group to reach its final size. Does not decide where a drag ends or what the page shows (see the drag tests).
 */
import type { Page } from 'puppeteer';
import { rowSelector } from './tabs';
import { waitUntil } from './wait';

/**
 * Presses on the drag handle of a tab and starts the drag: moves 1 px at a time, 20 px in all, staying inside the
 * row, then waits until the page marks the row as dragged. Chrome starts a drag only if the move that first passes
 * its drag threshold is still over the dragged row (a first move of 50 px past the row starts none; observed in Chrome
 * for Testing 158 on macOS), and the threshold is larger on Linux than on macOS (observed in the same Chrome version
 * on CI run 48118038544: three 1 px moves started no drag there). No documentation states the threshold; both
 * observations hold for that Chrome version only.
 * @returns The centre of the handle where the button went down.
 */
export async function startMouseDrag(page: Page, tabId: number): Promise<{ x: number; y: number }> {
  await page.hover(rowSelector(tabId));
  const box = await (await page.$(`${rowSelector(tabId)} .drag-handle`))?.boundingBox();
  if (!box) throw new Error('the drag handle has no box');
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x, y + 20, { steps: 20 });
  await waitUntil(page, (selector) => !!document.querySelector(selector), `${rowSelector(tabId)}.dragging`);
  return { x, y };
}

/** The top and bottom edge of an element, in viewport coordinates. */
export const edge = (page: Page, selector: string): Promise<{ top: number; bottom: number; height: number }> =>
  page.$eval(selector, (e) => {
    const { top, bottom, height } = e.getBoundingClientRect();
    return { top, bottom, height };
  });

/**
 * Waits until the group's box reaches below its last tab: right after it is drawn, the group is as tall as its tabs
 * and grows by its padding a moment later, and the drop positions of a drag are measured when the drag starts.
 */
export async function waitUntilGroupSettled(page: Page, group: number, lastTab: number): Promise<void> {
  await waitUntil(
    page,
    (group, lastTab) =>
      document.querySelector(`[data-group-id="${group}"]`)!.getBoundingClientRect().bottom >
      document.querySelector(`[data-tab-id="${lastTab}"]`)!.getBoundingClientRect().bottom + 4,
    group,
    lastTab,
  );
}
