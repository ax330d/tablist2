/**
 * The script the benchmark puts into a TabList page before the page's own code runs (`evaluateOnNewDocument`, the way
 * tests/browser/helpers/hold.ts does). It records, in the page's own clock (`performance.now()`, zero at the start of the
 * navigation), what the page does, and it ends a measured stretch when the page shows the state the stretch is meant to
 * reach (every row of the list, every reloaded tab complete, ...), not when events stop. The extension is not changed.
 * Waits are driven by what the page observes (DOM mutations, tab events, image loads, one timer for a quiet drain); no
 * timer scans the list, so waiting adds no work to the measured renderer.
 * Does not decide what to measure (see scenarios.ts) and does not drive Chrome (see drive.ts).
 */
import type { Page } from 'puppeteer';

/** What the probe collected since the last `resetProbe`. */
export interface ProbeData {
  /** Time of the first DOM change after which `#tabs-container` held exactly the expected tab ids, in order; null until then. */
  rowsAt: number | null;
  /** Time of the first animation frame after `rowsAt`; null until then. */
  frameAt: number | null;
  /** Time the wait of the current goal ended (`waitInPage`); null until then. */
  completeAt: number | null;
  /** Time of the last DOM change or tab event. */
  lastActivityAt: number | null;
  /** DOM mutation callbacks run. */
  mutationCallbacks: number;
  /** Tab events delivered to the page's listeners: time, kind, and how long the listener took before it returned. */
  events: { at: number; kind: string; syncMs: number }[];
  /** Tasks over 50 ms: https://developer.mozilla.org/en-US/docs/Web/API/PerformanceLongTaskTiming */
  longTasks: number[];
  /** Frames over 50 ms: https://developer.mozilla.org/en-US/docs/Web/API/PerformanceLongAnimationFrameTiming */
  longFrames: number[];
  /** Drag events: type, time of the first listener, time to the last listener, whether the last listener ran, pointer height. */
  drags: { type: string; at: number; ms: number; complete: boolean; y: number }[];
  /** Where the drop placeholder was: rows before it, whether inside a group, pointer height at that moment. */
  placeholder: { at: number; index: number; inGroup: boolean; y: number }[];
  /** Favicon images of the list: changes of `src` and finished loads per tab id. */
  favicon: { srcChanges: Record<string, number>; loads: Record<string, number> };
}

/** What the probe follows besides the common numbers: the drop placeholder (a drag) or the favicon images (a favicon change). */
export type Tracking = 'drag' | 'favicon' | null;

/** What a wait of the probe ends on. */
export type PageGoal =
  | { kind: 'frame' }
  /** Nothing changed in the list and no tab event arrived for `ms` (a drain, after the real end of a stretch). */
  | { kind: 'quiet'; ms: number }
  /**
   * Every target has a final `complete` event with the title of a new load, and its row shows that title without
   * `.reload`. Each target is `[tab id, title before the reload]`: the title of a new load has the same text up to
   * the last ` #` (the fixtures end their title with ` #<token of the load>`) and a different token.
   */
  | { kind: 'reload'; targets: [number, string][] }
  /** `count` tabs were created, each is complete, and each has a row with its final title. */
  | { kind: 'create'; count: number }
  /** Every id was removed and has no row. */
  | { kind: 'close'; ids: number[] }
  /** Every id got a favicon event, its row's image changed `src` at least once and finished loading. */
  | { kind: 'favicon'; ids: number[] }
  /** The row of `id` has the class `dragging` (the page started the drag). */
  | { kind: 'dragging'; id: number };

/** What the wait returns. */
export interface WaitResult {
  completeAt: number;
}

/**
 * Installs the probe in every document `page` loads from now on. `expectedIds` are the tab ids the list must hold, in
 * Chrome's order, for `rowsAt` to be set.
 * https://pptr.dev/api/puppeteer.page.evaluateonnewdocument
 */
export async function installProbe(page: Page, expectedIds: number[]): Promise<void> {
  await page.evaluateOnNewDocument(probeScript, expectedIds);
}

