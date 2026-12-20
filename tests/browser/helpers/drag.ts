/**
 * Starting a real mouse drag of a row and the measurements the drag tests share: the box of an element and the wait
 * for a group to reach its final size. Does not decide where a drag ends or what the page shows (see the drag tests).
 */
import type { Page } from 'puppeteer';
import { rowSelector } from './tabs';
import { POLLING_MS, TIMEOUT_MS, waitUntil, waitUntilWithin } from './wait';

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
  await page.bringToFront(); // a page that is not in front gets no animation frames
  await waitForTransitions(page); // a row that is still moving (a group folding) is not where it was measured
  await waitForGlides(page);
  await page.hover(rowSelector(tabId));
  const box = await (await page.$(`${rowSelector(tabId)} .drag-handle`))?.boundingBox();
  if (!box) throw new Error('the drag handle has no box');
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x, y + 20, { steps: 20 });
  await waitUntil(page, (selector) => !!document.querySelector(selector), `${rowSelector(tabId)}.dragging`);
  await waitForPlaceholder(page, x, y + 20);
  await waitForGlides(page); // the box appeared and the rows glide: what the test measures next must be at rest
  return { x, y };
}

/**
 * Presses on a group's header and starts the drag, 20 px up (the default drag image of a group is its header held where
 * the button went down). Returns when the drag is fully started, like `startMouseDrag`.
 * @returns The press point and the box of the header before the press.
 */
export async function startGroupDrag(
  page: Page,
  groupId: number,
): Promise<{ x: number; y: number; header: { x: number; y: number; width: number; height: number } }> {
  await page.bringToFront();
  await waitForTransitions(page);
  await waitForGlides(page);
  const header = await (await page.$(`[data-group-id="${groupId}"] .tab-group-header`))?.boundingBox();
  if (!header) throw new Error('the group header has no box');
  const x = Math.round(header.x + 20);
  const y = Math.round(header.y + header.height / 2);
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x, y - 20, { steps: 20 });
  await waitUntil(page, () => !!document.querySelector('.dragging-group'));
  await waitForPlaceholder(page, x, y - 20);
  await waitForGlides(page);
  return { x, y, header };
}

/**
 * Waits until the drag is fully started as far as the page shows it: the drop placeholder is in the list and the page has
 * had two animation frames since. The page puts the placeholder in at the first frame after a `dragover`, and the drag may
 * have started on the last move, with no `dragover` after it: while there is no placeholder the pointer is moved 1 px
 * (and back), which sends one. A test that measures rows right after the drag started would otherwise measure them before
 * the placeholder pushed them down (CI run 49105229992).
 * @param timeoutMs - The deadline of both waits, the one for the box and the last one for two frames; a test of the failure
 *   itself passes a short one (helpersSelfTest).
 */
export async function waitForPlaceholder(page: Page, x: number, y: number, timeoutMs = TIMEOUT_MS): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (let nudge = 1; !(await page.evaluate(() => !!document.querySelector('.drop-placeholder'))); nudge = -nudge) {
    if (Date.now() > deadline) throw new Error(`Timed out after ${timeoutMs} ms waiting for the drop placeholder`);
    await page.mouse.move(x + nudge, y);
    await new Promise((resolve) => setTimeout(resolve, POLLING_MS)); // paces the nudges; waits for nothing
  }
  await page.mouse.move(x, y);
  await waitForFrames(page, 2, timeoutMs);
}

/** The page's frame counter (see `waitForFrames`). */
type FrameCounter = Window & { __frameCount?: number };

/** Installs the page's frame counter, once: it counts every animation frame the page runs from then on. */
async function installFrameCounter(page: Page): Promise<void> {
  await page.evaluate(() => {
    const w = window as FrameCounter;
    if (w.__frameCount !== undefined) return;
    w.__frameCount = 0;
    const count = (): void => {
      w.__frameCount! += 1;
      requestAnimationFrame(count);
    };
    requestAnimationFrame(count);
  });
}

