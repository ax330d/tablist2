/**
 * The measured cases: opening a TabList page, a burst of tab events, a mouse drag. Each `run` does the case once
 * on an already seeded window and returns numbers; it throws when what it should have caused did not happen (no rows,
 * no events, no drag placeholder), so a run that measured nothing never becomes a number.
 * Does not choose builds, count runs or print (see bench.bench.ts and report.ts).
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Page } from 'puppeteer';
import { pageUrl } from '../../browser/helpers/seed';
import type { Session } from '../../browser/helpers/session';
import { waitForElement, waitUntil } from '../../browser/helpers/wait';
import { startBusy, startProfile, type Busy } from './cdp';
import { FAVICONS } from './favicons';
import { installProbe, readProbe, resetProbe, waitInPage, type ProbeData } from './probe';
import type { Seeded } from './seedMany';
import { summarize } from './stats';

/** What one run produced: name of the number, value. Every value is milliseconds unless the name says `count`. */
export type Metrics = Record<string, number>;

/** What a case gets. */
interface CaseContext {
  s: Session;
  seeded: Seeded;
  /** When set, the run also records a CPU profile into this file name (without extension). */
  profileTo?: string;
  /** Receives the top-20 text of a profile. */
  onProfile?: (text: string) => void;
}

/** A measured case. */
export interface BenchCase {
  name: string;
  run(ctx: CaseContext): Promise<Metrics>;
}

/** Time to wait between runs, so the work of the page just closed is over. A pause for pacing, not a wait for a state. */
const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Opens a TabList page with the probe in it, the busy meter and (if asked) the profiler started before it loads. */
async function openMeasured(ctx: CaseContext) {
  let busy: Awaited<ReturnType<typeof startBusy>> | undefined;
  let profile: Awaited<ReturnType<typeof startProfile>> | undefined;
  const { page } = await ctx.s.openPage('newtab.html', undefined, async (page) => {
    // Rows to expect: every tab of the driver's window, now that the page's own tab exists.
    const expected = await ctx.s.run(async () => (await chrome.tabs.query({ currentWindow: true })).length);
    await installProbe(page, expected);
    busy = await startBusy(page);
    if (ctx.profileTo) profile = await startProfile(page);
  });
  if (!busy) throw new Error('openMeasured: the page was not prepared');
  return { page, busy, profile };
}

function rowCount(page: Page): Promise<number> {
  return page.$$eval('.data-container[data-tab-id]', (rows) => rows.length);
}

/** The numbers every case reports about the main thread and the page's long frames. */
function loadNumbers(busy: Busy, probe: ProbeData): Metrics {
  return {
    'busy.taskMs': busy.taskMs,
    'busy.scriptMs': busy.scriptMs,
    'busy.layoutMs': busy.layoutMs,
    'busy.styleMs': busy.styleMs,
    'longTask.count': probe.longTasks.length,
    'longFrame.count': probe.longFrames.length,
    'longFrame.blockingMs': probe.longFrames.reduce((sum, f) => sum + f.blocking, 0),
    'longFrame.maxMs': Math.max(0, ...probe.longFrames.map((f) => f.duration)),
  };
}

async function finishProfile(ctx: CaseContext, profile: Awaited<ReturnType<typeof startProfile>> | undefined) {
  if (profile && ctx.profileTo) ctx.onProfile?.(await profile.stop(ctx.profileTo));
}

async function closePage(page: Page): Promise<void> {
  await page.close();
  await pause(300);
}

/** Opening a page: from the start of the navigation until every row is in the list (and until it is drawn). */
const open: BenchCase = {
  name: 'open',
  async run(ctx) {
    const { page, busy, profile } = await openMeasured(ctx);
    await waitInPage(page, 'frame');
    const used = await busy.read();
    await waitInPage(page, 'quiet', 300);
    const probe = await readProbe(page);
    await finishProfile(ctx, profile);
    const rows = await rowCount(page);
    await closePage(page);
    if (probe.rowsAt === null || probe.frameAt === null) throw new Error('open: the page never showed every row');
    if (rows < ctx.seeded.tabIds.length) throw new Error(`open: ${rows} rows for ${ctx.seeded.tabIds.length} tabs`);
    return { rowsMs: probe.rowsAt, frameMs: probe.frameAt, ...loadNumbers(used, probe) };
  },
};

/** The numbers of a burst: events, the time they took before returning, time to settle. */
function burstNumbers(probe: ProbeData, busy: Busy, prefix: string): Metrics {
  const first = probe.events[0]?.at ?? 0;
  const lastChange = Math.max(probe.lastMutationAt ?? 0, probe.events.at(-1)?.at ?? 0);
  const out: Metrics = {
    'events.count': probe.events.length,
    'events.syncMs': probe.events.reduce((sum, e) => sum + e.syncMs, 0),
    settleMs: lastChange - first,
    'mutation.callbacks': probe.mutationCallbacks,
    ...loadNumbers(busy, probe),
  };
  return Object.fromEntries(Object.entries(out).map(([k, v]) => [prefix + k, v]));
}

/** 100 loaded tabs reload at once: each sends several `onUpdated`. */
const reload: BenchCase = {
  name: 'reload',
  async run(ctx) {
    const { page, busy, profile } = await openMeasured(ctx);
    await waitInPage(page, 'quiet', 500);
    await resetProbe(page);
    await busy.restart();
    await ctx.s.run(async (ids) => {
      await Promise.all(ids.map((id) => chrome.tabs.reload(id)));
    }, ctx.seeded.loadedIds);
    await waitInPage(page, 'events', ctx.seeded.loadedIds.length);
    await waitInPage(page, 'quiet', 1000);
    const used = await busy.read();
    const probe = await readProbe(page);
    await finishProfile(ctx, profile);
    await closePage(page);
    if (probe.events.length < ctx.seeded.loadedIds.length) throw new Error(`reload: ${probe.events.length} events`);
    if (probe.mutationCallbacks === 0) throw new Error('reload: the page did not change');
    return burstNumbers(probe, used, '');
  },
};

