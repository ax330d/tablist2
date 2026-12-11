/**
 * The script the benchmark puts into a TabList page before the page's own code runs (`evaluateOnNewDocument`, the way
 * tests/browser/helpers/hold.ts does). It records, in the page's own clock (`performance.now()`, zero at the start of the
 * navigation), what the page does: when its rows are committed, when the DOM last changed, which tab events arrived,
 * long tasks and long frames, and how long the page's handlers of drag events take. The extension is not changed.
 * Does not decide what to measure (see scenarios.ts) and does not read anything back (see `readProbe`).
 */
import type { Page } from 'puppeteer';

/** What the probe collected since the last `resetProbe`. */
export interface ProbeData {
  /** Time of the first DOM mutation callback in which every expected row was present; null until then. */
  rowsAt: number | null;
  /** Time of the first animation frame after `rowsAt`; null until then. */
  frameAt: number | null;
  /** Time of the last DOM mutation callback; null if none. */
  lastMutationAt: number | null;
  /** Mutation callbacks run. */
  mutationCallbacks: number;
  /** Tab events delivered to the page's listeners: time, kind, and how long the listener took before it returned. */
  events: { at: number; kind: string; syncMs: number }[];
  /** Tasks over 50 ms: https://developer.mozilla.org/en-US/docs/Web/API/PerformanceLongTaskTiming */
  longTasks: number[];
  /** Frames over 50 ms: `duration` and `blockingDuration` (https://developer.mozilla.org/en-US/docs/Web/API/PerformanceLongAnimationFrameTiming). */
  longFrames: { duration: number; blocking: number }[];
  /** Drag events: type and time from the first to the last listener, and whether the last listener ran. */
  drags: { type: string; ms: number; complete: boolean }[];
}

/**
 * Installs the probe in every document `page` loads from now on. `expectedRows` is the number of rows the list must
 * hold for `rowsAt` to be set.
 * https://pptr.dev/api/puppeteer.page.evaluateonnewdocument
 */
export async function installProbe(page: Page, expectedRows: number): Promise<void> {
  await page.evaluateOnNewDocument(probeScript, expectedRows);
}

