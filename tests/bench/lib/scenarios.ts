/**
 * The measured cases: opening a TabList page, a reload burst, a create and close burst, a mouse drag, a favicon change
 * on web addresses, and an idle page. Each `run` does the case once on an already seeded window and returns numbers.
 * A stretch ends when the page shows the state it was meant to reach (see probe.ts), the state is checked again against
 * Chrome after the stretch, and the run throws when it is not the expected one, so a build that does less work fails the
 * case instead of scoring better. Tab events are made from the test process (drive.ts); the driver page is not used inside
 * a stretch, because it shares the list page's renderer process.
 * Does not choose builds, count runs or print (see bench.bench.ts and report.ts).
 */
import type { Page } from 'puppeteer';
import { pageUrl } from '../../browser/helpers/seed';
import type { Session } from '../../browser/helpers/session';
import { startBusy, startProfile, type Busy } from './cdp';
import type { TabDriver } from './drive';
import type { FaviconServer } from './faviconServer';
import { FAVICONS } from './favicons';
import type { Metrics } from './report';
import {
  armInPage,
  finishInPage,
  installProbe,
  readProbe,
  resetProbe,
  waitInPage,
  type PageGoal,
  type ProbeData,
  type Tracking,
} from './probe';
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
async function openMeasured(ctx: CaseContext, profileOpening = false): Promise<Measured> {
  let busy: Measured['busy'] | undefined;
  let profile: Measured['profile'];
  const { page } = await ctx.s.openPage('newtab.html', undefined, async (page) => {
    await installProbe(page, await tabIdsInOrder(ctx.s));
    busy = await startBusy(page);
    if (ctx.profileTo && profileOpening) profile = await startProfile(page);
  });
  if (!busy) throw new Error('openMeasured: the page was not prepared');
  return { page, busy, profile };
}

/** Throws unless `#tabs-container` holds exactly the tabs of the window, each once, in Chrome's order. */
async function verifyList(ctx: CaseContext, page: Page, what: string): Promise<void> {
  const [shown, expected] = await Promise.all([
    page.$$eval('#tabs-container .data-container[data-tab-id]', (rows) =>
      rows.map((r) => Number((r as HTMLElement).dataset['tabId'])),
    ),
    tabIdsInOrder(ctx.s),
  ]);
  const same = shown.length === expected.length && shown.every((id, i) => id === expected[i]);
  if (!same) {
    const unique = new Set(shown).size;
    throw new Error(
      `${what}: the list shows ${shown.length} rows (${unique} different) and Chrome has ${expected.length} tabs, or their order differs`,
    );
  }
}

/** After a run: the pages and the driver logged nothing a clean page does not, the list is right, the page is closed. */
async function finish(ctx: CaseContext, page: Page, what: string): Promise<void> {
  await verifyList(ctx, page, what);
  // An icon request that a newer `src` cancels (the favicon case, P9) is the thing being counted, not a failure.
  const cancellable = [`chrome-extension://${ctx.s.extensionId}/_favicon/`];
  ctx.s.assertPagesClean(allowedRequests(ctx), cancellable);
  ctx.s.assertDriverClean(allowedRequests(ctx), cancellable);
  await page.close();
  await pause(300);
}

/** The long entries of a stretch: how many, and the longest. Not input latency: nothing here sends an input. */
function tails(probe: ProbeData, prefix = ''): Metrics {
  return {
    [`${prefix}longTask.count`]: probe.longTasks.length,
    [`${prefix}longTask.maxMs`]: Math.max(0, ...probe.longTasks),
    [`${prefix}longFrame.count`]: probe.longFrames.length,
    [`${prefix}longFrame.maxMs`]: Math.max(0, ...probe.longFrames),
  };
}

function busyNumbers(busy: Busy, prefix = ''): Metrics {
  return {
    [`${prefix}busy.taskMs`]: busy.taskMs,
    [`${prefix}busy.scriptMs`]: busy.scriptMs,
    [`${prefix}busy.layoutMs`]: busy.layoutMs,
    [`${prefix}busy.styleMs`]: busy.styleMs,
  };
}

