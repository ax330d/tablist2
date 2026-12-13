/**
 * Replacement for `src/js/lib/logging.ts` in tests: every export exists (the real module has `DEBUG`, which partial mocks used to leave out) and `logError` / `logInfo` are spies.
 * Use: `jest.mock('<path>/logging', () => jest.requireActual('<path>/tests/helpers/loggingMock').loggingMock());`
 */
export function loggingMock() {
  return {
    DEBUG: false,
    logError: jest.fn(),
    logInfo: jest.fn(),
  };
}
