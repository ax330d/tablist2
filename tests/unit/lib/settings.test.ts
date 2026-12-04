import { DEFAULT_OPTIONS, KEY_OPTIONS, type Options } from '../../../src/js/lib/constants';
import { applyOptionChanges, isOptionKey, parseOptions, validOption } from '../../../src/js/lib/settings';

const defaultsBefore = JSON.stringify(DEFAULT_OPTIONS);
afterEach(() => expect(JSON.stringify(DEFAULT_OPTIONS)).toBe(defaultsBefore));

/** key, a value of the right type that differs from the default, values that must fall back. */
const CASES: Array<[keyof Options, unknown, unknown[]]> = [
  ['show_full_url', true, ['true', 1, null, {}]],
  ['hide_tablist', true, [0, 'x', null]],
  ['compact_view', true, [undefined, null]],
  ['title_font_size', 2.5, ['2', NaN, Infinity, null, true]],
  ['light_radius', 0, ['45', NaN, -Infinity, null]],
  ['discard_old_tabs', 7, ['7', null]],
  ['light_from_color', '#00ff00', ['red', '#fff', '#12345', '#1234567', '00ff00', 12, null]],
  ['dark_to_color', '#AABBCC', ['#gggggg', '', null]],
  ['focus_color', '#112233', ['rgb(1,2,3)', null]],
  ['selected_style', 'round_style', ['round', 'square', 1, null]],
  ['theme_switch', 'dark_mode', ['dark', 'neon', 0, null]],
  ['timestamp_format', 'yyyy', [5, null, {}]],
];

describe('validOption', () => {
  it.each(CASES)('%s: keeps a value of the right type (including 0 and false)', (key, good) => {
    expect(validOption(key, good)).toBe(good);
  });

  it.each(CASES.flatMap(([key, , bad]) => bad.map((b) => [key, b] as const)))(
    '%s: %p falls back to the default',
    (key, bad) => {
      expect(validOption(key, bad)).toBe(DEFAULT_OPTIONS[key]);
    },
  );

  it('keeps 0 for a number key and false for a boolean key', () => {
    expect(validOption('light_radius', 0)).toBe(0);
    expect(validOption('title_font_size', 0)).toBe(0);
    expect(validOption('show_full_url', false)).toBe(false);
  });
});

describe('parseOptions', () => {
  it.each([[undefined], [null], ['text'], [42], [[]], [{}]])('gives the defaults for %p', (stored) => {
    expect(parseOptions(stored)).toEqual(DEFAULT_OPTIONS);
  });

  it('returns a new object, so changing it cannot change DEFAULT_OPTIONS', () => {
    const options = parseOptions(undefined);
    expect(options).not.toBe(DEFAULT_OPTIONS);
    options.show_full_url = true;
    expect(DEFAULT_OPTIONS.show_full_url).toBe(false);
  });

  it('falls back per key: a bad key does not spoil the good ones', () => {
    const options = parseOptions({ title_font_size: 'big', show_full_url: true, light_from_color: null, extra: 1 });
    expect(options.title_font_size).toBe(DEFAULT_OPTIONS.title_font_size);
    expect(options.show_full_url).toBe(true);
    expect(options.light_from_color).toBe(DEFAULT_OPTIONS.light_from_color);
    expect(options).not.toHaveProperty('extra');
  });

  it('has exactly the 21 keys of docs/design.md §3.1', () => {
    expect(Object.keys(parseOptions({})).sort()).toEqual([...KEY_OPTIONS].sort());
    expect(KEY_OPTIONS).toHaveLength(21);
  });
});

describe('applyOptionChanges', () => {
  const change = (c: Record<string, Partial<chrome.storage.StorageChange>>) =>
    c as Record<string, chrome.storage.StorageChange>;

  it('applies known keys, skips unknown ones and carries on after them', () => {
    const options = parseOptions({});
    const result = applyOptionChanges(
      options,
      change({ nope: { newValue: 1 }, show_full_title: { newValue: true }, light_radius: { newValue: 0 } }),
    );
    expect(result).toEqual({ applied: ['show_full_title', 'light_radius'], unknown: ['nope'] });
    expect(options.show_full_title).toBe(true);
    expect(options.light_radius).toBe(0);
  });

  it('resets a removed key and a bad value to the default', () => {
    const options = parseOptions({ title_font_size: 3, theme_switch: 'dark_mode' });
    applyOptionChanges(options, change({ title_font_size: { oldValue: 3 }, theme_switch: { newValue: 'neon' } }));
    expect(options.title_font_size).toBe(DEFAULT_OPTIONS.title_font_size);
    expect(options.theme_switch).toBe(DEFAULT_OPTIONS.theme_switch);
  });
});

describe('isOptionKey', () => {
  it('accepts stored keys only', () => {
    expect(isOptionKey('theme_switch')).toBe(true);
    expect(isOptionKey('toString')).toBe(false);
    expect(isOptionKey('constructor')).toBe(false);
  });
});