/** The numbers of an event stretch: events, listener time, time to the end, DOM change callbacks, busy time, tails. */
function burstNumbers(probe: ProbeData, busy: Busy, prefix = ''): Metrics {
  const first = probe.events[0]?.at;
  if (first === undefined || probe.completeAt === null) throw new Error(`${prefix}burst: no event, or no end`);
  return {
    [`${prefix}events.count`]: probe.events.length,
    [`${prefix}events.syncMs`]: probe.events.reduce((sum, e) => sum + e.syncMs, 0),
    [`${prefix}completeMs`]: probe.completeAt - first,
    [`${prefix}mutation.callbacks`]: probe.mutationCallbacks,
    ...busyNumbers(busy, prefix),
    ...tails(probe, prefix),
  };
}

/**
 * One timed stretch on an open page: resets the probe, arms the goal, starts the busy meter (and a profile when this is
 * a profiled run), lets `act` make the events from the test process, waits for the page to show the goal, and reads the
 * busy meter at once. Only then is the profile stopped and the page's numbers read.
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
  },
): Promise<{ busy: Busy; probe: ProbeData }> {
  const { page, busy } = measured;
  await resetProbe(page, options.tracking ?? null);
  if (options.goal) await armInPage(page, options.goal, options.deadlineMs);
  await busy.restart();
  const profile = ctx.profileTo ? await startProfile(page) : undefined;
  await options.act();
  if (options.goal) await finishInPage(page);
  const used = await busy.read();
  if (profile && ctx.profileTo) await profile.stop(`${ctx.profileTo}-${options.profileName}`);
  await waitInPage(page, { kind: 'quiet', ms: 500 });
  return { busy: used, probe: await readProbe(page) };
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
    return { rowsMs: probe.rowsAt, frameMs: probe.frameAt, ...busyNumbers(used), ...tails(probe) };
  },
};

/** An idle page with the list open: nothing happens for one second. The floor under every other number. */
const idle: BenchCase = {
  name: 'idle',
  primary: 'busy.taskMs',
  async run(ctx) {
    const measured = await openMeasured(ctx);
    await waitInPage(measured.page, { kind: 'quiet', ms: 500 });
    const { busy, probe } = await stretch(ctx, measured, {
      goal: null,
      act: () => pause(1000),
      profileName: 'idle',
    });
    await finish(ctx, measured.page, 'idle');
    if (probe.events.length > 0) throw new Error(`idle: ${probe.events.length} tab events on an idle window`);
    return {
      'events.count': probe.events.length,
      'mutation.callbacks': probe.mutationCallbacks,
      ...busyNumbers(busy),
      ...tails(probe),
    };
  },
};

/** Whether `title` is the title of a later load of the page that had `previous` (see the `reload` goal of probe.ts). */
function isNewLoad(previous: string, title: string): boolean {
  return title !== previous && title.startsWith(previous.slice(0, previous.lastIndexOf(' #') + 2));
}

