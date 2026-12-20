/**
 * The measured cases: opening a TabList page, a reload burst, a create and close burst, a mouse drag (over the seeded
 * window; held in the bottom edge while the page autoscrolls; with tabs closing above the pointer; across a group of
 * 300 tabs), a favicon change on web addresses, and an idle page. Each `run` does the case once on an already seeded window and returns numbers.
 * A stretch ends when the page shows the state it was meant to reach (see probe.ts), the state is checked again against
 * Chrome after the stretch, and the run throws when it is not the expected one, so a build that does less work fails the
 * case instead of scoring better. Tab events are made from the test process (drive.ts); the driver page is not used inside
 * a stretch, because it shares the list page's renderer process.
 * Does not choose builds, count runs or print (see bench.bench.ts and report.ts).
 */
import type { Page } from 'puppeteer';
import { waitForGlides } from '../../browser/helpers/drag';
import { pageUrl, seedGroup } from '../../browser/helpers/seed';
import type { Session } from '../../browser/helpers/session';
import { waitUntil } from '../../browser/helpers/wait';
import { startBusy, startProfile, type Busy } from './cdp';
import type { TabDriver } from './drive';
import { iconColor, type FaviconServer } from '../../browser/helpers/faviconServer';
import { FAVICONS } from '../../browser/helpers/favicons';
import { rowIconPixels } from '../../browser/helpers/icons';
import type { Metrics } from './report';
import {
  armInPage,
  endStretchInPage,
  finishInPage,
  installProbe,
  LOAD_TOKEN,
  readProbe,
  resetProbe,
  splitAtBoundary,
  waitInPage,
  type Entries,
  type PageGoal,
  type ProbeData,
  type Tracking,
} from './probe';
import {
  assertPlaceUnderPointer,
  expectedAfterDrop,
  expectWindow,
  readPlace,
  restoreWindow,
  windowTabs,
  type WindowTab,
} from './dragChecks';
import type { Seeded } from './seedMany';

/** What a case gets. */
interface CaseContext {
  s: Session;
  seeded: Seeded;
  drive: TabDriver;
  server: FaviconServer;
  /** Per session memory of a case (the web tabs of the favicon case, counters). */
  memory: Map<string, unknown>;
  /** When set, the run is an extra, untimed one that also records a CPU profile into this file name (without extension). */
  profileTo?: string;
}

/** A measured case. */
export interface BenchCase {
  name: string;
  /** The number the report shows per session, to see the order effects. */
  primary: string;
  run(ctx: CaseContext): Promise<Metrics>;
}

/** Requests a benchmark page may make besides the extension's own and `data:`: the local web server and file fixtures. */
const allowedRequests = (ctx: CaseContext): string[] => [ctx.server.origin, 'file:'];

/** Pause for pacing (between runs, and the idle stretch). Not a wait for a state. */
const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** The ids of the tabs of the driver's window in Chrome's order, as the list must show them. */
function tabIdsInOrder(s: Session): Promise<number[]> {
  return s.run(async () =>
    (await chrome.tabs.query({ currentWindow: true })).sort((a, b) => a.index - b.index).map((t) => t.id as number),
  );
}

interface Measured {
  page: Page;
  busy: Awaited<ReturnType<typeof startBusy>>;
  profile: Awaited<ReturnType<typeof startProfile>> | undefined;
}

/**
 * Opens a TabList page with the probe in it, the busy meter and (for a profiled run of the opening) the profiler started
 * before the page loads. The ids the list must show are read from Chrome after the page's own tab exists.
 */
async function openMeasured(
  ctx: CaseContext,
  profileOpening = false,
  alsoBeforeLoad?: (page: Page) => void,
): Promise<Measured> {
  let busy: Measured['busy'] | undefined;
  let profile: Measured['profile'];
  const { page } = await ctx.s.openPage('newtab.html', undefined, async (page) => {
    alsoBeforeLoad?.(page);
    await installProbe(page, await tabIdsInOrder(ctx.s));
    busy = await startBusy(page);
    if (ctx.profileTo && profileOpening) profile = await startProfile(page);
  });
  if (!busy) throw new Error('openMeasured: the page was not prepared');
  return { page, busy, profile };
}

/** Waits until the list shows the tabs as Chrome has them now (after tabs were moved from outside the page); `finish` then checks it. */
async function waitForList(ctx: CaseContext, page: Page): Promise<void> {
  await waitUntil(
    page,
    (ids) => {
      const rows = Array.from(document.querySelectorAll('#tabs-container .data-container'));
      return rows.length === ids.length && rows.every((r, i) => r.getAttribute('data-tab-id') === String(ids[i]));
    },
    await tabIdsInOrder(ctx.s),
  );
}

/**
 * Throws unless every row element of `#tabs-container` (`.data-container`, whether or not it has an id) has a whole-number
 * tab id and the ids are exactly the tabs of the window, each once, in Chrome's order.
 */
async function verifyList(ctx: CaseContext, page: Page, what: string): Promise<void> {
  const [shown, expected] = await Promise.all([
    page.$$eval('#tabs-container .data-container', (rows) => rows.map((r) => r.getAttribute('data-tab-id'))),
    tabIdsInOrder(ctx.s),
  ]);
  const malformed = shown.filter((id) => id === null || !/^\d+$/.test(id)).length;
  const same = shown.length === expected.length && shown.every((id, i) => id === String(expected[i]));
  if (malformed > 0 || !same) {
    const unique = new Set(shown).size;
    throw new Error(
      `${what}: the list shows ${shown.length} rows (${unique} different ids, ${malformed} without a whole-number id) and Chrome has ${expected.length} tabs, or their order differs`,
    );
  }
}

/**
 * After a run: the list is right, the pages and the driver logged nothing a clean page does not, the page is closed.
 */
async function finish(
  ctx: CaseContext,
  page: Page,
  what: string,
  cancellable?: (url: string) => boolean,
): Promise<void> {
  await verifyList(ctx, page, what);
  ctx.s.assertPagesClean(allowedRequests(ctx), cancellable);
  ctx.s.assertDriverClean(allowedRequests(ctx));
  await page.close();
  await pause(300);
}

/**
 * The long entries of a stretch: how many started inside its boundary, and the longest; the same for what started after
 * the end (the drain), under `after.`. Not input latency: nothing here sends an input.
 */
function tails(entries: Entries, prefix = ''): Metrics {
  const longest = (list: { duration: number }[]) => Math.max(0, ...list.map((e) => e.duration));
  return {
    [`${prefix}longTask.count`]: entries.longTasks.length,
    [`${prefix}longTask.maxMs`]: longest(entries.longTasks),
    [`${prefix}longFrame.count`]: entries.longFrames.length,
    [`${prefix}longFrame.maxMs`]: longest(entries.longFrames),
    [`${prefix}after.longTask.count`]: entries.after.longTasks.length,
    [`${prefix}after.longTask.maxMs`]: longest(entries.after.longTasks),
    [`${prefix}after.longFrame.count`]: entries.after.longFrames.length,
    [`${prefix}after.longFrame.maxMs`]: longest(entries.after.longFrames),
  };
}