/** Runs in the page. Everything it uses is defined inside it. */
function probeScript(expectedIds: number[]): void {
  const now = () => performance.now();
  const fresh = (): ProbeData => ({
    rowsAt: null,
    frameAt: null,
    completeAt: null,
    lastActivityAt: null,
    mutationCallbacks: 0,
    events: [],
    longTasks: [],
    longFrames: [],
    drags: [],
    placeholder: [],
    favicon: { srcChanges: {}, loads: {} },
  });
  interface Goal {
    /** A tab event arrived (before the page's listener ran). */
    onEvent(kind: string, args: unknown[]): void;
    /** Whether the events alone show the end; the rows are asked only then. */
    eventsDone(): boolean;
    /** Whether the list shows the end. */
    rowsDone(): boolean;
    /** What is still missing, for the failure message. */
    describe(): string;
  }
  const holder = window as unknown as {
    __bench: {
      data: ProbeData;
      reset(track: Tracking): void;
      wait(goal: PageGoal, deadlineMs: number): Promise<WaitResult>;
      arm(goal: PageGoal, deadlineMs: number): void;
      finish(): Promise<WaitResult>;
    };
  };
  let data = fresh();
  let tracking: Tracking = null;
  let placeholderRows: Element[] = [];
  let lastDragY = 0;
  let goal: Goal | null = null;
  let settle: (() => void) | null = null;
  let recheck: ReturnType<typeof setTimeout> | undefined;
  let armed: Promise<WaitResult> | null = null;

  const container = (): HTMLElement | null => document.getElementById('tabs-container');
  const rowCache = new Map<number, Element>();
  const rowOf = (id: number): Element | null => {
    const cached = rowCache.get(id);
    if (cached?.isConnected) return cached;
    const found = container()?.querySelector(`[data-tab-id="${id}"]`) ?? null;
    if (found) rowCache.set(id, found);
    else rowCache.delete(id);
    return found;
  };
  const titleOf = (row: Element): string => row.querySelector('.text-container-title')?.textContent ?? '';

  const check = () => {
    if (!goal || !settle) return;
    if (!goal.eventsDone()) return;
    if (goal.rowsDone()) {
      const done = settle;
      settle = null;
      data.completeAt = now();
      done();
      return;
    }
    // Events are complete and the page has not shown the end yet. Its next DOM change asks again; a change that never
    // comes (the page did nothing to show) is asked for after a short pause, not on a fast timer.
    clearTimeout(recheck);
    recheck = setTimeout(check, 100);
  };
  const activity = () => {
    data.lastActivityAt = now();
  };

  // The rows of the list: the first DOM change after which the list is exactly the expected one. A MutationObserver
  // callback runs right after the task that changed the DOM. https://developer.mozilla.org/en-US/docs/Web/API/MutationObserver
  const sameList = (): boolean => {
    const rows = container()?.querySelectorAll('.data-container[data-tab-id]');
    if (!rows || rows.length !== expectedIds.length) return false;
    for (let i = 0; i < rows.length; i++) {
      if ((rows[i] as HTMLElement).dataset['tabId'] !== String(expectedIds[i])) return false;
    }
    return true;
  };
  const placeholderIndex = (placeholder: Element): number => {
    let low = 0;
    let high = placeholderRows.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      const follows =
        placeholder.compareDocumentPosition(placeholderRows[middle] as Element) & Node.DOCUMENT_POSITION_FOLLOWING;
      if (follows) high = middle;
      else low = middle + 1;
    }
    return low;
  };
  const observer = new MutationObserver((records) => {
    const at = now();
    data.lastActivityAt = at;
    data.mutationCallbacks++;
    if (data.rowsAt === null && expectedIds.length > 0 && sameList()) {
      data.rowsAt = at;
      requestAnimationFrame(() => {
        data.frameAt = now();
        check();
      });
    }
    if (tracking === 'favicon') {
      for (const record of records) {
        const target = record.target as Element;
        if (
          record.type === 'attributes' &&
          record.attributeName === 'src' &&
          target.matches('.favicon-container-image')
        ) {
          const id = target.closest('[data-tab-id]')?.getAttribute('data-tab-id');
          if (id) data.favicon.srcChanges[id] = (data.favicon.srcChanges[id] ?? 0) + 1;
        }
      }
    }
    if (tracking === 'drag') {
      const placeholder = container()?.querySelector('.drop-placeholder');
      if (placeholder) {
        const index = placeholderIndex(placeholder);
        const inGroup = placeholder.closest('.tab-group-container') !== null;
        const last = data.placeholder.at(-1);
        if (!last || last.index !== index || last.inGroup !== inGroup) {
          data.placeholder.push({ at, index, inGroup, y: lastDragY });
        }
      }
    }
    check();
  });
  observer.observe(document, { subtree: true, childList: true, attributes: true, characterData: true });

  // Favicon images finish loading: `load` does not bubble, and its path ends at the document (not the window), so it is
  // caught in the capture phase on `document`. https://dom.spec.whatwg.org/#get-the-parent (Document)
  document.addEventListener(
    'load',
    (event) => {
      const target = event.target as Element | null;
      if (target instanceof HTMLImageElement && target.matches('.favicon-container-image')) {
        const id = target.closest('[data-tab-id]')?.getAttribute('data-tab-id');
        if (id) data.favicon.loads[id] = (data.favicon.loads[id] ?? 0) + 1;
        activity();
        check();
      }
    },
    true,
  );

  // https://developer.mozilla.org/en-US/docs/Web/API/PerformanceObserver
  new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) data.longTasks.push(entry.duration);
  }).observe({ type: 'longtask' });
  new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) data.longFrames.push(entry.duration);
  }).observe({ type: 'long-animation-frame' });

  // Tab events: the page's listener is called through a wrapper that times the part of the listener that runs before it
  // returns. The part after its first `await` is not visible here (the page does not return its promise); it shows in
  // the busy time and in what the goal waits for. https://developer.chrome.com/docs/extensions/reference/api/tabs#event-onUpdated
  const wrap = (kind: string, event: { addListener(listener: (...args: never[]) => unknown): void }) => {
    const add = event.addListener.bind(event);
    event.addListener = (listener: (...args: never[]) => unknown) =>
      add((...args: never[]) => {
        const at = now();
        const record = { at, kind, syncMs: 0 };
        data.events.push(record);
        data.lastActivityAt = at;
        goal?.onEvent(kind, args);
        try {
          return listener(...args);
        } finally {
          record.syncMs = now() - at;
          check();
        }
      });
  };
  wrap('updated', chrome.tabs.onUpdated as never);
  wrap('created', chrome.tabs.onCreated as never);
  wrap('removed', chrome.tabs.onRemoved as never);

  // Drag events: a capture listener on `window` runs before every other listener of the page, a bubble listener on
  // `window` after them. The difference is the time of the page's handlers of that event.
  // https://developer.mozilla.org/en-US/docs/Web/API/EventTarget/addEventListener
  for (const type of ['dragstart', 'drag', 'dragenter', 'dragover', 'dragleave', 'drop', 'dragend']) {
    const current: { entry: ProbeData['drags'][number] | null; started: number } = { entry: null, started: 0 };
    window.addEventListener(
      type,
      (event) => {
        current.started = now();
        lastDragY = (event as DragEvent).clientY;
        current.entry = { type, at: current.started, ms: 0, complete: false, y: lastDragY };
        data.drags.push(current.entry);
      },
      true,
    );
    window.addEventListener(type, () => {
      if (current.entry) {
        current.entry.ms = now() - current.started;
        current.entry.complete = true;
      }
    });
  }

  const makeGoal = (spec: PageGoal): Goal => {
    switch (spec.kind) {
      case 'frame':
        return {
          onEvent: () => undefined,
          eventsDone: () => true,
          rowsDone: () => data.frameAt !== null,
          describe: () => `rowsAt ${data.rowsAt}, frameAt ${data.frameAt}`,
        };
      case 'quiet':
        throw new Error('benchmark probe: quiet is not a goal of rows');
      case 'reload': {
        const before = new Map(spec.targets);
        const isNewLoad = (id: number, title: string): boolean => {
          const old = before.get(id) as string;
          return title !== old && title.startsWith(old.slice(0, old.lastIndexOf(' #') + 2));
        };
        const done = new Set<number>();
        const last = new Map<number, string>();
        return {
          onEvent(kind, args) {
            if (kind !== 'updated') return;
            const [id, , tab] = args as [number, unknown, chrome.tabs.Tab];
            if (!before.has(id)) return;
            last.set(id, `${tab.status} "${tab.title}"`);
            if (tab.status === 'complete' && isNewLoad(id, tab.title ?? '')) done.add(id);
            else done.delete(id);
          },
          eventsDone: () => done.size === before.size,
          rowsDone() {
            for (const id of before.keys()) {
              const row = rowOf(id);
              if (!row || row.classList.contains('reload') || !isNewLoad(id, titleOf(row))) return false;
            }
            return true;
          },
          describe() {
            const missing = [...before.keys()].filter((id) => !done.has(id));
            const stale = [...before.keys()].filter((id) => {
              const row = rowOf(id);
              return !row || row.classList.contains('reload') || !isNewLoad(id, titleOf(row));
            });
            const first = (missing[0] ?? stale[0]) as number;
            const row = rowOf(first);
            return `${done.size}/${before.size} final events; ${stale.length} rows not final; first not final ${first}: last event ${last.get(first)}, row ${row ? `"${titleOf(row)}"${row.classList.contains('reload') ? ' (marked .reload)' : ''}` : 'missing'}, title before "${before.get(first)}"`;
          },
        };
      }
      case 'create': {
        const created = new Set<number>();
        const titles = new Map<number, string>();
        const complete = new Set<number>();
        const note = (tab: chrome.tabs.Tab) => {
          if (tab.id === undefined) return;
          titles.set(tab.id, tab.title ?? '');
          if (tab.status === 'complete') complete.add(tab.id);
          else complete.delete(tab.id);
        };
        return {
          onEvent(kind, args) {
            if (kind === 'created') {
              const tab = args[0] as chrome.tabs.Tab;
              if (tab.id !== undefined) created.add(tab.id);
              note(tab);
            } else if (kind === 'updated') {
              const [id, , tab] = args as [number, unknown, chrome.tabs.Tab];
              if (created.has(id)) note(tab);
            }
          },
          eventsDone: () => created.size >= spec.count && [...created].every((id) => complete.has(id)),
          rowsDone() {
            for (const id of created) {
              const row = rowOf(id);
              if (!row || row.classList.contains('reload') || titleOf(row) !== titles.get(id)) return false;
            }
            return true;
          },
          describe: () => `${created.size}/${spec.count} created, ${complete.size} complete`,
        };
      }
      case 'close': {
        const removed = new Set<number>();
        return {
          onEvent(kind, args) {
            if (kind === 'removed') removed.add(args[0] as number);
          },
          eventsDone: () => spec.ids.every((id) => removed.has(id)),
          rowsDone: () => spec.ids.every((id) => rowOf(id) === null),
          describe: () =>
            `${spec.ids.filter((id) => removed.has(id)).length}/${spec.ids.length} removed events, ${spec.ids.filter((id) => rowOf(id) !== null).length} rows left`,
        };
      }
      case 'dragging':
        return {
          onEvent: () => undefined,
          eventsDone: () => true,
          rowsDone: () => rowOf(spec.id)?.classList.contains('dragging') === true,
          describe: () => `row ${spec.id} has no class dragging`,
        };
      case 'favicon': {
        const seen = new Set<number>();
        return {
          onEvent(kind, args) {
            if (kind !== 'updated') return;
            const [id, change] = args as [number, chrome.tabs.OnUpdatedInfo];
            if (change.favIconUrl) seen.add(id);
          },
          eventsDone: () => spec.ids.every((id) => seen.has(id)),
          rowsDone() {
            return spec.ids.every((id) => {
              const image = rowOf(id)?.querySelector('.favicon-container-image') as HTMLImageElement | null;
              return (
                image !== null &&
                (data.favicon.srcChanges[id] ?? 0) >= 1 &&
                (data.favicon.loads[id] ?? 0) >= 1 &&
                image.complete
              );
            });
          },
          describe: () =>
            `${(() => {
              const im = rowOf(spec.ids[0] as number)?.querySelector(
                '.favicon-container-image',
              ) as HTMLImageElement | null;
              return im ? `${im.complete} ${im.naturalWidth} ${im.src.slice(0, 160)}` : 'noimg';
            })()} ${seen.size}/${spec.ids.length} favicon events; src changes ${JSON.stringify(Object.values(data.favicon.srcChanges).reduce((a, b) => a + b, 0))}, loads ${Object.values(data.favicon.loads).reduce((a, b) => a + b, 0)}`,
        };
      }
    }
  };

  holder.__bench = {
    get data() {
      return data;
    },
    reset(track) {
      data = fresh();
      tracking = track;
      placeholderRows =
        track === 'drag' ? Array.from(container()?.querySelectorAll('.data-container[data-tab-id]') ?? []) : [];
      goal = null;
      settle = null;
      rowCache.clear();
      clearTimeout(recheck);
    },
    arm(spec, deadlineMs) {
      armed = this.wait(spec, deadlineMs);
      // A wait that fails is reported when `finish` is awaited; until then it must not count as unhandled.
      armed.catch(() => undefined);
    },
    finish() {
      if (!armed) return Promise.reject(new Error('benchmark probe: nothing was armed'));
      return armed;
    },
    wait(spec, deadlineMs) {
      return new Promise<WaitResult>((resolve, reject) => {
        const timeout = setTimeout(() => {
          settle = null;
          reject(
            new Error(`benchmark probe: ${spec.kind} did not end within ${deadlineMs} ms: ${goal?.describe() ?? ''}`),
          );
        }, deadlineMs);
        if (spec.kind === 'quiet') {
          // Drain: ends when the page was still for `ms`. One timer, started again by activity; nothing is read.
          const arm = () => {
            const last = data.lastActivityAt ?? 0;
            const left = spec.ms - (now() - last);
            if (left <= 0) {
              clearTimeout(timeout);
              resolve({ completeAt: now() });
            } else setTimeout(arm, left);
          };
          arm();
          return;
        }
        goal = makeGoal(spec);
        settle = () => {
          clearTimeout(timeout);
          resolve({ completeAt: now() });
        };
        check();
      });
    },
  };
}

