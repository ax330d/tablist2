/**
 * Reads and checks the `BENCH_` settings before any Chrome starts: a wrong setting fails here, with its name, instead of
 * producing a passing timing for an empty or different fixture. Knows no case and no build; it is given their names.
 */
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { MIN_TABS } from './seedMany';

/**
 * One build of the extension to measure: an unpacked extension folder. `id` is the build's identity inside the run
 * (`b0`, `b1`, ... and `repeat` for the generated repeat of the reference): results and file names use it, never the label.
 */
export interface Build {
  id: string;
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

function integer(
  env: Record<string, string | undefined>,
  name: string,
  fallback: number,
  min: number,
  max: number,
): number {
  const raw = env[name];
  if (raw === undefined || raw === '') return fallback;
  const value = Number(raw.trim());
  if (!/^\d{1,15}$/.test(raw.trim()) || !Number.isSafeInteger(value))
    throw new Error(`${name} must be a whole number of at most 15 digits, not "${raw.slice(0, 40)}"`);
  if (value < min || value > max) throw new Error(`${name} must be from ${min} to ${max}, not ${value}`);
  return value;
}

/** `BENCH_PROFILE`: `1` (profile) or `0` or unset (not); anything else is a mistake that would silently switch it off. */
function profileSwitch(env: Record<string, string | undefined>): boolean {
  const raw = env['BENCH_PROFILE'];
  if (raw === undefined || raw === '' || raw === '0') return false;
  if (raw === '1') return true;
  throw new Error(`BENCH_PROFILE must be 1, 0 or unset, not "${raw.slice(0, 40)}"`);
}

/** The label of the generated repeat of the reference. */
export const repeatLabel = (reference: string): string => `${reference} (repeat)`;

/** The builds from `BENCH_BUILDS` (`label=folder;label=folder`); the default is the check build. */
function builds(env: Record<string, string | undefined>, defaultFolder: string): Build[] {
  const raw = env['BENCH_BUILDS'] ?? '';
  const parts = raw === '' ? [`current=${defaultFolder}`] : raw.split(';');
  const result = parts.map((part, i) => {
    const at = part.indexOf('=');
    const label = part.slice(0, at).trim();
    const folder = part.slice(at + 1).trim();
    if (at < 1 || folder === '') throw new Error(`BENCH_BUILDS: "${part}" is not label=folder`);
    if (label === '') throw new Error(`BENCH_BUILDS: "${part}" has a blank label`);
    // A label is shown in a table and must not need escaping.
    if (!/^[A-Za-z0-9 ._()+-]{1,40}$/.test(label))
      throw new Error(
        `BENCH_BUILDS: label "${label.slice(0, 40)}" must be 1 to 40 of letters, digits, space and . _ ( ) + -`,
      );
    const path = resolve(folder);
    if (!existsSync(join(path, 'manifest.json'))) throw new Error(`BENCH_BUILDS: ${path} has no manifest.json`);
    return { id: `b${i}`, label, path };
  });
  // The generated repeat takes part in the collision check: a label of the run is never another build's label.
  const labels = [...result.map((b) => b.label), repeatLabel(result[0]?.label ?? '')].map((l) => l.toLowerCase());
  if (new Set(labels).size !== labels.length)
    throw new Error(
      `BENCH_BUILDS: labels must differ (the reference's repeat is "${repeatLabel(result[0]?.label ?? '')}"), got ${labels.join(', ')}`,
    );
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
    tabs: integer(env, 'BENCH_TABS', 500, MIN_TABS, 5000),
    runs: integer(env, 'BENCH_RUNS', 15, 2, 1000),
    warmup: integer(env, 'BENCH_WARMUP', 2, 0, 100),
    cases: requested,
    builds: builds(env, defaultFolder),
    profile: profileSwitch(env),
    reportFrom,
  };
  if (settings.cases.length === 0) throw new Error('BENCH_CASES: no case to run');
  return settings;
}
