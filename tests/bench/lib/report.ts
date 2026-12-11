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
  /** The label of the build. */
  label: string;
  runs: Record<string, Metrics[]>;
}

/** A whole run. */
export interface Results {
  startedAt: string;
  minutes: number;
  tabs: number;
  runsPerBuild: number;
  warmup: number;
  fixture: { tabs: number; loaded: number; grouped: number; groups: number };
  /** Builds as labelled, the reference first; the last label is the held-out repeat of the reference. */
  labels: string[];
  /** The number shown per session for each case. */
  primary: Record<string, string>;
  uptime: { start: string; end: string };
  sessions: SessionResult[];
}

const fixed = (value: number): string => (Math.abs(value) >= 100 ? value.toFixed(0) : value.toFixed(1));
const cell = (s: Summary): string =>
  `${fixed(s.median)} (${fixed(s.p25)}-${fixed(s.p75)}; ${fixed(s.min)}-${fixed(s.max)})`;
const percent = (fraction: number | null): string =>
  fraction === null ? 'n/a' : `${fraction >= 0 ? '+' : ''}${(fraction * 100).toFixed(1)} %`;

/** A number about long tasks or long frames: shown as incidence and worst value, never as a median. */
const TAIL = /(^|\.)(longTask|longFrame)\.(count|maxMs)$/;

/** The values of `metric` over every session of `label` in `case`. */
function pooled(results: Results, label: string, name: string, metric: string): number[] {
  return results.sessions
    .filter((s) => s.label === label)
    .flatMap((s) => (s.runs[name] ?? []).map((run) => run[metric]))
    .map((v) => {
      if (v === undefined) throw new Error(`${label}/${name}: a run has no ${metric}`);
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
  const [reference, ...others] = results.labels as [string, ...string[]];
  const repeat = results.labels.at(-1) as string;
  const candidates = others.slice(0, -1);
  const names = metricNames(results, name);
  const lines = [`### ${name}`, ''];

  const head = ['number', reference, repeat, 'repeat vs reference', 'spread limit'];
  for (const c of candidates) head.push(c, `${c} vs ${reference}`, 'standing');
  lines.push(`| ${head.join(' | ')} |`, `|${'---|'.repeat(head.length)}`);
  for (const metric of names.filter((m) => !TAIL.test(m))) {
    const ref = summarize(pooled(results, reference, name, metric));
    const rep = summarize(pooled(results, repeat, name, metric));
    const limit = spreadLimit(ref, rep);
    const row = [
      metric,
      cell(ref),
      cell(rep),
      percent(relativeDifference(ref, rep)),
      limit === null ? 'n/a' : `${(limit * 100).toFixed(1)} %`,
    ];
    for (const c of candidates) {
      const summary = summarize(pooled(results, c, name, metric));
      const difference = relativeDifference(ref, summary);
      row.push(cell(summary), percent(difference), standing(difference, limit));
    }
    lines.push(`| ${row.join(' | ')} |`);
  }

  const prefixes = [...new Set(names.filter((m) => TAIL.test(m)).map((m) => m.replace(TAIL, '$1')))];
  lines.push('', `Long tasks and long frames (runs affected / runs, entries in all runs, longest), ${name}:`, '');
  lines.push('| stretch | build | long tasks | long frames |', '|---|---|---|---|');
  for (const prefix of prefixes) {
    for (const label of results.labels) {
      const part = (kind: string): string => {
        const counts = pooled(results, label, name, `${prefix}${kind}.count`);
        const worst = Math.max(...pooled(results, label, name, `${prefix}${kind}.maxMs`));
        const affected = counts.filter((c) => c > 0).length;
        return `${affected}/${counts.length} runs, ${counts.reduce((a, b) => a + b, 0)} entries, longest ${fixed(worst)} ms`;
      };
      lines.push(
        `| ${prefix === '' ? name : prefix.replace(/\.$/, '')} | ${label} | ${part('longTask')} | ${part('longFrame')} |`,
      );
    }
  }

  const primary = results.primary[name] as string;
  lines.push('', `${primary} per session, in the order the sessions ran (median of its runs):`, '');
  lines.push('| session | build | runs | median |', '|---|---|---|---|');
  for (const s of results.sessions) {
    const values = (s.runs[name] ?? []).map((r) => r[primary] as number);
    lines.push(`| ${s.index + 1} | ${s.label} | ${values.length} | ${fixed(summarize(values).median)} |`);
  }
  lines.push('');
  return lines;
}

/** The whole report. */
export function renderReport(results: Results): string {
  const order = results.sessions.map((s) => s.label).join(', ');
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
