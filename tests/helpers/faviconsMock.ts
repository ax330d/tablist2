/**
 * Replacement for `src/js/lib/Favicons.ts` in tests: the real handler needs a canvas, which jsdom does not have.
 * Use: `jest.mock('<path>/Favicons', () => jest.requireActual('<path>/tests/helpers/faviconsMock').faviconsMock());`
 */
export function faviconsMock() {
  return {
    FaviconHandler: jest.fn().mockImplementation(() => ({
      faviconURL: jest.fn().mockResolvedValue(''),
      analyzeColor: jest.fn().mockResolvedValue({ white: false, black: false }),
    })),
  };
}