function busyNumbers(busy: Busy, prefix = ''): Metrics {
  return {
    [`${prefix}busy.taskMs`]: busy.taskMs,
    [`${prefix}busy.layoutMs`]: busy.layoutMs,
    [`${prefix}busy.styleMs`]: busy.styleMs,
  };
}

/** The numbers of an event stretch: events, listener time, time to the end, DOM change callbacks, busy time, tails. */
function burstNumbers(probe: ProbeData, entries: Entries, busy: Busy, prefix = ''): Metrics {
  const first = entries.events[0]?.at;
  if (first === undefined || probe.completeAt === null) throw new Error(`${prefix}burst: no event, or no end`);
  return {
    [`${prefix}events.count`]: entries.events.length,
    [`${prefix}events.syncMs`]: entries.events.reduce((sum, e) => sum + e.syncMs, 0),
    [`${prefix}completeMs`]: probe.completeAt - first,
    [`${prefix}mutation.callbacks`]: probe.mutationCallbacks,
    [`${prefix}listQueries`]: probe.listQueries,
    [`${prefix}after.events`]: entries.after.events,
    ...busyNumbers(busy, prefix),
    ...tails(entries, prefix),
  };
}

/**
 * One timed stretch on an open page: resets the probe (the start of its boundary), arms the goal, starts the busy meter
 * (and a profile when this is a profiled run), lets `act` make the events from the test process, waits for the page to
 * show the goal (the end of the boundary; a stretch without a goal is ended by the caller's `act` finishing), and reads
 * the busy meter at once. Only then is the profile stopped, the page drained and the page's numbers read.
 */
async function stretch(
  ctx: CaseContext,
  measured: Measured,
  options: {
    goal: PageGoal | null;
    act: () => Promise<void>;
    tracking?: Tracking;
    deadlineMs?: number;
    profileName: string;
    /** Runs right after the busy meter was read, before the drain: what must stop the page changing (a held drag's scroll). */
    afterRead?: () => Promise<void>;
  },
): Promise<{ busy: Busy; probe: ProbeData; entries: Entries }> {
  const { page, busy } = measured;
  await resetProbe(page, options.tracking ?? null);
  if (options.goal) await armInPage(page, options.goal, options.deadlineMs);
  await busy.restart();
  const profile = ctx.profileTo ? await startProfile(page) : undefined;
  await options.act();
  if (options.goal) await finishInPage(page);
  else await endStretchInPage(page);
  const used = await busy.read();
  await options.afterRead?.();
  if (profile && ctx.profileTo) await profile.stop(`${ctx.profileTo}-${options.profileName}`);
  await waitInPage(page, { kind: 'quiet', ms: 500 });
  const probe = await readProbe(page);
  return { busy: used, probe, entries: splitAtBoundary(probe) };
}

/** Opening a page: from the start of the navigation to the first list that is exactly right, and to the next frame. */
const open: BenchCase = {
  name: 'open',
  primary: 'rowsMs',
  async run(ctx) {
    const measured = await openMeasured(ctx, true);
    const { page, busy, profile } = measured;
    await waitInPage(page, { kind: 'frame' });
    const used = await busy.read();
    if (profile && ctx.profileTo) await profile.stop(`${ctx.profileTo}-open`);
    await waitInPage(page, { kind: 'quiet', ms: 300 });
    const probe = await readProbe(page);
    await finish(ctx, page, 'open');
    if (probe.rowsAt === null || probe.frameAt === null) throw new Error('open: the page never showed the right list');
    return {
      rowsMs: probe.rowsAt,
      frameMs: probe.frameAt,
      listQueries: probe.listQueries,
      ...busyNumbers(used),
      ...tails(splitAtBoundary(probe)),
    };
  },
};

/** An idle page with the list open: nothing happens for one second. The floor under every other number. */
const idle: BenchCase = {
  name: 'idle',
  primary: 'busy.taskMs',
  async run(ctx) {
    const measured = await openMeasured(ctx);
    await waitInPage(measured.page, { kind: 'quiet', ms: 500 });
    const { busy, probe, entries } = await stretch(ctx, measured, {
      goal: null,
      act: () => pause(1000),
      profileName: 'idle',
    });
    await finish(ctx, measured.page, 'idle');
    if (entries.events.length > 0) throw new Error(`idle: ${entries.events.length} tab events on an idle window`);
    return {
      'events.count': entries.events.length,
      'mutation.callbacks': probe.mutationCallbacks,
      ...busyNumbers(busy),
      ...tails(entries),
    };
  },
};

/** Reload runs whose time to the end is over this belong to Chrome's slow group (see `reload`). */
const SLOW_RELOAD_MS = 1500;

/**
 * 100 loaded tabs reload at once, from the test process: each sends several `onUpdated`. A target is done when its last
 * `complete` event carries the title of a new load (same text, a well-formed different token) and its row shows exactly
 * that title; after the drain every row is compared with a fresh read of Chrome.
 *
 * At 1,000 tabs Chrome delivers the events of some runs about a second late (a second, slow group of runs; Astra's
 * re-check, notes/2026-12-11-M5-step1-recheck-report.md). That is Chrome's delay, not TabList's, and it is not reduced
 * here: each run reports `slowGroup` (1 when it took over `SLOW_RELOAD_MS`; the threshold is the widest gap between the two
 * groups of the saved 45 runs at 1,000 tabs: 1,491 to 1,797 ms). The time from the dispatch to the first listener call
 * is not reported: the dispatch is stamped in the test process and the listener in the page, two clocks.
 */
const reload: BenchCase = {
  name: 'reload',
  primary: 'busy.taskMs',
  async run(ctx) {
    const measured = await openMeasured(ctx);
    await waitInPage(measured.page, { kind: 'quiet', ms: 500 });
    const before = await ctx.s.run(async (ids) => {
      const tabs = await Promise.all(ids.map((id) => chrome.tabs.get(id)));
      return tabs.map((t) => ({ id: t.id as number, url: t.url ?? '', title: t.title ?? '', status: t.status }));
    }, ctx.seeded.loadedIds);
    if (before.some((t) => t.status !== 'complete'))
      throw new Error('reload: a target tab is still loading before the run');
    const badBefore = before.filter((t) => !LOAD_TOKEN.test(t.title));
    if (badBefore.length > 0)
      throw new Error(
        `reload: ${badBefore.length} titles before the run have no load token, e.g. "${badBefore[0]?.title}"`,
      );
    const targets: [number, string][] = before.map((t) => [t.id, t.title]);
    const tabs = await ctx.drive.attach(before.map((t) => t.url));
    let result: Awaited<ReturnType<typeof stretch>>;
    try {
      result = await stretch(ctx, measured, {
        goal: { kind: 'reload', targets },
        act: () => ctx.drive.reload(tabs),
        profileName: 'reload',
      });
    } finally {
      await tabs.detach();
    }
    await verifyReload(ctx, measured.page, targets, result.probe);
    await finish(ctx, measured.page, 'reload');
    const numbers = burstNumbers(result.probe, result.entries, result.busy);
    return {
      ...numbers,
      slowGroup: (numbers['completeMs'] as number) > SLOW_RELOAD_MS ? 1 : 0,
    };
  },
};

