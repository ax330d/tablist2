/**
 * The statistics of the benchmark: median and spread of a list of runs, and the A-against-A rule. Knows nothing of
 * Chrome or of TabList.
 */

/** What is reported for one number over many runs. */
export interface Summary {
  min: number;
  p25: number;
  median: number;
  p75: number;
  max: number;
  runs: number;
}

/** The value at `fraction` (0 to 1) of an ascending list, by linear interpolation between neighbours. */
function quantile(sorted: number[], fraction: number): number {
  if (sorted.length === 0) throw new Error('quantile of no values');
  const position = (sorted.length - 1) * fraction;
  const below = Math.floor(position);
  const above = Math.ceil(position);
  return (sorted[below] as number) + ((sorted[above] as number) - (sorted[below] as number)) * (position - below);
}

/** Median, quartiles and extremes of `values`. Throws on no values or a value that is not a finite number. */
export function summarize(values: number[]): Summary {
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

/** How far the median of `other` is from the median of `reference`, as a fraction of the reference (0.1 = 10 % more). */
export function relativeDifference(reference: Summary, other: Summary): number {
  if (reference.median === 0) return other.median === 0 ? 0 : Number.NaN;
  return (other.median - reference.median) / reference.median;
}

/** The middle half of the runs (p75 minus p25) as a fraction of the median: how much one build varies from run to run. */
function relativeSpread(s: Summary): number {
  return s.median === 0 ? 0 : (s.p75 - s.p25) / s.median;
}

/**
 * The difference the A-against-A run finds for one number: the larger of the difference between the medians of the two
 * sessions and the spread of either session. A difference between builds must exceed it to count.
 */
export function noiseLimit(first: Summary, second: Summary): number {
  return Math.max(Math.abs(relativeDifference(first, second)), relativeSpread(first), relativeSpread(second));
}

/**
 * A difference between two builds counts as real only when it is larger than the one the same method finds between two
 * sessions of one build (the A-against-A run, see `noiseLimit`), as a fraction.
 */
export function isReal(difference: number, noise: number): boolean {
  return Number.isFinite(noise) && (Number.isNaN(difference) || Math.abs(difference) > noise);
}
