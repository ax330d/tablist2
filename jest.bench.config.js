/**
 * Jest configuration of the benchmark (`npm run bench`): real Chrome through Puppeteer, run by hand, never by
 * `npm test`, `npm run check`, `npm run test:browser` or CI. Same ES-module setup as jest.browser.config.js.
 */
module.exports = {
  preset: 'ts-jest/presets/default-esm',
  testEnvironment: 'node',
  testMatch: ['<rootDir>/tests/bench/**/*.bench.ts'],
  // Chrome profile folders are named and cleaned up by the browser tests' hooks.
  globalSetup: '<rootDir>/tests/browser/helpers/globalSetup.ts',
  globalTeardown: '<rootDir>/tests/browser/helpers/globalTeardown.ts',
  maxWorkers: 1,
  // A full run seeds hundreds of tabs and measures for many minutes; a hang still ends, after three hours.
  testTimeout: 3 * 60 * 60 * 1000,
};