/**
 * After the drain: a fresh read of every target in Chrome has the title the page was given in the last `complete` event,
 * a well-formed new token on the same text, and the row of every target shows exactly that title.
 */
async function verifyReload(
  ctx: CaseContext,
  page: Page,
  targets: [number, string][],
  probe: ProbeData,
): Promise<void> {
  const [chrome_, rows] = await Promise.all([
    ctx.s.run(async (ids) => {
      const got = await Promise.all(ids.map((id) => chrome.tabs.get(id)));
      return got.map((t) => [t.id as number, t.status as string, t.title ?? ''] as const);
    }, ctx.seeded.loadedIds),
    page.$$eval('#tabs-container .data-container', (all) =>
      all.map(
        (r) => [r.getAttribute('data-tab-id'), r.querySelector('.text-container-title')?.textContent ?? ''] as const,
      ),
    ),
  ]);
  const rowTitle = new Map(rows.map(([id, title]) => [id, title]));
  const problems: string[] = [];
  for (const [i, [id, status, title]] of chrome_.entries()) {
    const old = LOAD_TOKEN.exec(targets[i]?.[1] ?? '');
    const now = LOAD_TOKEN.exec(title);
    if (id !== targets[i]?.[0]) problems.push(`target ${i} is tab ${id}`);
    else if (status !== 'complete') problems.push(`tab ${id} is ${status} in Chrome`);
    else if (!old || !now || old[1] !== now[1] || old[2] === now[2])
      problems.push(`tab ${id}: "${targets[i]?.[1]}" -> "${title}" is not a new load`);
    else if (probe.finalTitles[String(id)] !== title)
      problems.push(`tab ${id}: the last event said "${probe.finalTitles[String(id)]}", Chrome says "${title}"`);
    else if (rowTitle.get(String(id)) !== title)
      problems.push(`tab ${id}: the row shows "${rowTitle.get(String(id))}", Chrome says "${title}"`);
  }
  if (problems.length > 0)
    throw new Error(
      `reload: ${problems.length} of ${chrome_.length} tabs differ; first: ${problems.slice(0, 3).join('; ')}`,
    );
}

let burstCounter = 0;
const BURST = 50;

/** 50 tabs are created at once, then closed at once, from the test process. Each phase ends when the list shows it. */
const createClose: BenchCase = {
  name: 'createClose',
  primary: 'create.busy.taskMs',
  async run(ctx) {
    const measured = await openMeasured(ctx);
    await waitInPage(measured.page, { kind: 'quiet', ms: 500 });
    const run = burstCounter++;
    const head = (i: number) => `<link rel="icon" href="${FAVICONS[i % FAVICONS.length]}">`;
    const urls = await Promise.all(
      Array.from({ length: BURST }, (_, i) => pageUrl(ctx.s, `burst ${run} ${i}`, head(i))),
    );
    let targetIds: string[] = [];
    const created = await stretch(ctx, measured, {
      goal: { kind: 'create', count: BURST },
      act: async () => {
        targetIds = await ctx.drive.create(urls);
      },
      profileName: 'create',
    });
    await verifyList(ctx, measured.page, 'createClose, after create');
    const ids = await ctx.s.run(async (urls) => {
      const tabs = await chrome.tabs.query({ currentWindow: true });
      return urls.map((u) => tabs.find((t) => t.url === u)?.id as number);
    }, urls);
    if (ids.some((id) => id === undefined)) throw new Error('createClose: a created tab is not in Chrome');
    const closed = await stretch(ctx, measured, {
      goal: { kind: 'close', ids },
      act: () => ctx.drive.close(targetIds),
      profileName: 'close',
    });
    await finish(ctx, measured.page, 'createClose, after close');
    return {
      ...burstNumbers(created.probe, created.entries, created.busy, 'create.'),
      ...burstNumbers(closed.probe, closed.entries, closed.busy, 'close.'),
    };
  },
};

/** The drag moves a row down the visible list and back: 6 px every 16 ms, on a fixed schedule. */
const STEP_PX = 6;
const STEP_MS = 16;
/** The events of the pointer's moves, the ones the handler time is summed over, and the ones a run must have seen. */
const MOVE_TYPES = ['drag', 'dragenter', 'dragover', 'dragleave'];
const REQUIRED_TYPES = ['dragstart', ...MOVE_TYPES];
/** The row the drag takes, its index among the seeded tabs: the first that is not pinned. The first group starts 3 tabs below it. */
const DRAG_SOURCE = 2;

/**
 * Checks the placeholder's path against the list: outward (pointer going down) it passes rows in order, enters a group,
 * and gets within three rows of where the pointer went (`reachRows`, the pointer's travel divided by the height of a row);
 * inward it comes back to within two rows of the source. Throws otherwise.
 */
function verifyPlaceholderPath(what: string, probe: ProbeData, sourceIndex: number, reachRows: number): number {
  const path = probe.placeholder;
  if (path.length === 0) throw new Error(`${what}: the drop placeholder never appeared`);
  const peak = path.reduce((best, p, i) => (p.y > (path[best] as (typeof path)[number]).y ? i : best), 0);
  const outward = path.slice(0, peak + 1);
  const inward = path.slice(peak);
  const rises = outward.every((p, i) => i === 0 || p.index >= (outward[i - 1] as (typeof path)[number]).index - 1);
  const falls = inward.every((p, i) => i === 0 || p.index <= (inward[i - 1] as (typeof path)[number]).index + 1);
  const farthest = Math.max(...outward.map((p) => p.index));
  const end = (inward.at(-1) as (typeof path)[number]).index;
  if (!rises || !falls) throw new Error(`${what}: the placeholder did not move in the direction of the pointer`);
  if (farthest < sourceIndex + Math.max(2, reachRows - 3))
    throw new Error(
      `${what}: the placeholder got ${farthest - sourceIndex} rows below the source, the pointer went ${reachRows} rows`,
    );
  if (!outward.some((p) => p.inGroup)) throw new Error(`${what}: the placeholder never entered a group`);
  if (end > sourceIndex + 2)
    throw new Error(`${what}: the placeholder ended ${end - sourceIndex} rows below the source`);
  return new Set(path.map((p) => `${p.index}/${p.inGroup}`)).size;
}

/** The window's tabs as Chrome has them: id, position and group, in order. */
function tabStates(s: Session): Promise<string[]> {
  return s.run(async () =>
    (await chrome.tabs.query({ currentWindow: true }))
      .sort((a, b) => a.index - b.index)
      .map((t) => `${t.id}@${t.index}/group ${t.groupId}`),
  );
}

/** Throws when a drag event did not reach the end of the page (something stopped it), which makes the run invalid. */
function assertDragEventsReached(what: string, drags: ProbeData['drags']): void {
  const incomplete = drags.filter((d) => !d.complete);
  if (incomplete.length === 0) return;
  const types = [...new Set(incomplete.map((d) => d.type))].join(', ');
  throw new Error(
    `${what}: ${incomplete.length} of ${drags.length} drag events did not reach the end of the page (${types}); the run is invalid`,
  );
}