/** 100 loaded tabs reload at once, from the test process: each sends several `onUpdated`. Ends when every row is final. */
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
    const targets: [number, string][] = before.map((t) => [t.id, t.title]);
    const tabs = await ctx.drive.attach(before.map((t) => t.url));
    let result: Awaited<ReturnType<typeof stretch>>;
    try {
      result = await stretch(ctx, measured, {
        goal: { kind: 'reload', targets },
        act: () => ctx.drive.reload(tabs),
        profileName: 'reload',
      });
    } catch (err) {
      const now = await ctx.s.run(async (ids) => {
        const got = await Promise.all(ids.map((id) => chrome.tabs.get(id)));
        return got.map((t) => `${t.id} ${t.status} frozen=${t.frozen} discarded=${t.discarded} "${t.title}"`);
      }, ctx.seeded.loadedIds);
      const old = new Map(targets);
      const off = now.filter((line) => {
        const title = /"(.*)"$/.exec(line)?.[1] ?? '';
        return !isNewLoad(old.get(Number(line.split(' ')[0])) as string, title);
      });
      throw new Error(
        `${String(err)}\nChrome now: ${off.slice(0, 3).join('; ')} (${off.length} not at the expected title)`,
      );
    } finally {
      await tabs.detach();
    }
    // Chrome's own state after the stretch: every target complete, with the title of the new load.
    const after = await ctx.s.run(async (ids) => {
      const got = await Promise.all(ids.map((id) => chrome.tabs.get(id)));
      return got.map((t) => [t.id as number, t.status, t.title] as const);
    }, ctx.seeded.loadedIds);
    const wrong = after.filter(
      ([id, status, title], i) =>
        status !== 'complete' || !isNewLoad(targets[i]?.[1] ?? '', title ?? '') || id !== targets[i]?.[0],
    );
    if (wrong.length > 0) throw new Error(`reload: ${wrong.length} tabs are not complete with the new title in Chrome`);
    await finish(ctx, measured.page, 'reload');
    return burstNumbers(result.probe, result.busy);
  },
};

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
      ...burstNumbers(created.probe, created.busy, 'create.'),
      ...burstNumbers(closed.probe, closed.busy, 'close.'),
    };
  },
};

/** The drag moves a row down the visible list and back: 6 px every 16 ms, on a fixed schedule. */
const STEP_PX = 6;
const STEP_MS = 16;
const MOVE_TYPES = new Set(['drag', 'dragenter', 'dragover', 'dragleave']);
/** The row the drag takes, its index among the seeded tabs: the first that is not pinned. The first group starts 3 tabs below it. */
const DRAG_SOURCE = 2;

/**
 * Checks the placeholder's path against the list: outward (pointer going down) it passes rows in order, enters a group,
 * and gets within three rows of where the pointer went (`reachRows`, the pointer's travel divided by the height of a row);
 * inward it comes back to within two rows of the source. Throws otherwise.
 */
function verifyPlaceholderPath(probe: ProbeData, sourceIndex: number, reachRows: number): number {
  const path = probe.placeholder;
  if (path.length === 0) throw new Error('drag: the drop placeholder never appeared');
  const peak = path.reduce((best, p, i) => (p.y > (path[best] as (typeof path)[number]).y ? i : best), 0);
  const outward = path.slice(0, peak + 1);
  const inward = path.slice(peak);
  const rises = outward.every((p, i) => i === 0 || p.index >= (outward[i - 1] as (typeof path)[number]).index - 1);
  const falls = inward.every((p, i) => i === 0 || p.index <= (inward[i - 1] as (typeof path)[number]).index + 1);
  const farthest = Math.max(...outward.map((p) => p.index));
  const end = (inward.at(-1) as (typeof path)[number]).index;
  if (!rises || !falls) throw new Error('drag: the placeholder did not move in the direction of the pointer');
  if (farthest < sourceIndex + Math.max(2, reachRows - 3))
    throw new Error(
      `drag: the placeholder got ${farthest - sourceIndex} rows below the source, the pointer went ${reachRows} rows`,
    );
  if (!outward.some((p) => p.inGroup)) throw new Error('drag: the placeholder never entered a group');
  if (end > sourceIndex + 2) throw new Error(`drag: the placeholder ended ${end - sourceIndex} rows below the source`);
  return new Set(path.map((p) => `${p.index}/${p.inGroup}`)).size;
}

