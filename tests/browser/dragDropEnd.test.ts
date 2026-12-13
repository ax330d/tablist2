/**
 * M6 step 1: the end of a mouse drag. Between `drop` and `dragend` nothing puts the placeholder back; the dropped tab or
 * group starts its slide where the browser drew the drag image; nothing re-renders the dropped row or its neighbours
 * after the drop. Each test has a barrier that shows the thing it says did not happen had its chance (see the comments).
 */
import type { Page } from 'puppeteer';
import { type Session, startSession } from './helpers/session';
import { seedGroup, seedTabs } from './helpers/seed';
import { rowSelector } from './helpers/tabs';
import { barrierByClosing } from './helpers/tabs';
import { edge, pointAt, startMouseDrag, waitUntilGroupSettled, watchLiveDrag } from './helpers/drag';
import { waitForValue, waitUntil } from './helpers/wait';

let s: Session;
let page: Page;
beforeAll(async () => {
  s = await startSession();
});
beforeEach(() => s.reset());
afterAll(async () => {
  await s?.close();
});
const chromeOrder = (): Promise<number[]> =>
  s.run(async () => (await chrome.tabs.query({ currentWindow: true })).map((t) => t.id as number));
const ready = async (last: number): Promise<void> => {
  ({ page } = await s.openPage());
  await page.setViewport({ width: 1200, height: 1000 });
  await waitUntil(page, (id) => !!document.querySelector(`[data-tab-id="${id}"]`), last);
  await watchLiveDrag(page);
};

test('no placeholder comes back between drop and dragend, with frames forced into that window', async () => {
  const ids = await seedTabs(s, ['A', 'B', 'C', 'D', 'E', 'F', 'G']);
  await ready(ids[6]!);
  const [, b, , , , f] = ids as [number, number, number, number, number, number, number];
  const { x } = await startMouseDrag(page, f);
  await pointAt(page, x, Math.round((await edge(page, rowSelector(b))).top + 8));
  // The log: the placeholder at `drop` (after the page's handler), at every frame after it, and at `dragend`. The browser's
  // own `dragend` is held back (like `hold.ts` holds a call) and sent again after two frames, so frames fall between
  // `drop` and `dragend` whatever the speed of the machine. The page's `dragend` handler reads no event data.
  await page.evaluate(() => {
    const w = window as unknown as { __log: string[]; __end: boolean };
    w.__log = [];
    w.__end = false;
    let dropped = false;
    let t0 = 0;
    const log = (what: string): void => void w.__log.push(`${what}:${!!document.querySelector('.drop-placeholder')}`);
    window.addEventListener('drop', () => {
      dropped = true;
      t0 = performance.now();
      log('drop');
    });
    let replayed = false;
    window.addEventListener(
      'dragend',
      (e) => {
        if (replayed) return;
        replayed = true;
        e.stopImmediatePropagation();
        const source = e.target as Element;
        requestAnimationFrame(() =>
          requestAnimationFrame(() =>
            source.dispatchEvent(new DragEvent('dragend', { bubbles: true, cancelable: true })),
          ),
        );
      },
      true,
    );
    window.addEventListener('dragend', () => log('dragend'));
    const frame = (): void => {
      if (dropped) log('frame');
      if (!dropped || performance.now() - t0 < 300) requestAnimationFrame(frame);
      else w.__end = true;
    };
    requestAnimationFrame(frame);
  });
  await page.mouse.up();
  await waitUntil(page, () => (window as unknown as { __end: boolean }).__end);
  const log = await page.evaluate(() => (window as unknown as { __log: string[] }).__log);
  const i = log.indexOf('drop:false');
  const j = log.indexOf('dragend:false');
  expect(i).toBeGreaterThanOrEqual(0); // the placeholder was already out of the list when `drop` finished
  expect(j).toBeGreaterThan(i);
  // the barrier: at least one frame fell between `drop` and `dragend`, so a placeholder put back there would be seen
  expect(log.slice(i + 1, j).filter((l) => l.startsWith('frame')).length).toBeGreaterThanOrEqual(1);
  expect(log.filter((l) => l.endsWith(':true'))).toEqual([]);
});