/**
 * A real mouse drag of one row by its handle on the page `measured`: 20 px to start the drag, then down through ungrouped
 * rows and a group and back, dropped at the start. The way down is at most 700 px and shorter when the window is not tall
 * enough: the pointer stays 40 px from its bottom edge (`steps` below), so the run measures what the viewport allows. A run is invalid (it throws) when any drag event of the stretch did not reach the end of the page, when a kind of event
 * the drag must produce never came, when the placeholder's path is wrong, or when the tabs are not where they were.
 */
async function mouseDrag(ctx: CaseContext, what: string, measured: Measured): Promise<Metrics> {
  const { page } = measured;
  await waitInPage(page, { kind: 'quiet', ms: 500 });
  const sourceId = ctx.seeded.tabIds[DRAG_SOURCE] as number;
  const row = `.data-container[data-tab-id="${sourceId}"]`;
  await page.hover(row);
  const box = await (await page.$(`${row} .drag-handle`))?.boundingBox();
  if (!box) throw new Error(`${what}: the drag handle has no box`);
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  const viewport = await page.evaluate(() => window.innerHeight);
  const steps = Math.floor((Math.min(720, viewport - 40 - y) - 20) / STEP_PX);
  // Planned pointer heights: 20 px to start the drag (see tests/browser/dragDrop.test.ts, `startDrag`), down, back.
  const heights = [
    ...Array.from({ length: steps }, (_, i) => y + 20 + (i + 1) * STEP_PX),
    ...Array.from({ length: steps + 3 }, (_, i) => y + 20 + (steps - 1 - i) * STEP_PX),
  ];
  await page.mouse.move(x, y);
  const order = await tabIdsInOrder(ctx.s);
  const tabsBefore = await tabStates(ctx.s);
  // The height of one row: from the top of the source row to the top of the row after it.
  const pitch = await page.evaluate((sel) => {
    const source = document.querySelector(sel) as HTMLElement;
    const next = source.nextElementSibling as HTMLElement | null;
    return next
      ? next.getBoundingClientRect().top - source.getBoundingClientRect().top
      : source.getBoundingClientRect().height;
  }, row);
  let sentOverMs = 0;
  const result = await stretch(ctx, measured, {
    goal: null,
    tracking: 'drag',
    profileName: what, // `dragBigGroup` shares this driver: its own name, or its profile replaces the one of `drag`
    act: async () => {
      await page.mouse.down();
      await page.mouse.move(x, y + 20, { steps: 20 });
      await waitInPage(page, { kind: 'dragging', id: sourceId });
      // A fixed schedule: move i is sent at start + i * STEP_MS whatever the page is doing, so a slow handler cannot
      // lower the rate of the input. The sends are collected and awaited at the end.
      const start = performance.now();
      const sends: Promise<void>[] = [];
      for (const [i, height] of heights.entries()) {
        const wait = start + i * STEP_MS - performance.now();
        if (wait > 0) await pause(wait);
        sends.push(page.mouse.move(x, height));
      }
      sentOverMs = performance.now() - start;
      await Promise.all(sends);
    },
  });
  await page.mouse.up();
  await waitInPage(page, { kind: 'quiet', ms: 300 });
  const drags = result.probe.drags;
  assertDragEventsReached(what, drags);
  const missing = REQUIRED_TYPES.filter((type) => !drags.some((d) => d.type === type));
  if (missing.length > 0) throw new Error(`${what}: no ${missing.join(', ')} event came; the run is invalid`);
  const positions = verifyPlaceholderPath(
    what,
    result.probe,
    order.indexOf(sourceId),
    Math.floor((steps * STEP_PX) / pitch),
  );
  const tabsAfter = await tabStates(ctx.s);
  if (tabsAfter.join() !== tabsBefore.join()) {
    const moved = tabsAfter.filter((t, i) => t !== tabsBefore[i]);
    throw new Error(
      `${what}: the drop left ${moved.length} tabs in another position or group, e.g. ${moved[0]} (was ${tabsBefore[tabsAfter.indexOf(moved[0] as string)]})`,
    );
  }
  await finish(ctx, page, what);

  const byType = (type: string) => drags.filter((d) => d.type === type);
  const moves = drags.filter((d) => MOVE_TYPES.includes(d.type)).map((d) => d.ms);
  const total = moves.reduce((sum, m) => sum + m, 0);
  const firstAt = drags[0]?.at ?? 0;
  const perType: Metrics = {};
  for (const type of MOVE_TYPES) {
    perType[`drag.${type}.count`] = byType(type).length;
    perType[`drag.${type}.totalMs`] = byType(type).reduce((sum, d) => sum + d.ms, 0);
  }
  return {
    'drag.requestedMoves': heights.length,
    'drag.sentOverMs': sentOverMs,
    'drag.deliveredMs': (drags.at(-1)?.at ?? firstAt) - firstAt,
    ...perType,
    'drag.positions': positions,
    'drag.handlerTotalMs': total,
    'drag.handlerMsPerEvent': total / moves.length,
    'drag.handlerP95Ms': [...moves].sort((a, b) => a - b)[Math.floor(moves.length * 0.95)] as number,
    'drag.handlerMaxMs': Math.max(...moves),
    'dragstart.ms': byType('dragstart')[0]?.ms ?? 0,
    ...busyNumbers(result.busy),
    ...tails(result.entries),
  };
}

/** A mouse drag over the seeded window. */
const drag: BenchCase = {
  name: 'drag',
  primary: 'drag.handlerMsPerEvent',
  async run(ctx) {
    return mouseDrag(ctx, 'drag', await openMeasured(ctx));
  },
};

/** Two animation frames and the glides the last change started: the page is at rest, as a person would see it. */
async function atRest(page: Page): Promise<void> {
  await page.evaluate(
    () => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))),
  );
  await waitForGlides(page);
}

/**
 * Presses the source row's drag handle and starts the drag (20 px, like `mouseDrag`), on a page that is quiet.
 * @returns The pointer's x and height now.
 */
async function beginDrag(measured: Measured, sourceId: number, what: string): Promise<{ x: number; y: number }> {
  const { page } = measured;
  await waitInPage(page, { kind: 'quiet', ms: 500 });
  const row = `.data-container[data-tab-id="${sourceId}"]`;
  await page.hover(row);
  const box = await (await page.$(`${row} .drag-handle`))?.boundingBox();
  if (!box) throw new Error(`${what}: the drag handle has no box`);
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x, y + 20, { steps: 20 });
  await waitInPage(page, { kind: 'dragging', id: sourceId });
  return { x, y: y + 20 };
}

/**
 * Moves the pointer to height `y` and leaves it there, button down. A last move to `y` comes after one past it, so the
 * `dragover` that carries the position is at `y` (the probe records it); `settle` also waits for that event and for the
 * page to be at rest, which a pointer in the edge of the window cannot do (Chrome scrolls the page from there).
 */
