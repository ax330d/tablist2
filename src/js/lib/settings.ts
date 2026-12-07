/**
 * Reads stored settings safely. A value read from `chrome.storage.sync` can be missing, from an older version or of
 * the wrong type (docs/design.md §3.1); each key is checked on its own and falls back to its `DEFAULT_OPTIONS` value.
 * Does not write anything back: settings change only when the user changes them. Does not know about the pages.
 */
import { DEFAULT_OPTIONS, KEY_OPTIONS, type Options } from './constants';

/** `#rrggbb`, the colour format of docs/design.md §3.1. */
const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;

const isBoolean = (v: unknown): v is boolean => typeof v === 'boolean';
const isFiniteNumber = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isColor = (v: unknown): v is string => typeof v === 'string' && HEX_COLOR.test(v);
const isString = (v: unknown): v is string => typeof v === 'string';
const oneOf =
  <T extends string>(...values: T[]) =>
  (v: unknown): v is T =>
    typeof v === 'string' && (values as string[]).includes(v);

/** One type check per key, from the table in docs/design.md §3.1. */
const RULES: { [K in keyof Options]: (v: unknown) => v is Options[K] } = {
  show_full_url: isBoolean,
  show_full_title: isBoolean,
  hide_tablist: isBoolean,
  keep_one_tablist: isBoolean,
  sync_group_folding: isBoolean,
  title_font_size: isFiniteNumber,
  info_font_size: isFiniteNumber,
  light_radius: isFiniteNumber,
  light_from_color: isColor,
  light_to_color: isColor,
  dark_radius: isFiniteNumber,
  dark_from_color: isColor,
  dark_to_color: isColor,
  show_group_tab_count: isBoolean,
  discard_old_tabs: isFiniteNumber,
  selected_style: oneOf('square_style', 'round_style'),
  theme_switch: oneOf('follow_os', 'dark_mode', 'light_mode'),
  compact_view: isBoolean,
  invert_favicons: isBoolean,
  focus_color: isColor,
  timestamp_format: isString,
};

/** Tells whether `key` is one of the 21 stored settings. */
export function isOptionKey(key: string): key is keyof Options {
  return KEY_OPTIONS.includes(key);
}

/**
 * Checks one stored value.
 * @param key - The setting.
 * @param value - What storage holds for it (anything).
 * @returns `value` if it has the type of `key`, else the default for `key`.
 */
export function validOption<K extends keyof Options>(key: K, value: unknown): Options[K] {
  return RULES[key](value) ? (value as Options[K]) : DEFAULT_OPTIONS[key];
}

/**
 * Builds a complete settings object from what `chrome.storage.sync.get` returned.
 * @param stored - The stored items; anything, including `undefined`.
 * @returns A new object with every key; `DEFAULT_OPTIONS` itself is never returned or changed.
 */
export function parseOptions(stored: unknown): Options {
  const source = typeof stored === 'object' && stored !== null ? (stored as Record<string, unknown>) : {};
  const options = { ...DEFAULT_OPTIONS };
  for (const key of KEY_OPTIONS as Array<keyof Options>) {
    (options[key] as Options[typeof key]) = validOption(key, source[key]);
  }
  return options;
}

/**
 * Applies a `storage.onChanged` change set to `options`, in place.
 * A removed key (no `newValue`) goes back to its default; an unknown key is skipped and the rest are still applied.
 * @param options - The page's settings.
 * @param changes - The `changes` argument of `chrome.storage.onChanged`.
 * @returns The known keys that were in `changes`, and the unknown keys, so the caller can re-render and log.
 */
export function applyOptionChanges(
  options: Options,
  changes: { [key: string]: chrome.storage.StorageChange },
): { applied: Array<keyof Options>; unknown: string[] } {
  const applied: Array<keyof Options> = [];
  const unknown: string[] = [];
  for (const [key, change] of Object.entries(changes)) {
    if (!isOptionKey(key)) {
      unknown.push(key);
      continue;
    }
    (options[key] as Options[typeof key]) = validOption(key, change?.newValue);
    applied.push(key);
  }
  return { applied, unknown };
}

/**
 * Which value of each setting a page has seen last, so that an older answer never replaces a newer one. Chrome gives
 * no order between a page's own write finishing, the `storage.onChanged` event of that write (its echo), a change
 * made on another page and the page's first read. Every change the page learns of by `onChanged` (`observe`) and every
 * write it starts (`begin`) moves a per-key counter; the result of an earlier read or write is applied only while its
 * counter is unchanged (`isCurrent`, `mergeRead`). The newer value is then already in place, put there by the event.
 */
export class OptionRevisions {
  private revisions = new Map<keyof Options, number>();
  private observed = new Set<keyof Options>();
  private counter = 0;

  /** Records that `onChanged` reported new values for `keys`; the caller has already applied them. */
  public observe(keys: Iterable<keyof Options>): void {
    for (const key of keys) {
      this.revisions.set(key, ++this.counter);
      this.observed.add(key);
    }
  }

  /** Whether `onChanged` ever reported a value for `key` to this page. */
  public wasObserved(key: keyof Options): boolean {
    return this.observed.has(key);
  }

  /** Marks the start of this page's write of `key`; returns the token that its completion presents to `isCurrent`. */
  public begin(key: keyof Options): number {
    this.revisions.set(key, ++this.counter);
    return this.counter;
  }

  /** Whether nothing was observed or begun for `key` since `token` was given out. */
  public isCurrent(key: keyof Options, token: number): boolean {
    return this.revisions.get(key) === token;
  }

  /**
   * Puts the result of the first read into `options`, except for keys whose newer value an event already put there.
   * @param options - The page's settings, in place.
   * @param read - What the read returned, as `parseOptions` made it.
   */
  public mergeRead(options: Options, read: Options): void {
    for (const key of KEY_OPTIONS as Array<keyof Options>) {
      if (!this.observed.has(key)) (options[key] as Options[typeof key]) = read[key];
    }
  }
}