/** Where a dropped row's drawn top is in the `drop` task, after the page's handler, and what animations it has then. */
async function recordDrop(page: Page, dropped: string, anchor: string): Promise<void> {
  await page.evaluate(
    (dropped, anchor) => {
      const w = window as unknown as { __drop: { y: number; top: number; anims: string[] } | null };
      w.__drop = null;
      window.addEventListener(
        'drop',
        (e) => {
          const el = document.querySelector(dropped)!;
          w.__drop = {
            y: e.clientY,
            top: document.querySelector(anchor)!.getBoundingClientRect().top,
            anims: el.getAnimations().map((a) => a.id),
          };
        },
        { once: true },
      );
    },
    dropped,
    anchor,
  );
}
const dropSeen = (page: Page) =>
  page.evaluate(() => (window as unknown as { __drop: { y: number; top: number; anims: string[] } | null }).__drop);

describe('the slide of the dropped row starts where the drag image was drawn', () => {
  // The browser draws a tab's drag image with its point (width - 130, height / 2) at the pointer (`setDragImage` in
  // DragDropManager), so its top is `clientY - height / 2` at the `drop`.
  // Red on 8d7c864: no slide exists (no `glide` animation on the dropped row). Green at M6 step 5.
  test.failing.each([
    ['down', 'after', 4],
    ['up', 'before', 1],
  ] as const)('a tab dragged %s', async (_dir, side, targetIndex) => {
    const ids = await seedTabs(s, ['A', 'B', 'C', 'D', 'E', 'F', 'G']);
    await ready(ids[6]!);
    const source = side === 'after' ? ids[0]! : ids[5]!;
    const target = ids[targetIndex]!;
    const { x } = await startMouseDrag(page, source);
    const h = (await edge(page, rowSelector(source))).height;
    const box = await edge(page, rowSelector(target));
    await pointAt(page, x, Math.round(side === 'after' ? box.bottom - 8 : box.top + 8));
    await recordDrop(page, rowSelector(source), rowSelector(source));
    await page.mouse.up();
    await waitUntil(page, () => (window as unknown as { __drop: unknown }).__drop !== null);
    const seen = (await dropSeen(page))!;
    expect(seen.anims).toContain('glide');
    expect(Math.abs(seen.top - (seen.y - h / 2))).toBeLessThanOrEqual(1);
  });

  // Red on 8d7c864: no glide exists to hold. Green at M6 step 5.
  test.failing('a tab dropped while rows are still gliding (the glides held at their start)', async () => {
    const ids = await seedTabs(s, ['A', 'B', 'C', 'D', 'E', 'F', 'G']);
    await ready(ids[6]!);
    // Holds every animation of ours at its start, as `hold.ts` holds a call: the release then comes mid-glide for sure.
    await page.evaluate(() => {
      const animate = Element.prototype.animate;
      Element.prototype.animate = function (...args: Parameters<Element['animate']>) {
        const a = animate.apply(this, args);
        if (a.id === 'glide') a.pause();
        return a;
      };
    });
    const [, b, , , , f] = ids as [number, number, number, number, number, number, number];
    const { x } = await startMouseDrag(page, f);
    const h = (await edge(page, rowSelector(f))).height;
    await pointAt(page, x, Math.round((await edge(page, rowSelector(b))).top + 8));
    await pointAt(page, x, Math.round((await edge(page, rowSelector(ids[2]!))).top + 8));
    // an assertion, not a wait: where no glide exists the test fails here at once instead of timing out
    expect(
      await page.evaluate(() => document.getAnimations().some((a) => a.id === 'glide' && a.playState === 'paused')),
    ).toBe(true);
    await recordDrop(page, rowSelector(f), rowSelector(f));
    await page.mouse.up();
    await waitUntil(page, () => (window as unknown as { __drop: unknown }).__drop !== null);
    const seen = (await dropSeen(page))!;
    expect(Math.abs(seen.top - (seen.y - h / 2))).toBeLessThanOrEqual(1);
  });

  // Red on 8d7c864: no slide exists. Green at M6 step 5.
  test.failing('a group dragged by its header: the header starts where the press held it', async () => {
    const ids = await seedTabs(s, ['A', 'B', 'C', 'D', 'E', 'F']);
    const g = await seedGroup(s, [ids[4]!, ids[5]!], 'Two');
    await ready(ids[5]!);
    await waitUntilGroupSettled(page, g, ids[5]!);
    const header = `[data-group-id="${g}"] .tab-group-header`;
    const hb = (await (await page.$(header))!.boundingBox())!;
    // The default drag image of a group is its header held where the button went down (HTML standard, `setDragImage`:
    // https://html.spec.whatwg.org/multipage/dnd.html#dom-datatransfer-setdragimage; `dragstart`'s `clientY` equals the
    // press point, observed in Chrome for Testing 159). The test measures the grab from the press itself.
    const x = Math.round(hb.x + 20);
    const pressY = Math.round(hb.y + hb.height / 2);
    await page.mouse.move(x, pressY);
    await page.mouse.down();
    await page.mouse.move(x, pressY - 20, { steps: 20 });
    await waitUntil(page, () => !!document.querySelector('.dragging-group'));
    const box = await edge(page, rowSelector(ids[0]!));
    await pointAt(page, x, Math.round(box.top + 8));
    await recordDrop(page, `[data-group-id="${g}"]`, header);
    await page.mouse.up();
    await waitUntil(page, () => (window as unknown as { __drop: unknown }).__drop !== null);
    const seen = (await dropSeen(page))!;
    expect(seen.anims).toContain('glide');
    expect(Math.abs(seen.top - (seen.y - (pressY - hb.y)))).toBeLessThanOrEqual(1);
  });
});