/** Runs in the page. Everything it uses is defined inside it. */
function probeScript(expectedRows: number): void {
  const now = () => performance.now();
  const fresh = (): ProbeData => ({
    rowsAt: null,
    frameAt: null,
    lastMutationAt: null,
    mutationCallbacks: 0,
    events: [],
    longTasks: [],
    longFrames: [],
    drags: [],
  });
  const holder = window as unknown as {
    __bench: ProbeData;
    __benchReset: () => void;
    __benchWait: (what: string, n: number) => Promise<void>;
  };
  holder.__bench = fresh();
  // `data` is replaced on reset, so every closure below reads it through `holder.__bench`.
  holder.__benchReset = () => {
    holder.__bench = fresh();
  };

  // Waits made inside the page, so a window that is being measured is not filled with the test process's questions (each
  // question is a task of the page's main thread). A timer of a page that is shown runs on time. Each wait ends when its
  // condition holds, or fails after 30 s.
  const holds = (what: string, n: number): boolean => {
    const data = holder.__bench;
    const rows = document.querySelectorAll('.data-container[data-tab-id]').length;
    switch (what) {
      case 'events':
        return data.events.length >= n;
      case 'frame':
        return data.frameAt !== null;
      case 'rowsAtLeast':
        return rows >= n;
      case 'rowsAtMost':
        return rows <= n;
      case 'quiet': {
        // No DOM change and no tab event for n milliseconds.
        const last = Math.max(data.lastMutationAt ?? 0, data.events.at(-1)?.at ?? 0, data.rowsAt ?? 0);
        return now() - last > n;
      }
      default:
        throw new Error(`benchmark probe: unknown wait ${what}`);
    }
  };
  holder.__benchWait = (what, n) =>
    new Promise((resolve, reject) => {
      const deadline = now() + 30_000;
      const timer = setInterval(() => {
        if (holds(what, n)) {
          clearInterval(timer);
          resolve();
        } else if (now() > deadline) {
          clearInterval(timer);
          reject(new Error(`benchmark probe: ${what} ${n} did not hold within 30 s`));
        }
      }, 25);
    });

  // Rows and DOM changes. A MutationObserver callback runs right after the task that changed the DOM, so its time is the
  // commit of that change. https://developer.mozilla.org/en-US/docs/Web/API/MutationObserver
  const observer = new MutationObserver(() => {
    const data = holder.__bench;
    const at = now();
    data.lastMutationAt = at;
    data.mutationCallbacks++;
    if (data.rowsAt === null && document.querySelectorAll('.data-container[data-tab-id]').length >= expectedRows) {
      data.rowsAt = at;
      requestAnimationFrame(() => {
        data.frameAt = now();
      });
    }
  });
  observer.observe(document, { subtree: true, childList: true, attributes: true, characterData: true });

  // https://developer.mozilla.org/en-US/docs/Web/API/PerformanceObserver
  new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) holder.__bench.longTasks.push(entry.duration);
  }).observe({ type: 'longtask' });
  new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) {
      const frame = entry as PerformanceEntry & { blockingDuration: number };
      holder.__bench.longFrames.push({ duration: entry.duration, blocking: frame.blockingDuration });
    }
  }).observe({ type: 'long-animation-frame' });

  // Tab events: the page's listener is called through a wrapper that times the part of the listener that runs before it
  // returns. The part after its first `await` is not visible here (the page does not return its promise); that work shows
  // in the busy time and the long frames. https://developer.chrome.com/docs/extensions/reference/api/tabs#event-onUpdated
  const wrap = (kind: string, event: { addListener(listener: (...args: never[]) => unknown): void }) => {
    const add = event.addListener.bind(event);
    event.addListener = (listener: (...args: never[]) => unknown) =>
      add((...args: never[]) => {
        const at = now();
        const record = { at, kind, syncMs: 0 };
        holder.__bench.events.push(record);
        try {
          return listener(...args);
        } finally {
          record.syncMs = now() - at;
        }
      });
  };
  wrap('updated', chrome.tabs.onUpdated as never);
  wrap('created', chrome.tabs.onCreated as never);
  wrap('removed', chrome.tabs.onRemoved as never);

  // Drag events: a capture listener on `window` runs before every other listener of the page, a bubble listener on
  // `window` after them. The difference is the time of the page's handlers of that event.
  // https://developer.mozilla.org/en-US/docs/Web/API/EventTarget/addEventListener
  let started = 0;
  for (const type of ['dragstart', 'drag', 'dragenter', 'dragover', 'dragleave', 'drop', 'dragend']) {
    const current: { entry: ProbeData['drags'][number] | null } = { entry: null };
    window.addEventListener(
      type,
      () => {
        started = now();
        current.entry = { type, ms: 0, complete: false };
        holder.__bench.drags.push(current.entry);
      },
      true,
    );
    window.addEventListener(type, () => {
      if (current.entry) {
        current.entry.ms = now() - started;
        current.entry.complete = true;
      }
    });
  }
}

/** What `waitInPage` can wait for. */
export type PageCondition = 'events' | 'frame' | 'rowsAtLeast' | 'rowsAtMost' | 'quiet';

/**
 * Resolves when the condition holds in `page` (checked by a timer inside the page): at least `n` tab events; the frame
 * after the rows; at least or at most `n` rows; no DOM change and no tab event for `n` milliseconds.
 */
export function waitInPage(page: Page, what: PageCondition, n = 0): Promise<void> {
  return page.evaluate(
    (what, n) => (window as unknown as { __benchWait: (w: string, n: number) => Promise<void> }).__benchWait(what, n),
    what,
    n,
  );
}

/** The probe's data in `page`. */
export function readProbe(page: Page): Promise<ProbeData> {
  return page.evaluate(() => (window as unknown as { __bench: ProbeData }).__bench);
}

/** Starts the probe's lists over (between two phases of one page). */
export async function resetProbe(page: Page): Promise<void> {
  await page.evaluate(() => (window as unknown as { __benchReset: () => void }).__benchReset());
}