async function holdPointerAt(page: Page, x: number, y: number, settle: boolean): Promise<void> {
  await page.mouse.move(x, y, { steps: 20 });
  await page.mouse.move(x + 1, y);
  await page.mouse.move(x, y);
  if (!settle) return;
  await waitUntil(
    page,
    (y) =>
      (window as unknown as { __bench: { data: ProbeData } }).__bench.data.drags.some(
        (d) => d.type === 'dragover' && d.y === y,
      ),
    y,
  );
  await atRest(page);
}

/**
 * The end of a drag whose pointer rests at `pointerY`: the placeholder is where the layout puts it for that pointer,
 * then the button goes up and Chrome has the tabs exactly where a drop at that place puts them (and nowhere else), then
 * the dragged tab goes back. Throws otherwise.
 * @returns How far the placeholder was from the pointer, in px.
 */
async function dropAndRestore(
  ctx: CaseContext,
  page: Page,
  what: string,
  sourceId: number,
  pointerY: number,
  before: WindowTab[],
): Promise<number> {
  await atRest(page);
  const place = await readPlace(page, sourceId, pointerY);
  assertPlaceUnderPointer(what, place);
  const expected = expectedAfterDrop(before, sourceId, place);
  await page.mouse.up();
  await expectWindow(ctx.s, `${what}, after the drop`, expected);
  await waitForList(ctx, page);
  await restoreWindow(ctx.s, what, before, sourceId);
  await waitForList(ctx, page);
  await finish(ctx, page, what);
  return place.awayPx;
}

/** How long the pointer is held in the bottom edge, and how far from the window's edge it is. */
const HOLD_MS = 2000;
const EDGE_PX = 8;
/** The fewest px the page must have scrolled over the hold, or Chrome did not autoscroll and the run is invalid. */
const MIN_SCROLL_PX = 500;

/**
 * A drag with the pointer held still in the bottom edge of the window: Chrome scrolls the page by itself, with no
 * pointer move and no `dragover` for it, and the page has to keep the drop placeholder with the pointer (the frame
 * loop and the scroll listener do that work). Measured over a fixed hold of `HOLD_MS`: the page's busy time, its long
 * tasks and frames, and how far it scrolled. Then the scroll is stopped (`overflow: hidden` on the root: the scrolled
 * position stays) and the run is invalid unless the page did scroll, the placeholder is the place under the pointer by
 * the layout, and a drop there leaves the tabs as the placeholder says. The dragged tab is put back afterwards.
 */
const dragHeld: BenchCase = {
  name: 'dragHeld',
  primary: 'busy.taskMs',
  async run(ctx) {
    const what = 'dragHeld';
    const baseline = await windowTabs(ctx.s);
    const measured = await openMeasured(ctx);
    const { page } = measured;
    const sourceId = ctx.seeded.tabIds[DRAG_SOURCE] as number;
    const { x } = await beginDrag(measured, sourceId, what);
    const before = await windowTabs(ctx.s); // with the page's own tab, which `finish` closes
    const edgeY = (await page.evaluate(() => window.innerHeight)) - EDGE_PX;
    await holdPointerAt(page, x, edgeY, false);
    let from = 0;
    let to = 0;
    const result = await stretch(ctx, measured, {
      goal: null,
      profileName: 'dragHeld',
      act: async () => {
        from = await page.evaluate(() => window.scrollY);
        await pause(HOLD_MS);
        to = await page.evaluate(() => window.scrollY);
      },
      // The scroll must stop before the drain: while the page scrolls the placeholder keeps moving and it is never quiet.
      afterRead: async () => {
        await page.evaluate(() => void (document.documentElement.style.overflow = 'hidden'));
        await waitUntil(
          page,
          () =>
            new Promise<boolean>((done) => {
              const at = window.scrollY;
              setTimeout(() => done(window.scrollY === at), 200);
            }),
        );
      },
    });
    const scrolled = to - from;
    if (scrolled < MIN_SCROLL_PX)
      throw new Error(
        `${what}: the page scrolled ${scrolled} px in ${HOLD_MS} ms; Chrome did not autoscroll, the run is invalid`,
      );
    const away = await dropAndRestore(ctx, page, what, sourceId, edgeY, before);
    await expectWindow(ctx.s, `${what}, after the page closed`, baseline);
    return {
      'held.scrolledPx': scrolled,
      'held.busyMsPer1000Px': result.busy.taskMs / (scrolled / 1000),
      'held.placeAwayPx': away,
      'held.dragEvents': result.probe.drags.length,
      ...busyNumbers(result.busy),
      ...tails(result.entries),
    };
  },
};

/** Tabs closed above a held pointer. */
const CLOSED = 4;
/** How far below the dragged row's first position the pointer is held, and how far from the window's bottom it stays at most (out of the autoscroll edge). */
const HELD_BELOW_PX = 40;
const HELD_ABOVE_BOTTOM_PX = 100;

/**
 * A drag with the pointer held still over the list while tabs above it close (made for the case, in front of the dragged
 * tab, and closed from the test process like the create and close case): the rows move under the pointer and the page has
 * to move the placeholder to the place that is under it now. Measured from the closing until
 * the page has shown the rows gone and is quiet: the page's busy time, long tasks and frames. The run is invalid unless
 * the closed rows are gone, the window is the seeded window again, the placeholder is the place under the pointer by
 * the layout, and a drop there leaves the tabs as the placeholder says. The dragged tab is put back afterwards.
 */