/** The probe's data in `page`. */
export function readProbe(page: Page): Promise<ProbeData> {
  return page.evaluate(() => (window as unknown as { __bench: { data: ProbeData } }).__bench.data);
}

/** Starts the probe's lists over (between two stretches of one page). */
export async function resetProbe(page: Page, tracking: Tracking = null): Promise<void> {
  await page.evaluate(
    (track) => (window as unknown as { __bench: { reset(t: Tracking): void } }).__bench.reset(track),
    tracking,
  );
}

/**
 * Registers `goal` in the page now, so no event of what the caller does next is missed; `finishInPage` then resolves with
 * the page's time when the page shows `goal`, or fails after `deadlineMs`.
 */
export async function armInPage(page: Page, goal: PageGoal, deadlineMs = 15_000): Promise<void> {
  await page.evaluate(
    (goal, deadline) =>
      (window as unknown as { __bench: { arm(g: PageGoal, d: number): void } }).__bench.arm(goal, deadline),
    goal,
    deadlineMs,
  );
}

/** The end of the goal armed with `armInPage`. */
export function finishInPage(page: Page): Promise<WaitResult> {
  return page.evaluate(() => (window as unknown as { __bench: { finish(): Promise<WaitResult> } }).__bench.finish());
}

/** Arms `goal` and waits for it at once (for goals that nothing drives: the frame after the rows, a quiet drain). */
export function waitInPage(page: Page, goal: PageGoal, deadlineMs = 15_000): Promise<WaitResult> {
  return page.evaluate(
    (goal, deadline) =>
      (window as unknown as { __bench: { wait(g: PageGoal, d: number): Promise<WaitResult> } }).__bench.wait(
        goal,
        deadline,
      ),
    goal,
    deadlineMs,
  );
}
