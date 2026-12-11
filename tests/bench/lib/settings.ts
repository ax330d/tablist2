/**
 * Reads and checks the `BENCH_` settings before any Chrome starts: a wrong setting fails here, with its name, instead of
 * producing a passing timing for an empty or different fixture. Knows no case and no build; it is given their names.
 */
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { MIN_TABS } from './seedMany';

/** One build of the extension to measure: an unpacked extension folder. */
export interface Build {
  label: string;
  path: string;
}

/** The settings of a run, checked. */
export interface Settings {
  tabs: number;
  /** Timed runs per case and build, over its two sessions. */
  runs: number;
  /** Runs per case and session that are not counted. */
  warmup: number;
  cases: string[];
  /** The builds as given; the first is the reference. */
  builds: Build[];
  profile: boolean;
  /** A saved run to print again, without measuring. */
  reportFrom: string | undefined;
}

function integer(env: Record<string, string | undefined>, name: string, fallback: number, min: number): number {
  const raw = env[name];
  if (raw === undefined || raw === '') return fallback;
  if (!/^\d+$/.test(raw.trim())) throw new Error(`${name} must be a whole number, not "${raw}"`);
  const value = Number(raw);
  if (value < min) throw new Error(`${name} must be at least ${min}, not ${value}`);
  return value;
}

/** The builds from `BENCH_BUILDS` (`label=folder;label=folder`); the default is the check build. */
function builds(env: Record<string, string | undefined>, defaultFolder: string): Build[] {
  const raw = env['BENCH_BUILDS'] ?? '';
  const parts = raw === '' ? [`current=${defaultFolder}`] : raw.split(';');
  const result = parts.map((part) => {
    const at = part.indexOf('=');
    const label = part.slice(0, at).trim();
    const folder = part.slice(at + 1).trim();
    if (at < 1 || folder === '') throw new Error(`BENCH_BUILDS: "${part}" is not label=folder`);
    const path = resolve(folder);
    if (!existsSync(join(path, 'manifest.json'))) throw new Error(`BENCH_BUILDS: ${path} has no manifest.json`);
    return { label, path };
  });
  const labels = result.map((b) => b.label);
  if (new Set(labels).size !== labels.length)
    throw new Error(`BENCH_BUILDS: labels must differ, got ${labels.join(', ')}`);
  return result;
}

/**
 * Reads the settings from `env`. `caseNames` are the known cases (all run when `BENCH_CASES` is unset);
 * `defaultFolder` is the build used when `BENCH_BUILDS` is unset.
 */
export function readSettings(
  env: Record<string, string | undefined>,
  caseNames: string[],
  defaultFolder: string,
): Settings {
  const requested =
    (env['BENCH_CASES'] ?? '') === '' ? caseNames : (env['BENCH_CASES'] as string).split(',').map((c) => c.trim());
  const unknown = requested.filter((c) => !caseNames.includes(c));
  if (unknown.length > 0) throw new Error(`BENCH_CASES: unknown ${unknown.join(', ')}; known: ${caseNames.join(', ')}`);
  if (new Set(requested).size !== requested.length) throw new Error('BENCH_CASES: a case is listed twice');
  const reportFrom = env['BENCH_REPORT_FROM'] === '' ? undefined : env['BENCH_REPORT_FROM'];
  if (reportFrom !== undefined && !existsSync(join(resolve(reportFrom), 'results.json'))) {
    throw new Error(`BENCH_REPORT_FROM: ${resolve(reportFrom)} has no results.json`);
  }
  const settings: Settings = {
    tabs: integer(env, 'BENCH_TABS', 500, MIN_TABS),
    runs: integer(env, 'BENCH_RUNS', 15, 2),
    warmup: integer(env, 'BENCH_WARMUP', 2, 0),
    cases: requested,
    builds: builds(env, defaultFolder),
    profile: env['BENCH_PROFILE'] === '1',
    reportFrom,
  };
  if (settings.cases.length === 0) throw new Error('BENCH_CASES: no case to run');
  return settings;
}