/**
 * Waits until the page has run `n` more animation frames. The count is kept by the page (installed on the first call), the
 * wait is asked from the test process and bounded (`waitUntilWithin`): a page that is not in front can get no animation
 * frames (MDN: most browsers pause `requestAnimationFrame` in background tabs,
 * https://developer.mozilla.org/en-US/docs/Web/API/Window/requestAnimationFrame; measured here, in Chrome for
 * Testing 159 on macOS, a page behind another one ran none), and a promise on `requestAnimationFrame` evaluated in the page
 * would then wait for Puppeteer's 20 s protocol timeout instead (Astra, M6 finding 21). A timeout names the page's
 * visibility. Whether the condition is false at the start is by construction: it asks for `n` frames after the count read
 * here.
 * @param timeoutMs - Longer than `n` frames take on a slow machine; a test of the failure itself passes a shorter one.
 */
export async function waitForFrames(page: Page, n: number, timeoutMs = TIMEOUT_MS): Promise<void> {
  await installFrameCounter(page);
  const seen = await page.evaluate(() => (window as FrameCounter).__frameCount!);
  try {
    await waitUntilWithin(page, timeoutMs, (seen, n) => (window as FrameCounter).__frameCount! >= seen + n, seen, n);
  } catch (err) {
    if (!/^Timed out/.test(String(err instanceof Error ? err.message : err))) throw err;
    const visibility = await page.evaluate(() => document.visibilityState).catch(() => 'unknown');
    throw new Error(
      `The page ran no ${n} animation frames within ${timeoutMs} ms (page ${visibility}; a page that is not in front gets none)`,
    );
  }
}

/**
 * Waits until no CSS transition runs among the rows: inside `#tabs-container`. A group that folds or unfolds moves every
 * row below it for 300 ms (its `max-height` transition), and a test that measures a row, or presses where it was
 * measured, must not do so meanwhile. A transition ends by itself; the wait asks the page's animation list and is
 * bounded by `waitUntil`.
 * The list is not the whole document's: the theme buttons fade in when the page loads, and when the tab in front is
 * changed at that moment (the slow mode's cover tab) Chrome can leave those two compositor transitions (`opacity`,
 * `transform`) pending for good, with `startTime` null and `currentTime` 0, while `requestAnimationFrame` and the
 * timeline keep running (observed in Chrome for Testing 159 on macOS, about 3 pages in 100 in slow mode; no
 * documentation states it). They move no row. A timeout names the transitions of the list that still ran.
 * https://developer.mozilla.org/en-US/docs/Web/API/Element/getAnimations
 */
export async function waitForTransitions(page: Page): Promise<void> {
  try {
    await waitUntil(page, () => {
      const list = document.querySelector('#tabs-container');
      if (!list) return false;
      return !list
        .getAnimations({ subtree: true })
        .some((a) => a instanceof CSSTransition && a.playState === 'running');
    });
  } catch (err) {
    const running = await page
      .evaluate(() => {
        const names = (document.querySelector('#tabs-container')?.getAnimations({ subtree: true }) ?? [])
          .filter((a): a is CSSTransition => a instanceof CSSTransition && a.playState === 'running')
          .map((a) => {
            const target = (a.effect as KeyframeEffect | null)?.target;
            return `${a.transitionProperty} on ${target?.className || target?.tagName || '?'} at ${String(a.currentTime)} ms (pending ${String(a.pending)})`;
          });
        return `${names.join('; ') || 'none (no #tabs-container?)'} (page ${document.visibilityState})`;
      })
      .catch((reason: unknown) => `not readable: ${String(reason)}`);
    throw new Error(`${err instanceof Error ? err.message : String(err)}; still running: ${running}`);
  }
}

/** The top and bottom edge of an element, in viewport coordinates. */
export const edge = (page: Page, selector: string): Promise<{ top: number; bottom: number; height: number }> =>
  page.$eval(selector, (e) => {
    const { top, bottom, height } = e.getBoundingClientRect();
    return { top, bottom, height };
  });

