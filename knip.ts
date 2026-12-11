import type { KnipConfig } from 'knip';

const config: KnipConfig = {
  // Entry points: Specify the starting points for Knip's analysis
  entry: [
    'src/newtab.html',
    'src/options.html',
    'src/js/newTabPage.ts',
    'src/js/optionsPage.ts',
    // Loaded by <script src="js/theme-preload.ts"> in newtab.html and options.html, which knip does not follow
    'src/js/theme-preload.ts',
    // The browser tests (npm run test:browser): Jest finds the test files by the pattern of jest.browser.config.js,
    // which knip's Jest plugin does not read; the setup and global hooks are named in that config
    'tests/browser/**/*.test.ts',
    'tests/browser/helpers/afterEachTest.ts',
    'tests/browser/helpers/globalSetup.ts',
    'tests/browser/helpers/globalTeardown.ts',
    // The benchmark (npm run bench), found by the pattern of jest.bench.config.js
    'tests/bench/**/*.bench.ts',
  ],
  // Project files: Define which files to analyze for unused code
  project: [
    'src/**/*.ts', // Include all TypeScript files in src/
    'tests/browser/**/*.ts', // The browser tests and their helpers: dead helpers and unused exports show up here
    'tests/bench/**/*.ts',
  ],
  // Dependencies used only through config files or the compiler, never imported
  ignoreDependencies: [
    'posthtml-doctype', // plugin named in .posthtmlrc, loaded by Parcel
    'posthtml-include', // plugin named in .posthtmlrc, loaded by Parcel
    // Plugins of the `data-url:` pipeline in @parcel/config-default. That package lists them under "parcelDependencies",
    // and Parcel installs them on demand and edits package.json (seen on the first build with `data-url:`).
    // They are declared, so a build needs no network. https://parceljs.org/features/bundle-inlining/
    '@parcel/optimizer-data-url',
    '@parcel/transformer-inline-string',
    // `import x from 'data-url:...'` is a Parcel scheme, not a package; knip reads the scheme as a package name
    // https://parceljs.org/features/bundle-inlining/
    'data-url',
  ],
  // "..." in .parcelrc "namers" means "the namers of the extended config", not a module
  // https://parceljs.org/features/plugins/#namers
  ignoreUnresolved: ['...'],
};

export default config;
