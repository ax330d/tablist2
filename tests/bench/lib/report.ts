/**
 * Turns the saved results of a benchmark (every session, in the order it ran, every run) into Markdown. Every number in the
 * report is computed here from the saved results, with one rule, so a saved run can be printed again and gives the same
 * report. Knows the statistics (stats.ts) and nothing of Chrome.
 */
import { relativeDifference, spreadLimit, standing, summarize, type Summary } from './stats';

/** The numbers of one run. */
export type Metrics = Record<string, number>;

/** One Chrome session: which build, when in the order, and its runs per case. */
export interface SessionResult {
  /** Position in the order the sessions ran, from 0. */
  index: number;
  /** The identity of the build (`BuildEntry.id`): sessions are pooled by it, never by label. */
  build: string;
  runs: Record<string, Metrics[]>;
}

/** A build of the run: its identity and the name shown in the report. */
interface BuildEntry {
  id: string;
  label: string;
}

/** A whole run. */
export interface Results {
  startedAt: string;
  minutes: number;
  tabs: number;
  runsPerBuild: number;
  warmup: number;
  fixture: { tabs: number; loaded: number; grouped: number; groups: number };
  /** The builds, the reference first; the last is the held-out repeat of the reference. */
  builds: BuildEntry[];
  /** The number shown per session for each case. */
  primary: Record<string, string>;
  uptime: { start: string; end: string };
  sessions: SessionResult[];
}

const labelOf = (results: Results, id: string): string => results.builds.find((b) => b.id === id)?.label ?? id;

const fixed = (value: number): string => (Math.abs(value) >= 100 ? value.toFixed(0) : value.toFixed(1));
const cell = (s: Summary): string =>
  `${fixed(s.median)} (${fixed(s.p25)}-${fixed(s.p75)}; ${fixed(s.min)}-${fixed(s.max)})`;
const percent = (fraction: number | null): string =>
  fraction === null ? 'n/a' : `${fraction >= 0 ? '+' : ''}${(fraction * 100).toFixed(1)} %`;

/** A number about long tasks or long frames: shown as incidence and worst value, never as a median. */
const TAIL = /(^|\.)(longTask|longFrame)\.(count|maxMs)$/;

/** A 0 or 1 per run (a run belongs to a group of slow runs): shown as runs over runs beside the medians, not as a median. */
const GROUP = /(^|\.)slowGroup$/;

/** The values of `metric` over every session of the build `id` in `case`. */
function pooled(results: Results, id: string, name: string, metric: string): number[] {
  return results.sessions
    .filter((s) => s.build === id)
    .flatMap((s) => (s.runs[name] ?? []).map((run) => run[metric]))
    .map((v) => {
      if (v === undefined) throw new Error(`${id}/${name}: a run has no ${metric}`);
      return v;
    });
}

function metricNames(results: Results, name: string): string[] {
  const first = results.sessions.find((s) => (s.runs[name]?.length ?? 0) > 0)?.runs[name]?.[0];
  if (!first) throw new Error(`report: no run of ${name}`);
  return Object.keys(first);
}

/**
 * The tables of one case: the numbers per build with the difference of each against the reference and where it stands
 * against this run's spread; the long tasks and frames as incidence; the primary number per session in running order.
 */
