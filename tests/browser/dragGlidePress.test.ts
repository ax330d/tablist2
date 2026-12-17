/**
 * A mouse drag that is pressed while rows still glide (M6 Drag review round 4, an open issue to measure, not a fix).
 * On some Chrome versions a native drag ends at once (`dragend` about 1 ms after `dragstart`) when the page ends a running
 * transform animation on the pressed row inside `dragstart`, which `DragMotion.finishAll()` does at the start of every drag.
 * Measured with Chrome for Testing (2 runs each): the bug is present in 132, 133, 146, 153, 154 and 155; absent in 156 and
 * 159; not tested: 134-145, 147-152 and 157-158. Probes behind it: ending one animation on the pressed row, cancel or
 * finish, kills the drag on the affected versions; the same on another row, a style change of any kind on the pressed row,
 * a layout change, and glides left running through `dragstart` do not. minimum_chrome_version is 132, so a user of an
 * affected version who presses a row within 170 to 240 ms of a box move or a drop gets no drag. The glides are stretched
 * to 60 s so that they are running at the press, whatever the speed of the machine. When TABLIST_CHROME_MAJOR names a
 * version of 155 or lower, the three product cases are marked as expected failures: the bug is recorded, not fixed (M6
 * decision 17, Arthur, 2026-12-16); if they pass there one day, Jest reports it and the marks go. Without TABLIST_CHROME_MAJOR (CI, the
 * default 159) they are normal tests. Nothing here changes the product.
 */
import type { Page } from 'puppeteer';
import { CHROME_MAJOR, type Session, startSession } from './helpers/session';
import { seedTabs } from './helpers/seed';
import { rowSelector } from './helpers/tabs';
import { pointAt, startMouseDrag, waitForGlides, waitForTransitions, watchLiveDrag } from './helpers/drag';
import { waitUntil } from './helpers/wait';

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
  ids = await seedTabs(s, ['A', 'B', 'C', 'D', 'E', 'F']);
  ({ page } = await s.openPage());
  await page.setViewport({ width: 1200, height: 1000 });
  await waitUntil(page, (id) => !!document.querySelector(`[data-tab-id="${id}"]`), ids[5]!);
  await watchLiveDrag(page);
  await page.evaluate(() => {
    const w = window as unknown as { __stretch: boolean; __ended: boolean };
    w.__stretch = false;
    w.__ended = false;
    const animate = Element.prototype.animate;
    Element.prototype.animate = function (this: HTMLElement, ...args: Parameters<Element['animate']>) {
      const a = animate.apply(this, args);
      if (a.id === 'glide' && w.__stretch) a.effect!.updateTiming({ duration: 60000 });
      return a;
    };
    window.addEventListener('dragend', () => (w.__ended = true), true);
  });
});

const press = (key: Parameters<Page['keyboard']['press']>[0]): Promise<void> => page.keyboard.press(key);
const stretchGlides = (): Promise<void> =>
  page.evaluate(() => void ((window as unknown as { __stretch: boolean }).__stretch = true));
const glidesRunning = (): Promise<boolean> =>
  page.evaluate(() => document.getAnimations().some((a) => a.id === 'glide' && a.playState === 'running'));
const waitForRunningGlide = (): Promise<void> =>
  waitUntil(page, () => document.getAnimations().some((a) => a.id === 'glide' && a.playState === 'running'));

/** Presses on the handle of row `id` and moves 20 px, with no wait for rows to rest. Whether the drag lives. */
async function pressNow(id: number): Promise<boolean> {
  await page.evaluate(() => void ((window as unknown as { __ended: boolean }).__ended = false)); // an earlier drag's end
  await page.bringToFront();
  await waitForTransitions(page); // the list's own CSS transitions, not the glides
  await page.hover(rowSelector(id));
  const box = (await (await page.$(`${rowSelector(id)} .drag-handle`))!.boundingBox())!;
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  expect(await glidesRunning()).toBe(true); // the point of the test: the press comes while rows glide
  await page.mouse.down();
  await page.mouse.move(x, y + 20, { steps: 20 });
  await waitUntil(
    page,
    () => (window as unknown as { __ended: boolean }).__ended || !!document.querySelector('.drop-placeholder'),
  );
  const ended = await page.evaluate(() => (window as unknown as { __ended: boolean }).__ended);
  await page.mouse.up();
  return !ended;
}

/** The product's three cases: the drag must start (a test on 132 is expected to fail, see the top of the file). */
const knownDragStartBug = CHROME_MAJOR !== undefined && Number(CHROME_MAJOR) <= 155 ? test.failing : test;

describe('a mouse drag pressed while rows glide', () => {
  knownDragStartBug('right after a keyboard drop: its slide runs', async () => {
    await page.focus(rowSelector(ids[0]!));
    await press('d');
    await waitUntil(page, () => !!document.querySelector('.drop-placeholder'));
    await press('ArrowDown');
    await press('ArrowDown');
    await waitForGlides(page);
    await stretchGlides();
    await press('Enter');
    await waitForRunningGlide();
    expect(await pressNow(ids[4]!)).toBe(true);
  });

  knownDragStartBug('right after a mouse drop: its slide runs', async () => {
    const { x } = await startMouseDrag(page, ids[5]!);
    await pointAt(
      page,
      x,
      Math.round((await page.$eval(rowSelector(ids[1]!), (e) => e.getBoundingClientRect().top)) + 8),
    );
    await stretchGlides();
    await page.mouse.up();
    await waitForRunningGlide();
    expect(await pressNow(ids[3]!)).toBe(true);
  });

  knownDragStartBug('a mouse drag that takes over a keyboard drag whose box just moved', async () => {
    await stretchGlides();
    await page.focus(rowSelector(ids[0]!));
    await press('d');
    await waitUntil(page, () => !!document.querySelector('.drop-placeholder'));
    await press('ArrowDown');
    await waitForRunningGlide();
    expect(await pressNow(ids[4]!)).toBe(true);
  });

  // Not a failure on any version: the glides that are ended in `dragstart` are on other rows than the pressed one.
  test('a row that is not itself gliding: the drag starts on every version', async () => {
    await stretchGlides();
    await page.focus(rowSelector(ids[3]!));
    await press('d'); // the box is after D: the rows after it glide, B does not
    await waitForRunningGlide();
    expect(await pressNow(ids[1]!)).toBe(true);
  });
});