let burstCounter = 0;
const BURST = 50;

/** 50 tabs are created at once, then closed at once. */
const createClose: BenchCase = {
  name: 'createClose',
  async run(ctx) {
    const { page, busy, profile } = await openMeasured(ctx);
    await waitInPage(page, 'quiet', 500);
    const before = await rowCount(page);
    const run = burstCounter++;
    const urls = await Promise.all(
      Array.from({ length: BURST }, (_, i) =>
        pageUrl(ctx.s, `burst ${run} ${i}`, `<link rel="icon" href="${FAVICONS[i % FAVICONS.length]}">`),
      ),
    );
    await resetProbe(page);
    await busy.restart();
    const ids = await ctx.s.run(
      async (urls) =>
        Promise.all(urls.map(async (url) => (await chrome.tabs.create({ url, active: false })).id as number)),
      urls,
    );
    await waitInPage(page, 'rowsAtLeast', before + BURST);
    await waitInPage(page, 'quiet', 1000);
    const createdBusy = await busy.read();
    const created = burstNumbers(await readProbe(page), createdBusy, 'create.');
    const during = await rowCount(page);

    await resetProbe(page);
    await busy.restart();
    await ctx.s.run(async (ids) => chrome.tabs.remove(ids), ids);
    await waitInPage(page, 'rowsAtMost', before);
    await waitInPage(page, 'quiet', 1000);
    const closedBusy = await busy.read();
    const closed = burstNumbers(await readProbe(page), closedBusy, 'close.');
    const after = await rowCount(page);
    await finishProfile(ctx, profile);
    await closePage(page);
    if (during !== before + BURST)
      throw new Error(`createClose: ${during} rows after creating, expected ${before + BURST}`);
    if (after !== before) throw new Error(`createClose: ${after} rows after closing, expected ${before}`);
    if (created['create.events.count'] === 0 || closed['close.events.count'] === 0)
      throw new Error('createClose: no events');
    return { ...created, ...closed };
  },
};

/** The drag moves a row down the visible list and back: 6 px every 16 ms. */
const STEP_PX = 6;
const STEP_MS = 16;
const MOVE_TYPES = new Set(['drag', 'dragenter', 'dragover', 'dragleave']);

/** A real mouse drag of one row by its handle, inside the visible part of the list. The drop is back at the start. */
const drag: BenchCase = {
  name: 'drag',
  async run(ctx) {
    const { page, busy, profile } = await openMeasured(ctx);
    await waitInPage(page, 'quiet', 500);
    const sourceId = ctx.seeded.tabIds[8] as number;
    const row = `.data-container[data-tab-id="${sourceId}"]`;
    await page.hover(row);
    const box = await (await page.$(`${row} .drag-handle`))?.boundingBox();
    if (!box) throw new Error('drag: the drag handle has no box');
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    await page.mouse.move(x, y);
    await resetProbe(page);
    await busy.restart();
    await page.mouse.down();
    // The first 20 px start the drag (see tests/browser/dragDrop.test.ts, startDrag).
    await page.mouse.move(x, y + 20, { steps: 20 });
    await waitForElement(page, `${row}.dragging`);

    const steps = Math.floor((Math.min(720, 880 - y) - 20) / STEP_PX);
    for (let i = 1; i <= steps; i++) {
      await page.mouse.move(x, y + 20 + i * STEP_PX);
      await pause(STEP_MS);
    }
    const placeholderShown = await page.$('.drop-placeholder').then((p) => p !== null);
    for (let i = steps - 1; i >= -3; i--) {
      await page.mouse.move(x, y + 20 + i * STEP_PX);
      await pause(STEP_MS);
    }
    const probe = await readProbe(page);
    const used = await busy.read();
    await finishProfile(ctx, profile);
    await page.mouse.up();
    await waitUntil(page, (sel: string) => document.querySelector(sel) === null, `${row}.dragging`);
    await closePage(page);

    if (!placeholderShown) throw new Error('drag: no drop placeholder while dragging');
    const moves = probe.drags.filter((d) => MOVE_TYPES.has(d.type) && d.complete).map((d) => d.ms);
    if (moves.length < steps / 2) throw new Error(`drag: only ${moves.length} drag events for ${steps} steps`);
    const stat = summarize(moves);
    const p95 = [...moves].sort((a, b) => a - b)[Math.floor(moves.length * 0.95)] as number;
    return {
      'move.count': moves.length,
      'move.medianMs': stat.median,
      'move.p95Ms': p95,
      'move.maxMs': stat.max,
      'move.totalMs': moves.reduce((sum, m) => sum + m, 0),
      'dragstart.ms': probe.drags.find((d) => d.type === 'dragstart')?.ms ?? 0,
      ...loadNumbers(used, probe),
    };
  },
};

/** All cases in the order they run. */
export const ALL_CASES: BenchCase[] = [open, reload, createClose, drag];

/** Where a profile of `name` goes under `folder`. */
export async function profileFile(folder: string, name: string): Promise<string> {
  await mkdir(folder, { recursive: true });
  return join(folder, name);
}

/** Writes the top-20 text next to the profile. */
export async function writeTop(file: string, text: string): Promise<void> {
  await writeFile(`${file}.top20.txt`, `${text}\n`);
}
