/**
 * The benchmark (`npm run bench`): real Chrome with hundreds of seeded tabs, timing a TabList page opening, a reload
 * burst, a create and close burst, four mouse drags (`drag`, `dragHeld`, `dragClose`, `dragBigGroup`), a favicon change
 * and an idle page, for one or more builds of the extension. Run by hand, never by `npm run check` or CI. Settings are checked before Chrome starts (settings.ts).
 *
 * Environment:
 * - `BENCH_BUILDS`: builds to compare, `label=folder;label=folder` (unpacked extensions); the first is the reference.
 *   Default: `current` = the check build. The reference is also measured under a second label, "<label> (repeat)",
 *   in the same run: the difference between the two is the spread a difference between builds is read against.
 * - `BENCH_TABS`: tabs seeded in the window (default 500, at least 200).
 * - `BENCH_RUNS`: timed runs per case and build, split over its two sessions (default 15, at least 2).
 * - `BENCH_WARMUP`: runs per case and session that are not counted (default 2).
 * - `BENCH_CASES`: comma list of the cases (default all).
 * - `BENCH_PROFILE`: `1` also records one CPU profile per case in the first session of each build, in an extra run that
 *   is not timed (`<build id>-<stretch>.cpuprofile` and `.top20.txt`; build ids are `b0`, `b1`, ... so a label is never a file name). Only `1`, `0` or unset is accepted.
 * - `BENCH_REPORT_FROM`: a results folder; prints its report again from `results.json` and measures nothing.
 * Results (`results.json` with every session in running order, `report.md`) go to tests/bench/__output__/<time>/ (git-ignored).
 * Sessions run in the order A B C ... then the reverse, each build once per round, so that no build is always later.
 * Ctrl-C or SIGTERM closes the running Chrome and removes its profile folder before the process ends.
 */
import { execFile } from 'node:child_process';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { startSession } from '../browser/helpers/session';
import { createTabDriver, type TabDriver } from './lib/drive';
import { startFaviconServer, type FaviconServer } from '../browser/helpers/faviconServer';
import { renderReport, type Metrics, type Results, type SessionResult } from './lib/report';
import { ALL_CASES } from './lib/scenarios';
import { seedMany, type Seeded } from './lib/seedMany';
import { readSettings, repeatLabel, type Build, type Settings } from './lib/settings';

const run = promisify(execFile);

/** What a session found about the seeded window. */
interface SessionOutcome {
  result: SessionResult;
  seeded: Seeded;
}

/** The names of the CPU profile files in `folder`. */
async function profileFiles(folder: string): Promise<Set<string>> {
  return new Set((await readdir(folder)).filter((name) => name.endsWith('.cpuprofile')));
}

/** Runs every case in a fresh Chrome with `build` loaded. `round` 0 takes the larger half of the runs, 1 the rest. */
async function measureSession(
  settings: Settings,
  build: Build,
  index: number,
  round: 0 | 1,
  folder: string,
  server: FaviconServer,
): Promise<SessionOutcome> {
  const started = Date.now();
  const label = build.label;
  const s = await startSession(build.path, { onlyLoopbackPort: Number(new URL(server.origin).port) });
  let drive: TabDriver | undefined;
  try {
    drive = await createTabDriver(s.browser);
    const seeded = await seedMany(s, settings.tabs);
    process.stdout.write(
      `  session ${index + 1} (${label}): ${settings.tabs} tabs seeded in ${((Date.now() - started) / 1000).toFixed(0)} s\n`,
    );
    const memory = new Map<string, unknown>();
    const ctx = { s, seeded, drive, server, memory };
    const first = Math.ceil(settings.runs / 2);
    const count = round === 0 ? first : settings.runs - first;
    const runs: Record<string, Metrics[]> = {};
    for (const benchCase of ALL_CASES.filter((c) => settings.cases.includes(c.name))) {
      for (let i = 0; i < settings.warmup; i++) await benchCase.run(ctx);
      const timed: Metrics[] = [];
      for (let i = 0; i < count; i++) timed.push(await benchCase.run(ctx));
      const names = Object.keys(timed[0] as Metrics)
        .sort()
        .join();
      if (timed.some((m) => Object.keys(m).sort().join() !== names))
        throw new Error(`${benchCase.name}: runs report different numbers`);
      runs[benchCase.name] = timed;
      if (settings.profile && round === 0) {
        const written = await profileFiles(folder);
        await benchCase.run({ ...ctx, profileTo: join(folder, build.id) });
        // A case that writes under another case's name replaces that case's profile and leaves nothing new (M6 review, finding 18).
        if (![...(await profileFiles(folder))].some((name) => !written.has(name)))
          throw new Error(`${benchCase.name}: its profile run wrote no new file; it replaced another case's profile`);
      }
      process.stdout.write(
        `  session ${index + 1} (${label}): ${benchCase.name} done (${((Date.now() - started) / 1000).toFixed(0)} s)\n`,
      );
    }
    return { result: { index, build: build.id, runs }, seeded };
  } finally {
    await drive?.dispose().catch((err) => console.error('bench: closing the tab driver failed', err));
    await s.close();
  }
}

