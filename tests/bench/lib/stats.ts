/**
 * The statistics of the benchmark: median and spread of a list of runs, and how a difference between two builds is read
 * against the difference the same method finds between two sessions of one build. Knows nothing of Chrome or of TabList.
 */

/** What is reported for one number over many runs. */
export interface Summary {
  min: number;
  p25: number;
  median: number;
  p75: number;
  max: number;
  /** Runs summarised. */
  runs: number;
}

/** The value at `fraction` (0 to 1) of an ascending list, by linear interpolation between neighbours. */
function quantile(sorted: number[], fraction: number): number {
  const position = (sorted.length - 1) * fraction;
  const below = Math.floor(position);
  const above = Math.ceil(position);
  return (sorted[below] as number) + ((sorted[above] as number) - (sorted[below] as number)) * (position - below);
}

/** Median, quartiles and extremes of `values`. Throws on no values or a value that is not a finite number. */
export function summarize(values: number[]): Summary {
  if (values.length === 0) throw new Error('summarize: no values');
  if (values.some((v) => !Number.isFinite(v))) throw new Error(`summarize: not a finite number in ${values}`);
  const sorted = [...values].sort((a, b) => a - b);
  return {
    min: quantile(sorted, 0),
    p25: quantile(sorted, 0.25),
    median: quantile(sorted, 0.5),
    p75: quantile(sorted, 0.75),
    max: quantile(sorted, 1),
    runs: sorted.length,
  };
}

/**
 * How far the median of `other` is from the median of `reference`, as a fraction of the reference (0.1 = 10 % more).
 * 0 when both medians are 0; null when only the reference's is 0 (no fraction exists).
 */
export function relativeDifference(reference: Summary, other: Summary): number | null {
  if (reference.median === 0) return other.median === 0 ? 0 : null;
  return (other.median - reference.median) / reference.median;
}

/** The middle half of the runs (p75 minus p25) as a fraction of the median: how much one build varies from run to run. */
function relativeSpread(s: Summary): number {
  return s.median === 0 ? 0 : (s.p75 - s.p25) / s.median;
}

/**
 * The difference this run finds for one number between two sessions-worth of the same build (the repeat of the
 * reference): the larger of the difference between the two medians and the spread of either. Null when the repeat's
 * difference has no fraction (the reference's median is 0 and the repeat's is not).
 */
export function spreadLimit(reference: Summary, repeat: Summary): number | null {
  const between = relativeDifference(reference, repeat);
  if (between === null) return null;
  return Math.max(Math.abs(between), relativeSpread(reference), relativeSpread(repeat));
}

/** How a difference stands against the spread of this run. It is not a test of significance. */
export type Standing =
  "over this run's spread" | "within this run's spread" | 'no fraction (reference is 0)' | 'no spread known';

/** Reads `difference` (see `relativeDifference`) against `limit` (see `spreadLimit`). */
export function standing(difference: number | null, limit: number | null): Standing {
  if (difference === null) return 'no fraction (reference is 0)';
  if (limit === null) return 'no spread known';
  return Math.abs(difference) > limit ? "over this run's spread" : "within this run's spread";
}
