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
  ],
  // Project files: Define which files to analyze for unused code
  project: [
    'src/**/*.ts', // Include all TypeScript files in src/
  ],
  // Dependencies used only through config files or the compiler, never imported
  ignoreDependencies: [
    'posthtml-doctype', // plugin named in .posthtmlrc, loaded by Parcel
    'posthtml-include', // plugin named in .posthtmlrc, loaded by Parcel
  ],
};

export default config;