/**
 * Waits until the group's box reaches below its last tab: right after it is drawn, the group is as tall as its tabs
 * and grows by its padding a moment later, and a test that measures the group's box (or points at its edges) must do so
 * after that.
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

/**
 * Starts the test's own record of the `drag` event (the source's event, which the page does not listen to): the viewport
 * height of each one in `window.__lastDragY`, and the frame counter of `waitForFrames`. Chrome sends the `drag` event of
 * a move with the pointer's previous position and none while the pointer rests (observed in Chrome for Testing 158 on
 * macOS), which `moveTo` accounts for. The page chooses the drop place once per animation frame, so `moveTo` also
 * waits for two frames after the event; a page that is not in front gets no frames, so it is brought to the front.
 */
export async function watchDragEvents(page: Page): Promise<void> {
  await page.bringToFront();
  await installFrameCounter(page);
  await page.evaluate(() => {
    const w = window as unknown as { __lastDragY: number };
    w.__lastDragY = -1;
    document.addEventListener('drag', (e) => (w.__lastDragY = e.clientY));
  });
}

/** Moves the pointer to `y` and waits until the page has seen a `drag` event at that height and had its frames after it. */
async function moveTo(page: Page, x: number, y: number, dir: number): Promise<void> {
  await page.mouse.move(x, y);
  await page.mouse.move(x, y + dir); // the event of this move carries `y`
  await waitUntil(page, (y) => Math.abs((window as unknown as { __lastDragY: number }).__lastDragY - y) <= 1, y);
  await waitForFrames(page, 2);
}

/**
 * Moves the pointer on from `from` to `to` and, when `arrived` is still false there, on in the same direction in 4 px
 * steps, at most `maxPx` more, each step seen by a `drag` event before `arrived` is asked. The marker lags the pointer
 * on the way down: it pushes the rows below it down, so it moves on only when the pointer is a gap further (docs/design.md
 * §5, decision 20 of M5), and a test that wants "the marker is there" moves until it is, as a person does, instead of
 * aiming at a height. Never overshoots by more than one step: the answer is asked after every step.
 * @returns Whether `arrived` became true.
 */
export async function moveUntil(
  page: Page,
  x: number,
  from: number,
  to: number,
  arrived: () => Promise<boolean>,
  maxPx = 150,
): Promise<boolean> {
  to = Math.round(to); // `clientY` of the events is a whole number
  const dir = Math.sign(to - from) || 1;
  await page.mouse.move(x, to, { steps: 10 });
  await page.mouse.move(x, to + dir);
  await waitUntil(page, (y) => Math.abs((window as unknown as { __lastDragY: number }).__lastDragY - y) <= 1, to);
  await waitForFrames(page, 2);
  for (let moved = 0; !(await arrived()); moved += 4) {
    if (moved >= maxPx) return false;
    await moveTo(page, x, to + dir * (moved + 4), dir);
  }
  return true;
}

/** Where a drag ends: right below the element `after`, or right above the element `before` (a CSS selector). */
export type DropAt = { after: string } | { before: string };

/**
 * Drags the line of `tabId` by its handle with the real mouse to `at` and drops it there, once the page shows its drop
 * placeholder there. The page moves the placeholder on the `drag` events Chrome sends while the button is down, which
 * come at their own pace, so the button is released only when the placeholder is where a person would see it.
 * Puppeteer's `mouse` sends real input events, and Chrome starts and ends a real drag. https://pptr.dev/api/puppeteer.mouse
 */
