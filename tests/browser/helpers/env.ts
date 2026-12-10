/**
 * Reading numbers from the environment for the browser test run (`TABLIST_SLOW`, `TABLIST_SHOW_DELAY`). Does not
 * know what the numbers do (see session.ts).
 */

/** The allowed values of a setting: `min` is the smallest accepted number. */
export interface NumberDomain {
  min: number;
}

/**
 * A number from the environment, or `fallback` when it is not set or empty. Anything else that is not a finite number
 * inside the domain stops the run before Chrome is launched, so that a mistyped value cannot reach Chrome as `NaN`,
 * or silently switch a stress mode off (a rate below 1 and a negative delay do nothing). The value is trimmed first;
 * a value of only spaces is an error, not 0.
 * In zsh `m="TABLIST_SLOW=6 TABLIST_SHOW_DELAY=300"; env $m` passes one word, so `TABLIST_SLOW` becomes
 * "6 TABLIST_SHOW_DELAY=300", which is rejected here (docs/agent-lessons.md, "In zsh, `$var` is one word").
 * @param name - The variable, named in the error.
 * @param fallback - The value when the variable is unset or empty.
 * @param domain - The smallest number accepted.
 * @param env - Where to read from (the process environment by default).
 */
export function envNumber(
  name: string,
  fallback: number,
  domain: NumberDomain,
  env: Record<string, string | undefined> = process.env,
): number {
  const raw = env[name];
  if (raw === undefined || raw === '') return fallback;
  const text = raw.trim();
  const value = text === '' ? NaN : Number(text);
  if (!Number.isFinite(value)) throw new Error(`${name} must be a number, not "${raw}"`);
  if (value < domain.min) throw new Error(`${name} must be at least ${domain.min}, not ${value}`);
  return value;
}
