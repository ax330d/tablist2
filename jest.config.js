module.exports = {
  preset: 'ts-jest',
  testEnvironment: 'jsdom',
  setupFilesAfterEnv: [
    'jest-webextension-mock',
    '<rootDir>/tests/helpers/setupFakeLocks.ts',
    '<rootDir>/tests/helpers/setupMatchMedia.ts',
  ],
  testMatch: ['**/tests/**/*.test.ts'],
  // Real-Chrome tests: run by `npm run test:browser` (jest.browser.config.js), not by `npm test`.
  testPathIgnorePatterns: ['/node_modules/', '/tests/browser/'],
  collectCoverageFrom: ['src/**/*.ts', '!src/**/*.d.ts', '!src/**/*.test.ts'],
  coverageDirectory: 'coverage',
  coverageReporters: ['text', 'lcov', 'html'],
  moduleNameMapper: {
    '^@/(.*)$': '<rootDir>/src/$1',
    // Parcel `data-url:` imports of the icons in src/assets/icons (see src/url-modules.d.ts)
    '^data-url:.*/([^/]+)$': '<rootDir>/src/assets/icons/$1',
  },
  transform: {
    // The tests of the build scripts use Node globals, which the root tsconfig keeps out of src/.
    '^.+/tests/scripts/.+\\.ts$': ['ts-jest', { tsconfig: '<rootDir>/tests/scripts/tsconfig.json' }],
    '^.+\\.ts$': 'ts-jest',
    '^.+\\.png$': '<rootDir>/tests/helpers/fileTransform.cjs',
    '^.+\\.html$': '<rootDir>/tests/helpers/textTransform.cjs',
  },
  moduleFileExtensions: ['ts', 'js', 'json'],
  testTimeout: 10000,
};
