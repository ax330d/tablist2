/**
 * The benchmark (`npm run bench`): real Chrome with hundreds of seeded tabs, timing opening a TabList page, a burst of tab
 * events and a mouse drag, for one or more builds of the extension. Run by hand, never by `npm run check` or CI.
 *
 * Environment:
 * - `BENCH_BUILDS`: builds to compare, `label=folder;label=folder` (unpacked extensions). Default: `current` = the
 *   check build. The first build is the reference.
 * - `BENCH_TABS`: tabs seeded in the window (default 500).
 * - `BENCH_RUNS`: timed runs per case and build (default 15, split over two sessions of each build).
 * - `BENCH_WARMUP`: runs per case and session that are not counted (default 2).
 * - `BENCH_CASES`: comma list of `open,reload,createClose,drag` (default all).
 * - `BENCH_NOISE_BUILD`: label of the build the A-against-A run uses (default: the first build).
 * - `BENCH_NOISE`: `0` skips the A-against-A run (two sessions of the first build), which otherwise comes first.
 * - `BENCH_PROFILE`: `1` also records one CPU profile per case and build (`.cpuprofile` plus top 20 by self time).
 * Results go to tests/bench/__output__/<time>/ (git-ignored).
 * Builds are compared with sessions in the order A1, B1, A2, B2, so a slow drift of the machine hits every build.
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { loadavg } from 'node:os';
import { join, resolve } from 'node:path';
import { startSession } from '../browser/helpers/session';
import { compareTable, noiseTable, type Samples } from './lib/report';
import { ALL_CASES, profileFile, writeTop, type Metrics } from './lib/scenarios';
import { seedMany } from './lib/seedMany';

const TABS = Number(process.env['BENCH_TABS'] ?? 500);
const RUNS = Number(process.env['BENCH_RUNS'] ?? 15);
const WARMUP = Number(process.env['BENCH_WARMUP'] ?? 2);
const PROFILE = process.env['BENCH_PROFILE'] === '1';
const CASES = (process.env['BENCH_CASES'] ?? ALL_CASES.map((c) => c.name).join(',')).split(',').map((name) => {
  const found = ALL_CASES.find((c) => c.name === name.trim());
  if (!found) throw new Error(`BENCH_CASES: no case "${name}"`);
  return found;
});

interface Build {
  label: string;
  path: string;
}

function parseBuilds(): Build[] {
  const raw = process.env['BENCH_BUILDS'];
  if (!raw) return [{ label: 'current', path: resolve(import.meta.dirname, '../../check-build/dist') }];
  return raw.split(';').map((part) => {
    const [label, path] = part.split('=');
    if (!label || !path) throw new Error(`BENCH_BUILDS: "${part}" is not label=folder`);
    return { label, path: resolve(path) };
  });
}

/** The runs of one session split in two, so the two sessions of a build give RUNS in all. */
const sessionRuns = [Math.ceil(RUNS / 2), Math.floor(RUNS / 2)] as const;

/** Runs every case in a fresh Chrome with `build` loaded, and adds the numbers to `into`. */
async function measureSession(build: Build, round: 0 | 1, into: Samples, folder: string): Promise<void> {
  process.env['TABLIST_EXTENSION_PATH'] = build.path;
  const started = Date.now();
  const s = await startSession();
  try {
    const seeded = await seedMany(s, TABS);
    process.stdout.write(
      `  ${build.label} session ${round + 1}: ${TABS} tabs seeded in ${((Date.now() - started) / 1000).toFixed(0)} s\n`,
    );
    for (const benchCase of CASES) {
      const ctx = { s, seeded };
      for (let i = 0; i < WARMUP; i++) await benchCase.run(ctx);
      for (let i = 0; i < sessionRuns[round]; i++) {
        const metrics: Metrics = await benchCase.run(ctx);
        const target = (into[benchCase.name] ??= {});
        for (const [name, value] of Object.entries(metrics)) (target[name] ??= []).push(value);
      }
      if (PROFILE && round === 0) {
        const file = await profileFile(folder, `${benchCase.name}-${build.label}`);
        await benchCase.run({
          ...ctx,
          profileTo: file,
          onProfile: (text) => void writeTop(file, text),
        });
      }
      process.stdout.write(
        `  ${build.label} session ${round + 1}: ${benchCase.name} done (${((Date.now() - started) / 1000).toFixed(0)} s)\n`,
      );
    }
  } finally {
    await s.close();
  }
}

/** Sessions in the order A1, B1, A2, B2 (each build once per round). */
async function measureBuilds(builds: Build[], folder: string): Promise<Samples[]> {
  const results = builds.map((): Samples => ({}));
  for (const round of [0, 1] as const) {
    for (const [i, build] of builds.entries()) await measureSession(build, round, results[i] as Samples, folder);
  }
  return results;
}

test('benchmark', async () => {
  const startedAt = new Date();
  const folder = join(import.meta.dirname, '__output__', startedAt.toISOString().replace(/[:.]/g, '-'));
  await mkdir(folder, { recursive: true });
  const builds = parseBuilds();
  const header = `${TABS} tabs, ${RUNS} timed runs (+${WARMUP} warm-up per session), load average at start ${loadavg()
    .map((l) => l.toFixed(2))
    .join(' ')}`;
  const report: string[] = [`# TabList benchmark, ${startedAt.toISOString()}`, '', header, ''];
  process.stdout.write(`${header}\n`);

  let noise: Record<string, Record<string, number>> | undefined;
  if (process.env['BENCH_NOISE'] !== '0') {
    const label = process.env['BENCH_NOISE_BUILD'];
    const reference = (label ? builds.find((b) => b.label === label) : builds[0]) as Build | undefined;
    if (!reference) throw new Error(`BENCH_NOISE_BUILD: no build "${label}"`);
    process.stdout.write('A against A\n');
    const [a1, a2] = await measureBuilds(
      [
        { label: 'A1', path: reference.path },
        { label: 'A2', path: reference.path },
      ],
      folder,
    );
    const table = noiseTable(a1 as Samples, a2 as Samples);
    noise = table.noise;
    report.push(`## A against A (two sessions of ${reference.label})`, '', table.text);
    await writeFile(join(folder, 'noise.json'), JSON.stringify({ a1, a2 }));
  }
  if (builds.length > 1 || process.env['BENCH_NOISE'] === '0') {
    process.stdout.write('Builds\n');
    const results = await measureBuilds(builds, folder);
    report.push(
      '## Builds',
      '',
      compareTable(
        builds.map((b, i) => ({ label: b.label, samples: results[i] as Samples })),
        noise,
      ),
    );
    await writeFile(
      join(folder, 'builds.json'),
      JSON.stringify(Object.fromEntries(builds.map((b, i) => [b.label, results[i]]))),
    );
  }
  report.push(
    `Load average at end ${loadavg()
      .map((l) => l.toFixed(2))
      .join(' ')}; whole run ${((Date.now() - startedAt.getTime()) / 60000).toFixed(1)} min`,
  );
  await writeFile(join(folder, 'report.md'), `${report.join('\n')}\n`);
  process.stdout.write(`${report.join('\n')}\n\nSaved in ${folder}\n`);
});