const uptime = async (): Promise<string> => (await run('uptime')).stdout.trim();

test('benchmark', async () => {
  const settings = readSettings(
    process.env,
    ALL_CASES.map((c) => c.name),
    resolve(import.meta.dirname, '../../check-build/dist'),
  );
  if (settings.reportFrom) {
    const folder = resolve(settings.reportFrom);
    const saved = JSON.parse(await readFile(join(folder, 'results.json'), 'utf8')) as Results;
    await writeFile(join(folder, 'report.md'), `${renderReport(saved)}\n`);
    process.stdout.write(`${renderReport(saved)}\n`);
    return;
  }
  const startedAt = new Date();
  const folder = join(import.meta.dirname, '__output__', startedAt.toISOString().replace(/[:.]/g, '-'));
  await mkdir(folder, { recursive: true });
  const reference = settings.builds[0] as Build;
  const repeat: Build = { id: 'repeat', label: repeatLabel(reference.label), path: reference.path };
  const builds = [...settings.builds, repeat];
  // Round 0 in the order given, round 1 reversed: the reference is first and last, the repeat last and first.
  const order = [...builds, ...[...builds].reverse()];
  const server = await startFaviconServer();
  const uptimeStart = await uptime();
  process.stdout.write(
    `${settings.tabs} tabs, ${settings.runs} runs per build, ${order.length} sessions\nuptime: ${uptimeStart}\n`,
  );
  const sessions: SessionResult[] = [];
  const fixtures: Seeded[] = [];
  try {
    for (const [index, build] of order.entries()) {
      const outcome = await measureSession(settings, build, index, index < builds.length ? 0 : 1, folder, server);
      sessions.push(outcome.result);
      fixtures.push(outcome.seeded);
    }
  } finally {
    await server.close();
  }
  const first = fixtures[0] as Seeded;
  if (
    fixtures.some(
      (f) => f.grouped !== first.grouped || f.groups !== first.groups || f.loadedIds.length !== first.loadedIds.length,
    )
  ) {
    throw new Error('the sessions seeded different windows');
  }
  const results: Results = {
    startedAt: startedAt.toISOString(),
    minutes: (Date.now() - startedAt.getTime()) / 60000,
    tabs: settings.tabs,
    runsPerBuild: settings.runs,
    warmup: settings.warmup,
    fixture: {
      tabs: first.tabIds.length,
      loaded: first.loadedIds.length,
      grouped: first.grouped,
      groups: first.groups,
    },
    builds: builds.map((b) => ({ id: b.id, label: b.label })),
    primary: Object.fromEntries(
      ALL_CASES.filter((c) => settings.cases.includes(c.name)).map((c) => [c.name, c.primary]),
    ),
    uptime: { start: uptimeStart, end: await uptime() },
    sessions,
  };
  await writeFile(join(folder, 'results.json'), JSON.stringify(results));
  const report = renderReport(results);
  await writeFile(join(folder, 'report.md'), `${report}\n`);
  process.stdout.write(`${report}\n\nSaved in ${folder}\n`);
});