const dragClose: BenchCase = {
  name: 'dragClose',
  primary: 'busy.taskMs',
  async run(ctx) {
    const what = 'dragClose';
    const baseline = await windowTabs(ctx.s);
    const sourceId = ctx.seeded.tabIds[DRAG_SOURCE] as number;
    const sourceAt = (baseline.find((t) => t.id === sourceId) as WindowTab).index;
    const run = burstCounter++;
    const urls = await Promise.all(
      Array.from({ length: CLOSED }, (_, i) =>
        pageUrl(ctx.s, `drag close ${run} ${i}`, `<link rel="icon" href="${FAVICONS[i % FAVICONS.length]}">`),
      ),
    );
    const targetIds = await ctx.drive.create(urls);
    // The tabs have Chrome ids once their pages are complete; they are moved in front of the dragged tab.
    await waitUntil(
      ctx.s.driver,
      async (urls: string[]) => {
        const tabs = await chrome.tabs.query({ currentWindow: true });
        return urls.every((u) => tabs.some((t) => t.url === u && t.status === 'complete'));
      },
      urls,
    );
    const ids = await ctx.s.run(
      async (urls, index) => {
        const tabs = await chrome.tabs.query({ currentWindow: true });
        const found = urls.map((u) => tabs.find((t) => t.url === u)?.id as number);
        await chrome.tabs.move(found, { index });
        return found;
      },
      urls,
      sourceAt,
    );
    const placed = await windowTabs(ctx.s);
    const movedAt = (placed.find((t) => t.id === sourceId) as WindowTab).index;
    if (
      movedAt !== sourceAt + CLOSED ||
      placed.filter((t) => ids.includes(t.id) && t.index < movedAt).length !== CLOSED
    )
      throw new Error(`${what}: the tabs to close are not in front of the dragged tab`);

    const measured = await openMeasured(ctx);
    const { page } = measured;
    const withPage = await windowTabs(ctx.s);
    const { x, y } = await beginDrag(measured, sourceId, what);
    const pointerY = Math.min(
      y + HELD_BELOW_PX,
      (await page.evaluate(() => window.innerHeight)) - HELD_ABOVE_BOTTOM_PX,
    );
    await holdPointerAt(page, x, pointerY, true);
    const scrollBefore = await page.evaluate(() => window.scrollY);
    const result = await stretch(ctx, measured, {
      goal: null,
      profileName: 'dragClose',
      act: async () => {
        await armInPage(page, { kind: 'close', ids });
        await ctx.drive.close(targetIds);
        await finishInPage(page);
        await waitInPage(page, { kind: 'quiet', ms: 400 });
      },
    });
    const scrollAfter = await page.evaluate(() => window.scrollY);
    if (scrollAfter !== scrollBefore)
      throw new Error(
        `${what}: the page scrolled from ${scrollBefore} to ${scrollAfter}; the pointer was not at rest, the run is invalid`,
      );
    const rest = withPage.filter((t) => !ids.includes(t.id)).map((t, index) => ({ ...t, index }));
    await expectWindow(ctx.s, `${what}, after the tabs closed`, rest);
    const away = await dropAndRestore(ctx, page, what, sourceId, pointerY, rest);
    await expectWindow(ctx.s, `${what}, after the page closed`, baseline);
    return {
      'close.placeAwayPx': away,
      'close.events': result.entries.events.length,
      'close.dragEvents': result.probe.drags.length,
      ...busyNumbers(result.busy),
      ...tails(result.entries),
    };
  },
};

/** Tabs in the one open group of `dragBigGroup`. */
const BIG_GROUP = 300;

/**
 * Makes one open group of `BIG_GROUP` new tabs just above the first group of the seeded window, runs `body`, and takes
 * the group apart by closing its tabs; the window must then be exactly what it was (order, positions, groups), or the
 * run fails: the cases that follow see the window they always saw.
 */
async function withBigGroup<T>(ctx: CaseContext, what: string, body: (group: number) => Promise<T>): Promise<T> {
  const baseline = await windowTabs(ctx.s);
  const firstGrouped = baseline.find((t) => t.groupId !== -1) as WindowTab;
  const run = burstCounter++;
  const urls = await Promise.all(
    Array.from({ length: BIG_GROUP }, (_, i) =>
      pageUrl(ctx.s, `big group ${run} ${i}`, `<link rel="icon" href="${FAVICONS[i % FAVICONS.length]}">`),
    ),
  );
  // All at the same position: each new tab goes in front of the earlier ones, so the block stays together.
  const ids = await ctx.s.run(
    (urls, index) =>
      Promise.all(urls.map(async (url) => (await chrome.tabs.create({ url, active: false, index })).id as number)),
    urls,
    firstGrouped.index,
  );
  let result: T;
  try {
    await waitUntil(
      ctx.s.driver,
      async (ids: number[]) => {
        const tabs = await Promise.all(ids.map((id) => chrome.tabs.get(id)));
        return tabs.every((t) => t.status === 'complete');
      },
      ids,
    );
    await ctx.s.run(async (ids) => {
      await Promise.all(ids.map((id) => chrome.tabs.discard(id)));
    }, ids);
    const group = await seedGroup(ctx.s, ids, 'Big group', 'blue', false);
    const members = (await windowTabs(ctx.s)).filter((t) => t.groupId === group);
    const first = members[0]?.index ?? -1;
    if (members.length !== BIG_GROUP || members.at(-1)?.index !== first + BIG_GROUP - 1 || first !== firstGrouped.index)
      throw new Error(`${what}: the big group is not ${BIG_GROUP} tabs together above the first group`);
    result = await body(group);
  } catch (err) {
    // The run already failed: close the tabs, keep the first error, and say if closing failed too.
    await removeTabs(ctx, ids).catch((closing: unknown) =>
      console.error(`${what}: closing the big group failed`, closing),
    );
    throw err;
  }
  await removeTabs(ctx, ids);
  await expectWindow(ctx.s, `${what}, after the big group was taken apart`, baseline);
  return result;
}

/** Tabs closed by one `chrome.tabs.remove` call: one call for hundreds of tabs ran past the 20 s protocol timeout under load. */
const REMOVE_BATCH = 25;

/**
 * Closes tabs, `REMOVE_BATCH` at a time, one protocol call for each, so that no call waits for Chrome long enough to hit
 * the protocol timeout; a caller that needs the window as it was polls for it (`expectWindow`, with a deadline).
 * https://developer.chrome.com/docs/extensions/reference/api/tabs#method-remove
 */
async function removeTabs(ctx: CaseContext, ids: number[]): Promise<void> {
  for (let from = 0; from < ids.length; from += REMOVE_BATCH) {
    await ctx.s.run(
      async (batch) => {
        await chrome.tabs.remove(batch);
      },
      ids.slice(from, from + REMOVE_BATCH),
    );
  }
}

/**
 * The drag of `drag` (down at most 700 px, as far as the viewport allows, and back, dropped at the start), over a window that also has one open group of 300
 * tabs in front of the seeded groups: the pointer crosses its header and runs through its rows, so every per-pointer
 * cost that grows with the length of an open group shows. The run is invalid on the checks of `drag`, and when the
 * group is not 300 rows in the list; the window is checked to be the seeded window again after the group is gone.
 */
const dragBigGroup: BenchCase = {
  name: 'dragBigGroup',
  primary: 'busy.taskMs',
  async run(ctx) {
    const what = 'dragBigGroup';
    return withBigGroup(ctx, what, async (group) => {
      const measured = await openMeasured(ctx);
      await waitInPage(measured.page, { kind: 'quiet', ms: 500 }); // the box of a new group grows into place (a CSS transition)
      // Open: the group's box is as tall as its rows (a folded group's box has the height of its header).
      const shown = await measured.page.$eval(`.tab-group-container[data-group-id="${group}"]`, (box) => ({
        rows: box.querySelectorAll('.data-container[data-tab-id]').length,
        rowHeight: box.querySelector('.data-container[data-tab-id]')?.getBoundingClientRect().height ?? 0,
        height: box.getBoundingClientRect().height,
      }));
      if (shown.rows !== BIG_GROUP || !(shown.rowHeight > 0) || shown.height < BIG_GROUP * shown.rowHeight)
        throw new Error(
          `${what}: the list shows ${shown.rows} rows in a box ${Math.round(shown.height)} px tall (rows ${Math.round(shown.rowHeight)} px) for the big group: it is not ${BIG_GROUP} rows, open`,
        );
      return mouseDrag(ctx, what, measured);
    });
  },
};

/** Tabs with web addresses that change their favicon. */
const WEB_TABS = 50;
/** Tabs sent to another site in the check for a navigation. */
const NAVIGATED = 5;

