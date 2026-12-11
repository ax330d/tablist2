/**
 * Turns the numbers of a benchmark into Markdown tables: one table per case, one row per number. Knows the statistics
 * (stats.ts) and nothing of Chrome.
 */
import { isReal, noiseLimit, relativeDifference, summarize, type Summary } from './stats';

/** Per case, per number, the value of every timed run. */
export type Samples = Record<string, Record<string, number[]>>;

const fixed = (value: number): string => (Math.abs(value) >= 100 ? value.toFixed(0) : value.toFixed(1));

/** `median (p25 to p75; min to max)`. */
function cell(s: Summary): string {
  return `${fixed(s.median)} (${fixed(s.p25)}-${fixed(s.p75)}; ${fixed(s.min)}-${fixed(s.max)})`;
}

const percent = (fraction: number): string =>
  Number.isNaN(fraction) ? 'n/a (reference is 0)' : `${fraction >= 0 ? '+' : ''}${(fraction * 100).toFixed(1)} %`;

/**
 * The A-against-A table: two sessions of the same build, per number the two medians, their difference and the limit
 * (`noiseLimit`) that a difference between two builds must exceed.
 */
export function noiseTable(a1: Samples, a2: Samples): { text: string; noise: Record<string, Record<string, number>> } {
  const noise: Record<string, Record<string, number>> = {};
  const lines: string[] = [];
  for (const [name, metrics] of Object.entries(a1)) {
    lines.push(
      `### ${name}`,
      '',
      '| number | A1 median (p25-p75; min-max) | A2 | A2 against A1 |',
      '|---|---|---|---|',
    );
    noise[name] = {};
    for (const [metric, values] of Object.entries(metrics)) {
      const one = summarize(values);
      const two = summarize(a2[name]?.[metric] ?? []);
      const difference = relativeDifference(one, two);
      const limit = noiseLimit(one, two);
      (noise[name] as Record<string, number>)[metric] = limit;
      lines.push(
        `| ${metric} | ${cell(one)} | ${cell(two)} | ${percent(difference)} | ${(limit * 100).toFixed(1)} % |`,
      );
    }
    lines.push('');
  }
  return { text: lines.join('\n'), noise };
}

/**
 * The comparison table: one column per build, and for every build after the first the difference against the first,
 * marked "real" only when it exceeds the A-against-A difference of that number.
 */
export function compareTable(
  builds: { label: string; samples: Samples }[],
  noise: Record<string, Record<string, number>> | undefined,
): string {
  const [reference, ...others] = builds;
  if (!reference) return '';
  const lines: string[] = [];
  for (const [name, metrics] of Object.entries(reference.samples)) {
    const header = [
      '| number',
      `| ${reference.label}`,
      ...others.flatMap((b) => [`| ${b.label}`, `| ${b.label} against ${reference.label}`]),
      '|',
    ].join(' ');
    lines.push(`### ${name}`, '', header, `|${'---|'.repeat(1 + 1 + others.length * 2)}`);
    for (const [metric, values] of Object.entries(metrics)) {
      const base = summarize(values);
      const row = [`| ${metric}`, `| ${cell(base)}`];
      for (const other of others) {
        const summary = summarize(other.samples[name]?.[metric] ?? []);
        const difference = relativeDifference(base, summary);
        const limit = noise?.[name]?.[metric];
        const verdict = limit === undefined ? '' : isReal(difference, limit) ? ' REAL' : ' within noise';
        row.push(`| ${cell(summary)}`, `| ${percent(difference)}${verdict}`);
      }
      lines.push(`${row.join(' ')} |`);
    }
    lines.push('');
  }
  return lines.join('\n');
}
