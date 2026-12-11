/**
 * What the benchmark reads from Chrome's DevTools Protocol: the busy time of the page's main thread
 * (`Performance.getMetrics`) and, only on request, a CPU profile (`Profiler`). Neither changes the extension.
 */
import { writeFile } from 'node:fs/promises';
import type { CDPSession, Page } from 'puppeteer';

/**
 * Busy time of the page's main thread over a stretch, in milliseconds.
 *
 * There is no script time here on purpose. The metric `ScriptDuration` of the same call is not used: Chrome's
 * documentation does not say what it counts (the Performance domain lists the name only), and measured in Chrome 159
 * on a controlled page (a module that spins 60 ms in one place at a time, meter started on about:blank as `openMeasured`
 * does) it counts the module's top level, a `queueMicrotask` callback and a timer callback (60 ms each) but not
 * code after an `await` or in a `.then` callback (0.2 ms). Every TabList handler does its work after an `await`, so
 * the number missed it (opening 500 tabs: 1.8 ms, against about 25 ms of TabList code in the CPU profile) while it did
 * count the benchmark probe's own callbacks (closing 50 tabs: 45 ms, of which the profile attributes about 47 ms to the
 * probe). Blink's source calls `ScriptStarts`/`ScriptEnds` only from the `CallFunction` and `ExecuteScript` probes:
 * https://source.chromium.org/chromium/chromium/src/+/main:third_party/blink/renderer/core/inspector/inspector_performance_agent.cc
 * For attribution to functions use the CPU profile (`BENCH_PROFILE=1`).
 */
export interface Busy {
  /** All tasks run (`TaskDuration`). */
  taskMs: number;
  /** Time in layout (`LayoutDuration`). */
  layoutMs: number;
  /** Time recalculating style (`RecalcStyleDuration`). */
  styleMs: number;
}

/**
 * Starts reading Chrome's run-time metrics of `page`. `read()` returns what was added since this call. The metrics are
 * cumulative seconds. https://chromedevtools.github.io/devtools-protocol/tot/Performance/#method-getMetrics
 */
export async function startBusy(page: Page): Promise<{ restart(): Promise<void>; read(): Promise<Busy> }> {
  const session = await page.createCDPSession();
  await session.send('Performance.enable');
  const take = async (): Promise<Record<string, number>> => {
    const { metrics } = await session.send('Performance.getMetrics');
    return Object.fromEntries(metrics.map((m) => [m.name, m.value]));
  };
  let before = await take();
  return {
    async restart() {
      before = await take();
    },
    async read() {
      const after = await take();
      const delta = (name: string): number => {
        const a = after[name];
        const b = before[name];
        if (a === undefined || b === undefined) throw new Error(`Chrome reports no metric ${name}`);
        return (a - b) * 1000;
      };
      return {
        taskMs: delta('TaskDuration'),
        layoutMs: delta('LayoutDuration'),
        styleMs: delta('RecalcStyleDuration'),
      };
    },
  };
}

/** One node of a CPU profile. https://chromedevtools.github.io/devtools-protocol/tot/Profiler/#type-Profile */
interface ProfileNode {
  id: number;
  callFrame: { functionName: string; url: string; lineNumber: number };
}

interface CpuProfile {
  nodes: ProfileNode[];
  samples?: number[];
  timeDeltas?: number[];
}

/**
 * Starts the CDP Profiler on `page`, 100 microseconds between samples (`interval` is in microseconds:
 * https://chromedevtools.github.io/devtools-protocol/tot/Profiler/#method-setSamplingInterval). Only used with `BENCH_PROFILE=1`,
 * in an extra run that is not timed, and started and stopped at the boundaries of the measured stretch.
 */
export async function startProfile(page: Page): Promise<{ stop(file: string): Promise<void> }> {
  const session: CDPSession = await page.createCDPSession();
  await session.send('Profiler.enable');
  await session.send('Profiler.setSamplingInterval', { interval: 100 });
  await session.send('Profiler.start');
  return {
    /** Stops and writes `<file>.cpuprofile` (loadable in DevTools) and `<file>.top20.txt`; both writes are awaited. */
    async stop(file) {
      const { profile } = (await session.send('Profiler.stop')) as { profile: CpuProfile };
      await Promise.all([
        writeFile(`${file}.cpuprofile`, JSON.stringify(profile)),
        writeFile(`${file}.top20.txt`, `${topSelfTime(profile)}\n`),
      ]);
    },
  };
}

/** The 20 functions with the most self time, one line each: milliseconds, share, function, file and line. */
function topSelfTime(profile: CpuProfile): string {
  const byNode = new Map(profile.nodes.map((n) => [n.id, n]));
  const microseconds = new Map<string, number>();
  const samples = profile.samples ?? [];
  const deltas = profile.timeDeltas ?? [];
  let total = 0;
  samples.forEach((id, i) => {
    const frame = byNode.get(id)?.callFrame;
    if (!frame) return;
    const delta = deltas[i] ?? 0;
    // Waiting is not work: leave the idle samples out of the ranking and of the shares.
    if (frame.functionName === '(idle)') return;
    const key = `${frame.functionName || '(anonymous)'}  ${frame.url.split('/').pop() ?? ''}:${frame.lineNumber + 1}`;
    microseconds.set(key, (microseconds.get(key) ?? 0) + delta);
    total += delta;
  });
  return [...microseconds]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 20)
    .map(
      ([key, us]) =>
        `${(us / 1000).toFixed(1).padStart(9)} ms ${((us / total) * 100).toFixed(1).padStart(5)} %  ${key}`,
    )
    .join('\n');
}