export async function dragTo(page: Page, tabId: number, at: DropAt): Promise<void> {
  const [selector, side, y] =
    'after' in at
      ? ([at.after, 'previousElementSibling', (await edge(page, at.after)).bottom] as const)
      : ([at.before, 'nextElementSibling', (await edge(page, at.before)).top + 2] as const);
  await watchDragEvents(page);
  const { x, y: from } = await startMouseDrag(page, tabId);
  const placeholderIsThere = () =>
    page.evaluate(
      (side, selector) => document.querySelector('.drop-placeholder')?.[side]?.matches(selector) === true,
      side,
      selector,
    );
  // Dragging down the marker moves on only when the pointer is a gap lower than the edge it is meant for, so the move
  // goes on, a few pixels at a time, until the marker is there. Dragging up the first height is enough.
  if (!(await moveUntil(page, x, from, y, placeholderIsThere))) {
    throw new Error(`the drop placeholder did not come ${'after' in at ? 'after' : 'before'} ${selector}`);
  }
  await page.mouse.up();
}

/** The live-drag probe: the last `dragover` height, kept by the page itself. */
interface LiveProbe {
  overY: number;
}

/**
 * Installs the probe the fixed-point drag tests use: on `document` (so after the list's own listener) the height of every
 * `dragover`, and the frame counter of `waitForFrames`. Frames are what `pointAt` waits for, so the counter is the
 * ordering barrier: "two frames after the last `dragover`" means the page has had its frame for it.
 */
export async function watchLiveDrag(page: Page): Promise<void> {
  // A page that is not in front gets no animation frames, and the waits of `pointAt` need them.
  await page.bringToFront();
  await installFrameCounter(page);
  await page.evaluate(() => {
    const live: LiveProbe = { overY: -1 };
    (window as unknown as { __live: LiveProbe }).__live = live;
    document.addEventListener('dragover', (e) => (live.overY = e.clientY));
  });
}

/**
 * Moves the pointer to the viewport height `y` (whole px) with the button down and waits for the `dragover` that carries
 * it, and for nothing else: a test that holds the page's frames (`holdFrames`) can wait for no frame. A last move to `y`
 * comes after one past it, so the event is at `y`.
 */
export async function movePointer(page: Page, x: number, y: number): Promise<void> {
  await page.mouse.move(x, y, { steps: 10 });
  await page.mouse.move(x + 1, y);
  await page.mouse.move(x, y);
  await waitUntil(page, (y) => (window as unknown as { __live: LiveProbe }).__live.overY === y, y);
}

/**
 * Moves the pointer to the viewport height `y` (whole px) with the button down and holds it there: a last move to `y`
 * comes after one past it, so the `dragover` that carries the position is at `y`, and the wait is for that event and then
 * for two animation frames after it (the barrier of the "nothing happened" assertions: the page has had its frame) and
 * for the glides the move started to end (`settle: false` skips that last wait: a pointer held in the top or bottom edge of
 * the window makes Chrome scroll the page after a short hold, so a test that stays there must read at once).
 */
export async function pointAt(page: Page, x: number, y: number, settle = true): Promise<void> {
  await movePointer(page, x, y);
  await waitForFrames(page, 2);
  if (settle) await waitForGlides(page); // rows the box pushed glide for 170 ms: what the test reads next is at rest
}

/** The names of the rows around the drop placeholder (`t<id>`, `g<id>`, `-` for none) and where it sits, or null without one. */
export function placeNow(page: Page): Promise<{ prev: string; next: string; in: 'list' | 'group' } | null> {
  return page.evaluate(() => {
    const name = (e: Element | null): string => {
      const d = (e as HTMLElement | null)?.dataset;
      return !d ? '-' : d['tabId'] ? `t${d['tabId']}` : d['groupId'] ? `g${d['groupId']}` : '?';
    };
    const p = document.querySelector('.drop-placeholder');
    if (!p) return null;
    return {
      prev: name(p.previousElementSibling),
      next: name(p.nextElementSibling),
      in: p.parentElement?.classList.contains('tab-group-content') ? ('group' as const) : ('list' as const),
    };
  });
}

/** One `Element.animate` call of the page that has the id `glide` (see `recordGlides`). */
export interface GlideCall {
  duration: number;
  easing: string;
  /** `data-tab-id`, or `g<group id>` for a group, or the class name of the element. */
  target: string;
}