/** Web tabs of the session, created once: loaded, with an ordinary `http://` address on the local server. */
async function webTabs(ctx: CaseContext): Promise<{ ids: number[]; urls: string[] }> {
  const known = ctx.memory.get('webTabs') as { ids: number[]; urls: string[] } | undefined;
  if (known) return known;
  const urls = Array.from({ length: WEB_TABS }, (_, n) => ctx.server.pageUrl(n));
  const ids = await ctx.s.run(
    async (urls) =>
      Promise.all(urls.map(async (url) => (await chrome.tabs.create({ url, active: false })).id as number)),
    urls,
  );
  await ctx.s.run(async (ids) => {
    // Polled from the driver page, outside any timed stretch.
    for (let i = 0; i < 300; i++) {
      const tabs = await Promise.all(ids.map((id) => chrome.tabs.get(id)));
      if (tabs.every((t) => t.status === 'complete' && t.favIconUrl)) return;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error('the web tabs did not finish loading with an icon');
  }, ids);
  const made = { ids, urls };
  ctx.memory.set('webTabs', made);
  return made;
}

/**
 * What the user sees: the centre pixel of each row's decoded image (`decode()`, drawn on a canvas of the extension's own
 * origin, so it is not tainted) against the colour the server encoded for a site and a version. Throws, naming how many
 * rows show the wanted version, the one before, another colour or no image.
 * https://developer.mozilla.org/en-US/docs/Web/API/HTMLImageElement/decode
 */
async function expectIcons(
  page: Page,
  rows: { id: number; wanted: [number, number, number]; previous: [number, number, number] }[],
  what: string,
  version: number,
): Promise<void> {
  const seen = await rowIconPixels(
    page,
    rows.map((r) => r.id),
  );
  const same = (pixel: number[] | null, color: number[]): boolean =>
    pixel !== null && color.every((c, i) => pixel[i] === c) && pixel[3] === 255;
  const wanted = seen.filter((p, i) => same(p, (rows[i] as (typeof rows)[number]).wanted)).length;
  const previous = seen.filter((p, i) => same(p, (rows[i] as (typeof rows)[number]).previous)).length;
  const broken = seen.filter((p) => p === null).length;
  if (wanted !== rows.length)
    throw new Error(
      `favicon: ${what}: ${wanted} of ${rows.length} rows show icon version ${version}; ${previous} show version ${version - 1}, ${rows.length - wanted - previous - broken} another colour, ${broken} no image`,
    );
}

/** The counts of the page's requests for the extension's favicon endpoint (for the sites of the local server). */
interface IconRequestCounts {
  started: number;
  finished: number;
  cancelled: number;
}

/** A request for the extension's `_favicon` endpoint for a page of the local server: its page and whether it has no `t` parameter. */
interface IconRequest {
  page: string;
  plain: boolean;
}

/**
 * The one matcher for the extension's icon requests: the origin is this extension's, the path is `/_favicon/`, and the
 * parameters are read by name, in any order. Returns null for any other request, and for a page that is not of the local server.
 */
function parseIconRequest(url: string, extensionId: string): IconRequest | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  // `URL.origin` is "null" for a `chrome-extension:` address, so the scheme and the host (the extension id) are compared.
  if (parsed.protocol !== 'chrome-extension:' || parsed.host !== extensionId || parsed.pathname !== '/_favicon/')
    return null;
  const page = parsed.searchParams.get('pageUrl');
  if (page === null || !page.startsWith('http://127.0.0.1')) return null;
  return { page, plain: !parsed.searchParams.has('t') };
}

/**
 * Follows the page's own requests for the extension's `_favicon` endpoint, for the sites of the local server, from the
 * moment it is attached (before the page loads, so the opening is included) until `stop()`. `counts()` covers only the
 * time since `startCounting()`, which the published numbers use. `cancelled()` lists every cancelled request since the
 * start that nothing explains, so a check made after any phase sees a cancellation of an earlier one. While a
 * navigation leg is open (`navigating(pages)`, `navigating(null)` closes it) a plain request (no `t`) for one of its
 * destination `pages` that is cancelled is explained instead: `explained()` lists those, and nothing else is.
 */
function trackIconRequests(
  page: Page,
  ctx: CaseContext,
): {
  counts(): IconRequestCounts;
  startCounting(): void;
  cancelled(): string[];
  explained(): string[];
  navigating(pages: Set<string> | null): void;
  stop(): void;
} {
  const parse = (url: string) => parseIconRequest(url, ctx.s.extensionId);
  const count: IconRequestCounts = { started: 0, finished: 0, cancelled: 0 };
  const cancelled: string[] = [];
  const explained: string[] = [];
  let leg: Set<string> | null = null;
  const started = (r: { url(): string }) => parse(r.url()) && count.started++;
  const finished = (r: { url(): string }) => parse(r.url()) && count.finished++;
  const failed = (r: { url(): string; failure(): { errorText: string } | null }) => {
    const request = parse(r.url());
    if (!request || r.failure()?.errorText !== 'net::ERR_ABORTED') return;
    count.cancelled++;
    (request.plain && leg?.has(request.page) ? explained : cancelled).push(r.url());
  };
  page.on('request', started);
  page.on('requestfinished', finished);
  page.on('requestfailed', failed);
  return {
    counts: () => ({ ...count }),
    startCounting() {
      count.started = count.finished = count.cancelled = 0;
    },
    cancelled: () => [...cancelled],
    explained: () => [...explained],
    navigating(pages) {
      leg = pages;
    },
    stop() {
      page.off('request', started);
      page.off('requestfinished', finished);
      page.off('requestfailed', failed);
    },
  };
}

/** Throws if any request for an extension icon has been cancelled since the page started (`phase` says where the check is). */
function expectNoCancelledIconRequests(requests: { cancelled(): string[] }, phase: string): void {
  const cancelled = requests.cancelled();
  if (cancelled.length > 0)
    throw new Error(
      `favicon: ${cancelled.length} requests for the extension's icons were cancelled ${phase}, first: ${cancelled[0]}`,
    );
}

/**
 * The icon of 50 web tabs changes at once (the page's `<link rel=icon>` points to a new file, from the test process).
 * What it checks is what the user sees: after each of two successive versions, after a change of the titles only, and
 * for five tabs sent to another site, the decoded image of every row has the colour the server made for that site and
 * version (`expectIcons`). What it counts for the timed change: image `src` changes, loads, the page's own requests for
 * the extension's `_favicon` endpoint (started, finished, cancelled) and the files the local server gave out.
 * Since M5 step 3 TabList assigns one address per icon (src/js/lib/Favicons.ts), so an icon change cancels no request
 * (the case fails if one does); the counters are reported. Only the navigation check may see a plain request replaced.
 */
