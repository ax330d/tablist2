/**
 * Jest configuration of the browser smoke tests (`npm run test:browser`): real Chrome through Puppeteer, no jsdom, no
 * fakes. Kept apart from jest.config.js, which runs the fast unit tests of `npm run check` and ignores these files.
 */
module.exports = {
  // Puppeteer is an ES module only, so these tests run as ES modules: the npm script starts Jest with
  // `node --experimental-vm-modules` (https://jestjs.io/docs/ecmascript-modules) and ts-jest compiles to ESM
  // (https://kulshekhar.github.io/ts-jest/docs/guides/esm-support).
  preset: 'ts-jest/presets/default-esm',
  testEnvironment: 'node',
  testMatch: ['<rootDir>/tests/browser/**/*.test.ts'],
  // Fails a test whose pages logged an error or made a foreign request (see that file), and a run that leaves a
  // temporary Chrome profile behind (see the global hooks).
  setupFilesAfterEnv: ['<rootDir>/tests/browser/helpers/afterEachTest.ts'],
  globalSetup: '<rootDir>/tests/browser/helpers/globalSetup.ts',
  globalTeardown: '<rootDir>/tests/browser/helpers/globalTeardown.ts',
  // One browser at a time: the tests move focus and the active tab, which two browsers in parallel would not disturb,
  // but one browser per file already costs seconds, and a failing run is easier to read in order.
  maxWorkers: 1,
  // A cold Chrome start plus a page render is well under this; a hang fails with a clear timeout instead of waiting.
  testTimeout: 60000,
};