/** A real mouse drag of one row by its handle: down 700 px through ungrouped rows and a group, and back. Drops at the start. */
const drag: BenchCase = {
  name: 'drag',
  primary: 'drag.handlerMsPerStep',
  async run(ctx) {
    const measured = await openMeasured(ctx);
    const { page } = measured;
    await waitInPage(page, { kind: 'quiet', ms: 500 });
    const sourceId = ctx.seeded.tabIds[DRAG_SOURCE] as number;
    const row = `.data-container[data-tab-id="${sourceId}"]`;
    await page.hover(row);
    const box = await (await page.$(`${row} .drag-handle`))?.boundingBox();
    if (!box) throw new Error('drag: the drag handle has no box');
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
      profileName: 'drag',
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
    const positions = verifyPlaceholderPath(
      result.probe,
      order.indexOf(sourceId),
      Math.floor((steps * STEP_PX) / pitch),
    );
    await finish(ctx, page, 'drag');

    const drags = result.probe.drags;
    const moves = drags.filter((d) => MOVE_TYPES.has(d.type) && d.complete).map((d) => d.ms);
    const total = moves.reduce((sum, m) => sum + m, 0);
    const count = (type: string) => drags.filter((d) => d.type === type).length;
    if (moves.length === 0) throw new Error('drag: no drag event reached the end of the page');
    const firstAt = drags[0]?.at ?? 0;
    return {
      'drag.requestedMoves': heights.length,
      'drag.sentOverMs': sentOverMs,
      'drag.deliveredMs': (drags.at(-1)?.at ?? firstAt) - firstAt,
      'drag.events.drag': count('drag'),
      'drag.events.dragenter': count('dragenter'),
      'drag.events.dragover': count('dragover'),
      'drag.events.dragleave': count('dragleave'),
      'drag.incomplete': drags.filter((d) => !d.complete).length,
      'drag.positions': positions,
      'drag.handlerTotalMs': total,
      'drag.handlerMsPerStep': total / heights.length,
      'drag.handlerP95Ms': [...moves].sort((a, b) => a - b)[Math.floor(moves.length * 0.95)] as number,
      'drag.handlerMaxMs': Math.max(...moves),
      'dragstart.ms': drags.find((d) => d.type === 'dragstart')?.ms ?? 0,
      ...busyNumbers(result.busy),
      ...tails(result.probe),
    };
  },
};

/** Tabs with web addresses that change their favicon. */
const WEB_TABS = 50;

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
 * The icon of 50 web tabs changes at once (the page's `<link rel=icon>` points to a new file, from the test process).
 * Counts how often each row's image changes `src`, finishes a load, and asks for a `_favicon` address, per changed icon:
 * TabList asks for an address with a time stamp and then for one without (src/js/lib/Favicons.ts), which can load twice.
 */
const favicon: BenchCase = {
  name: 'favicon',
  primary: 'busy.taskMs',
  async run(ctx) {
    const { ids, urls } = await webTabs(ctx);
    const version = ((ctx.memory.get('iconVersion') as number | undefined) ?? 0) + 1;
    ctx.memory.set('iconVersion', version);
    const measured = await openMeasured(ctx);
    await waitInPage(measured.page, { kind: 'quiet', ms: 500 });
    const tabs = await ctx.drive.attach(urls);
    const fetchesBefore = ctx.server.iconFetches();
    let result: Awaited<ReturnType<typeof stretch>>;
    try {
      result = await stretch(ctx, measured, {
        goal: { kind: 'favicon', ids },
        tracking: 'favicon',
        deadlineMs: 15_000,
        profileName: 'favicon',
        act: () =>
          ctx.drive.evaluate(
            tabs,
            ids.map(
              (_, n) =>
                `document.querySelector('link[rel~=icon]').href = ${JSON.stringify(ctx.server.iconPath(n, version))}`,
            ),
          ),
      });
    } finally {
      await tabs.detach();
    }
    const favicon = result.probe.favicon;
    const sum = (record: Record<string, number>) => ids.reduce((total, id) => total + (record[String(id)] ?? 0), 0);
    await finish(ctx, measured.page, 'favicon');
    return {
      'favicon.srcChangesPerIcon': sum(favicon.srcChanges) / ids.length,
      'favicon.loadsPerIcon': sum(favicon.loads) / ids.length,
      'favicon.serverFetchesPerIcon': (ctx.server.iconFetches() - fetchesBefore) / ids.length,
      completeMs: (result.probe.completeAt ?? 0) - (result.probe.events[0]?.at ?? 0),
      'events.count': result.probe.events.length,
      ...busyNumbers(result.busy),
      ...tails(result.probe),
    };
  },
};

/** All cases in the order they run. The favicon case is last: it adds web tabs to the window. */
export const ALL_CASES: BenchCase[] = [open, idle, reload, createClose, drag, favicon];