const favicon: BenchCase = {
  name: 'favicon',
  primary: 'busy.taskMs',
  async run(ctx) {
    const { ids, urls } = await webTabs(ctx);
    const last = (ctx.memory.get('iconVersion') as number | undefined) ?? 0;
    const versions = [last + 1, last + 2];
    ctx.memory.set('iconVersion', last + 2);
    let requests!: ReturnType<typeof trackIconRequests>;
    const measured = await openMeasured(ctx, false, (opened) => {
      requests = trackIconRequests(opened, ctx);
    });
    const { page } = measured;
    await waitInPage(page, { kind: 'quiet', ms: 500 });
    expectNoCancelledIconRequests(requests, 'while the page opened');
    requests.startCounting();
    const rowsFor = (n: number, version: number) => ({
      wanted: iconColor(n, version),
      previous: iconColor(n, version - 1),
    });
    const change = (version: number) =>
      ids.map(
        (_, n) => `document.querySelector('link[rel~=icon]').href = ${JSON.stringify(ctx.server.iconPath(n, version))}`,
      );
    const tabs = await ctx.drive.attach(urls);
    const fetchesBefore = ctx.server.iconFetches();
    let result: Awaited<ReturnType<typeof stretch>>;
    let counts = { started: 0, finished: 0, cancelled: 0 };
    let fetches = 0;
    try {
      result = await stretch(ctx, measured, {
        goal: { kind: 'favicon', ids },
        tracking: 'favicon',
        profileName: 'favicon',
        act: () => ctx.drive.evaluate(tabs, change(versions[0] as number)),
      });
      counts = requests.counts();
      fetches = ctx.server.iconFetches() - fetchesBefore;
      const all = (version: number) => ids.map((id, n) => ({ id, ...rowsFor(n, version) }));
      await expectIcons(
        page,
        all(versions[0] as number),
        `after the icon changed to version ${versions[0]}`,
        versions[0] as number,
      );
      expectNoCancelledIconRequests(requests, 'while 50 icons changed');
      await stretch(ctx, measured, {
        goal: { kind: 'favicon', ids },
        tracking: 'favicon',
        profileName: 'faviconAgain', // its own name: under the first stretch's, its profile would replace that one
        act: () => ctx.drive.evaluate(tabs, change(versions[1] as number)),
      });
      await expectIcons(
        page,
        all(versions[1] as number),
        `after the icon changed to version ${versions[1]}`,
        versions[1] as number,
      );
      expectNoCancelledIconRequests(requests, 'while the icons changed to the second version');
      // An unrelated update: only the titles change, and the rows must keep the icon.
      const marker = `review ${versions[1]}`;
      await ctx.drive.evaluate(
        tabs,
        ids.map((_, n) => `document.title = ${JSON.stringify(`Web page ${n} ${marker}`)}`),
      );
      await page.waitForFunction(
        (suffix, count) =>
          [...document.querySelectorAll('.text-container-title')].filter((t) => t.textContent?.endsWith(suffix))
            .length === count,
        { timeout: 15_000 },
        marker,
        ids.length,
      );
      await waitInPage(page, { kind: 'quiet', ms: 500 });
      await expectIcons(page, all(versions[1] as number), 'after an update of the titles only', versions[1] as number);
      expectNoCancelledIconRequests(requests, 'while only the titles changed');
    } finally {
      await tabs.detach();
    }
    const trip = navigationTrip(ctx, ids, urls);
    try {
      await navigatedSites(ctx, page, trip, (pages) => requests.navigating(pages));
      expectNoCancelledIconRequests(requests, 'that no navigation explains');
      // The page's own log must agree. The session's log also holds the pages of the earlier runs, so the addresses the
      // tracker explained in every run so far are kept in the session's memory.
      const explained = (ctx.memory.get('explainedIconRequests') as Set<string> | undefined) ?? new Set<string>();
      for (const url of requests.explained()) explained.add(url);
      ctx.memory.set('explainedIconRequests', explained);
      await finish(ctx, page, 'favicon', (url) => explained.has(url));
      expectNoCancelledIconRequests(requests, 'during the final check');
    } finally {
      requests.stop();
    }
    const favicon = result.probe.favicon;
    const sum = (record: Record<string, number>) => ids.reduce((total, id) => total + (record[String(id)] ?? 0), 0);
    return {
      'favicon.srcChangesPerIcon': sum(favicon.srcChanges) / ids.length,
      'favicon.loadsPerIcon': sum(favicon.loads) / ids.length,
      'favicon.requestsStartedPerIcon': counts.started / ids.length,
      'favicon.requestsFinishedPerIcon': counts.finished / ids.length,
      'favicon.requestsCancelledPerIcon': counts.cancelled / ids.length,
      'favicon.serverFetchesPerIcon': fetches / ids.length,
      completeMs: (result.probe.completeAt ?? 0) - (result.entries.events[0]?.at ?? 0),
      'events.count': result.entries.events.length,
      ...busyNumbers(result.busy),
      ...tails(result.entries),
    };
  },
};

/** The pages `NAVIGATED` tabs visit in the favicon case: their own (`home`), the other sites they go to (`away`). */
interface NavigationTrip {
  some: number[];
  home: string[];
  away: string[];
}

function navigationTrip(ctx: CaseContext, ids: number[], urls: string[]): NavigationTrip {
  const some = ids.slice(0, NAVIGATED);
  const home = urls.slice(0, NAVIGATED);
  const away = some.map((_, n) => ctx.server.pageUrl(n + WEB_TABS));
  return { some, home, away };
}

/**
 * A genuine navigation to another site must still change the icon: `NAVIGATED` tabs go to other pages of the server (each
 * with its own icon); their rows must show the colour of the page they are on. Then they go back, for the next run.
 */
async function navigatedSites(
  ctx: CaseContext,
  page: Page,
  trip: NavigationTrip,
  leg: (pages: Set<string> | null) => void,
): Promise<void> {
  const { some, home, away } = trip;
  const go = async (from: string[], to: string[], titles: number[]) => {
    leg(new Set(to));
    const tabs = await ctx.drive.attach(from);
    try {
      await ctx.drive.evaluate(
        tabs,
        to.map((url) => `location.href = ${JSON.stringify(url)}`),
      );
    } finally {
      await tabs.detach();
    }
    await page.waitForFunction(
      (rows) =>
        rows.every(
          ([id, title]) =>
            document.querySelector(`.data-container[data-tab-id="${id}"] .text-container-title`)?.textContent === title,
        ),
      { timeout: 15_000 },
      some.map((id, i) => [id, `Web page ${titles[i]}`] as [number, string]),
    );
    await waitInPage(page, { kind: 'quiet', ms: 500 });
    leg(null);
  };
  await go(
    home,
    away,
    some.map((_, n) => n + WEB_TABS),
  );
  await expectIcons(
    page,
    some.map((id, n) => ({ id, wanted: iconColor(n + WEB_TABS, 0), previous: iconColor(n, 0) })),
    `after ${some.length} tabs went to another site`,
    0,
  );
  await go(
    away,
    home,
    some.map((_, n) => n),
  );
}

/** All cases in the order they run. The favicon case is last: it adds web tabs to the window. */
export const ALL_CASES: BenchCase[] = [
  open,
  idle,
  reload,
  createClose,
  drag,
  dragHeld,
  dragClose,
  dragBigGroup,
  favicon,
];
