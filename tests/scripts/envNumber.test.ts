/**
 * `envNumber`, which reads `TABLIST_SLOW` and `TABLIST_SHOW_DELAY` for the browser test run: accepted values, defaults,
 * and the values that stop the run (not a number, below the minimum, the zsh one-word mistake).
 * Does not start Chrome or read the real process environment (each case passes its own environment).
 */
import { envNumber } from '../browser/helpers/env';

const read = (value: string | undefined, min = 1, fallback = 1) =>
  envNumber('TABLIST_SLOW', fallback, { min }, { TABLIST_SLOW: value });

describe('envNumber (the settings of the browser test run)', () => {
  it.each([
    [undefined, 1],
    ['', 1],
    ['6', 6],
    [' 6 ', 6],
    ['1', 1],
    ['2.5', 2.5],
  ])('reads %j as %s', (value, expected) => {
    expect(read(value)).toBe(expected);
  });

  it.each(['abc', 'NaN', 'Infinity', '-Infinity', '  ', '\t', '6x'])('rejects %j and names the variable', (value) => {
    expect(() => read(value)).toThrow(/^TABLIST_SLOW must be a number, not /);
  });

  it('rejects the zsh mistake: `env $m` with m="TABLIST_SLOW=6 TABLIST_SHOW_DELAY=300" is one word', () => {
    expect(() => read('6 TABLIST_SHOW_DELAY=300')).toThrow(
      /TABLIST_SLOW must be a number, not "6 TABLIST_SHOW_DELAY=300"/,
    );
  });

  it.each(['0', '0.5', '-3'])(
    'rejects a rate of %s: below 1 it would switch the slowing off without a word',
    (value) => {
      expect(() => read(value, 1)).toThrow(/TABLIST_SLOW must be at least 1/);
    },
  );

  it('accepts a delay of 0 and rejects a negative delay', () => {
    expect(envNumber('TABLIST_SHOW_DELAY', 0, { min: 0 }, { TABLIST_SHOW_DELAY: '0' })).toBe(0);
    expect(() => envNumber('TABLIST_SHOW_DELAY', 0, { min: 0 }, { TABLIST_SHOW_DELAY: '-300' })).toThrow(
      /TABLIST_SHOW_DELAY must be at least 0, not -300/,
    );
  });
});