test('nothing re-renders the dropped row or its neighbours after the drop', async () => {
  const ids = await seedTabs(s, ['A', 'B', 'C', 'D', 'E', 'F', 'G']);
  await ready(ids[6]!);
  const [, b, c, , , f, canary] = ids as [number, number, number, number, number, number, number];
  const { x } = await startMouseDrag(page, f);
  await pointAt(page, x, Math.round((await edge(page, rowSelector(b))).top + 8));
  await page.evaluate(
    (watched) => {
      const w = window as unknown as { __nodes: Element[]; __changes: string[] };
      w.__nodes = watched.map((sel) => document.querySelector(sel)!);
      w.__changes = [];
      // Observing starts at the end of the `drop` task (a `window` listener runs after the page's own handler), so the
      // page's own move of the dropped row is not counted: only what happens after it.
      window.addEventListener(
        'drop',
        () =>
          new MutationObserver((records) => {
            for (const r of records) {
              for (const n of [...r.addedNodes, ...r.removedNodes]) {
                if (n instanceof HTMLElement && n.dataset['tabId']) w.__changes.push(n.dataset['tabId']);
              }
            }
          }).observe(document.querySelector('#tabs-container')!, { childList: true, subtree: true }),
        { once: true },
      );
    },
    [rowSelector(f), rowSelector(b), rowSelector(c)],
  );
  const before = await chromeOrder();
  await page.mouse.up();
  const rest = before.filter((id) => id !== f);
  await waitForValue(chromeOrder, [...rest.slice(0, rest.indexOf(b)), f, ...rest.slice(rest.indexOf(b))]);
  // The barrier: a canary tab closed by a key press after the move. Its removal is the last change of the page that this
  // test makes, and everything Chrome sent about the move (`onMoved`, the echo of the drop) came before it.
  await barrierByClosing(s, page, canary);
  await waitUntil(page, (id) => !document.querySelector(`[data-tab-id="${id}"]`), canary);
  const kept = await page.evaluate(() => {
    const w = window as unknown as { __nodes: Element[]; __changes: string[] };
    return { connected: w.__nodes.map((n) => n.isConnected), changes: w.__changes };
  });
  expect(kept.connected).toEqual([true, true, true]);
  // only the canary's line was added or removed after the drop
  expect(kept.changes.filter((id) => id !== String(canary))).toEqual([]);
});