function caseSection(results: Results, name: string): string[] {
  const [reference, ...others] = results.builds as [BuildEntry, ...BuildEntry[]];
  const repeat = results.builds.at(-1) as BuildEntry;
  const candidates = others.slice(0, -1);
  const names = metricNames(results, name);
  const lines = [`### ${name}`, ''];

  const head = ['number', reference.label, repeat.label, 'repeat vs reference', 'spread limit'];
  for (const c of candidates) head.push(c.label, `${c.label} vs ${reference.label}`, 'standing');
  lines.push(`| ${head.join(' | ')} |`, `|${'---|'.repeat(head.length)}`);
  for (const metric of names.filter((m) => !TAIL.test(m) && !GROUP.test(m))) {
    const ref = summarize(pooled(results, reference.id, name, metric));
    const rep = summarize(pooled(results, repeat.id, name, metric));
    const limit = spreadLimit(ref, rep);
    const row = [
      metric,
      cell(ref),
      cell(rep),
      percent(relativeDifference(ref, rep)),
      limit === null ? 'n/a' : `${(limit * 100).toFixed(1)} %`,
    ];
    for (const c of candidates) {
      const summary = summarize(pooled(results, c.id, name, metric));
      const difference = relativeDifference(ref, summary);
      row.push(cell(summary), percent(difference), standing(difference, limit));
    }
    lines.push(`| ${row.join(' | ')} |`);
  }

  for (const metric of names.filter((m) => GROUP.test(m))) {
    lines.push('', `${metric} (runs in the slow group / runs, per build; see the case's description):`, '');
    lines.push('| build | runs in the group |', '|---|---|');
    for (const b of results.builds) {
      const values = pooled(results, b.id, name, metric);
      lines.push(`| ${b.label} | ${values.filter((v) => v > 0).length}/${values.length} |`);
    }
  }

  const prefixes = [...new Set(names.filter((m) => TAIL.test(m)).map((m) => m.replace(TAIL, '$1')))];
  lines.push('', `Long tasks and long frames (runs affected / runs, entries in all runs, longest), ${name}:`, '');
  lines.push('| stretch | build | long tasks | long frames |', '|---|---|---|---|');
  for (const prefix of prefixes) {
    for (const b of results.builds) {
      const part = (kind: string): string => {
        const counts = pooled(results, b.id, name, `${prefix}${kind}.count`);
        const worst = Math.max(...pooled(results, b.id, name, `${prefix}${kind}.maxMs`));
        const affected = counts.filter((c) => c > 0).length;
        return `${affected}/${counts.length} runs, ${counts.reduce((a, c) => a + c, 0)} entries, longest ${fixed(worst)} ms`;
      };
      lines.push(
        `| ${prefix === '' ? name : prefix === 'after.' ? `${name}.after` : prefix.replace(/\.$/, '')} | ${b.label} | ${part('longTask')} | ${part('longFrame')} |`,
      );
    }
  }

  const primary = results.primary[name] as string;
  lines.push('', `${primary} per session, in the order the sessions ran (median of its runs):`, '');
  lines.push('| session | build | runs | median |', '|---|---|---|---|');
  for (const s of results.sessions) {
    const values = (s.runs[name] ?? []).map((r) => r[primary] as number);
    lines.push(
      `| ${s.index + 1} | ${labelOf(results, s.build)} | ${values.length} | ${fixed(summarize(values).median)} |`,
    );
  }
  lines.push('');
  return lines;
}

/** The whole report. */
export function renderReport(results: Results): string {
  const order = results.sessions.map((s) => labelOf(results, s.build)).join(', ');
  const fixture = results.fixture;
  return [
    `# TabList benchmark, ${results.startedAt}`,
    '',
    `${results.tabs} tabs seeded (${fixture.loaded} loaded, ${fixture.grouped} in ${fixture.groups} groups), ${results.runsPerBuild} timed runs per build over two sessions, ${results.warmup} warm-up runs per case and session. Whole run ${results.minutes.toFixed(1)} min.`,
    `Session order: ${order}.`,
    `uptime before: ${results.uptime.start}`,
    `uptime after: ${results.uptime.end}`,
    '',
    `Cells are median (p25-p75; min-max) over the runs of all sessions of a build. "spread limit" is the larger of the difference between the reference and its repeat (the same build under another label, measured in the same run) and the p25-p75 spread of either; a build "over this run's spread" differs from the reference by more than that. It is an observation of this run, not a test of significance, and says nothing about any other run.`,
    '',
    ...Object.keys(results.primary).flatMap((name) => caseSection(results, name)),
  ].join('\n');
}