/**
 * Records every animation of the drag (id `glide`) that starts from now on in `window.__glides`, and lets it run; install
 * it before the drag starts to cover the whole gesture. A test that asks "did anything ever glide there" reads `glideCalls`
 * at the end, which a look at the page at rest cannot answer (a glide is over by then). `holdGlides` records and pauses.
 */
export function recordGlides(page: Page): Promise<void> {
  return installGlideRecorder(page, false);
}

/**
 * Makes every animation of the drag (id `glide`) start paused, as `hold.ts` holds a call: a test can then read where a
 * row is drawn at the start of its glide or slide, and the animation is still there to look at when the test looks. Every
 * `glide` call is recorded in `window.__glides`; `glideCalls` reads and empties it.
 */
export function holdGlides(page: Page): Promise<void> {
  return installGlideRecorder(page, true);
}

function installGlideRecorder(page: Page, pause: boolean): Promise<void> {
  return page.evaluate((pause) => {
    const w = window as unknown as { __glides: GlideCall[] };
    w.__glides = [];
    const animate = Element.prototype.animate;
    Element.prototype.animate = function (this: HTMLElement, ...args: Parameters<Element['animate']>) {
      const a = animate.apply(this, args);
      if (a.id === 'glide') {
        const timing = a.effect!.getTiming();
        const d = this.dataset;
        w.__glides.push({
          duration: Number(timing.duration),
          easing: String(timing.easing),
          target: d['tabId'] ? d['tabId'] : d['groupId'] ? `g${d['groupId']}` : this.className,
        });
        if (pause) a.pause();
      }
      return a;
    };
  }, pause);
}

/** The `glide` animations started since the last call (see `recordGlides` and `holdGlides`). */
export function glideCalls(page: Page): Promise<GlideCall[]> {
  return page.evaluate(() => {
    const w = window as unknown as { __glides: GlideCall[] };
    return w.__glides.splice(0);
  });
}

/**
 * Waits until no animation of the drag (id `glide`) is running (one held paused by `holdGlides` does not count). A test
 * that presses or drags on a row after the box moved must wait for the rows to settle, since a gliding row is drawn off
 * its place for 170 ms. A glide ends by itself, so the wait is on the page's own animation list (and bounded by
 * `waitUntil`), never on an animation's `finished` promise.
 */
export function waitForGlides(page: Page): Promise<void> {
  return waitUntil(page, () => !document.getAnimations().some((a) => a.id === 'glide' && a.playState === 'running'));
}

interface FrameGate {
  __frameHeld: boolean;
  __frameQueue: Array<() => void>;
}

/**
 * Makes the page's animation frames holdable: every callback goes through a wrapper that, while `__frameHeld` is set when
 * the frame comes, queues the callback instead of running it. Installed before the drag starts, so that every frame the
 * drag asks for passes through it (a frame asked for before a replacement of `requestAnimationFrame` would still run).
 */
export async function gateFrames(page: Page): Promise<void> {
  await page.evaluate(() => {
    const w = window as unknown as Window & FrameGate;
    const real = w.requestAnimationFrame.bind(w);
    w.__frameHeld = false;
    w.__frameQueue = [];
    w.requestAnimationFrame = (callback) =>
      real((time) => {
        if (w.__frameHeld) w.__frameQueue.push(() => callback(time));
        else callback(time);
      });
  });
}

/** From now on no animation-frame callback runs (see `gateFrames`); the frames that come are queued. */
export function holdFrames(page: Page): Promise<void> {
  return page.evaluate(() => void ((window as unknown as FrameGate).__frameHeld = true));
}

/**
 * Makes room under the list: the real footer is about one row tall, so the band under the list covers all of it and there
 * is no page below the band to point at. A footer 400 px tall gives it, and the page is scrolled to the end so that the
 * band and the room under it are on screen (slow mode grows the page after a scroll: call this after the page settled).
 */
export async function makeRoomBelow(page: Page): Promise<void> {
  await page.addStyleTag({ content: '#footer { height: 400px; }' });
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
}
