import { getOptionValue } from '../../../src/js/lib/optionsForm';
import { DEFAULT_OPTIONS } from '../../../src/js/lib/constants';

jest.mock('../../../src/js/lib/logging', () => jest.requireActual('../../helpers/loggingMock').loggingMock());

/** Puts one input on the page; the id `light-radius` maps to the option `light_radius`. */
function input(type: string, value: string): void {
  document.body.innerHTML = `<input type="${type}" id="light-radius" />`;
  (document.getElementById('light-radius') as HTMLInputElement).value = value;
}

describe('getOptionValue for number and range fields (N3)', () => {
  it.each([
    ['number', '5', 5],
    ['number', '0', 0],
    ['range', '0', 0],
    ['range', '2.5', 2.5],
    ['number', '', DEFAULT_OPTIONS.light_radius],
    ['number', 'abc', DEFAULT_OPTIONS.light_radius],
  ])('%s field holding "%s" gives %s', (type, text, expected) => {
    input(type, text);
    expect(getOptionValue('light-radius')).toBe(expected);
  });

  it('keeps an empty text field at its default, and a typed value as is', () => {
    input('text', '');
    expect(getOptionValue('light-radius')).toBe(DEFAULT_OPTIONS.light_radius);
    input('text', '#abcdef');
    expect(getOptionValue('light-radius')).toBe('#abcdef');
  });
});
