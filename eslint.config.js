const tsPlugin = require('@typescript-eslint/eslint-plugin');
const tsParser = require('@typescript-eslint/parser');

module.exports = [
  {
    files: ['src/**/*.ts', 'tests/**/*.ts'],
    languageOptions: {
      parser: tsParser,
      parserOptions: {
        ecmaVersion: 2022,
        sourceType: 'module',
        // Typed linting for the rules that need type information
        // https://typescript-eslint.io/packages/parser#projectservice
        projectService: true,
        tsconfigRootDir: __dirname,
      },
    },
    plugins: {
      '@typescript-eslint': tsPlugin,
    },
    rules: {
      // ONLY enable rules that catch actual bugs/errors
      // NO style or formatting rules - let formatters handle those

      // Catch unused variables (potential dead code)
      '@typescript-eslint/no-unused-vars': [
        'warn',
        {
          argsIgnorePattern: '^_',
          varsIgnorePattern: '^_',
          caughtErrorsIgnorePattern: '^_',
        },
      ],

      // Catch missing awaits on promises (common bug)
      '@typescript-eslint/no-floating-promises': 'error',

      // Catch promise misuse
      '@typescript-eslint/no-misused-promises': 'error',

      // Catch unreachable code
      'no-unreachable': 'error',

      // Catch constant conditions in loops/ifs
      'no-constant-condition': 'warn',

      // Catch duplicate case labels
      'no-duplicate-case': 'error',

      // Catch empty block statements
      'no-empty': 'warn',

      // No direct console calls in the shipped code: `logError` and `logInfo` (logging.ts) are the one place, so what
      // is logged, and whether page data is, can be reviewed in one file.
      'no-console': 'error',

      // Allow any type (sometimes necessary)
      '@typescript-eslint/no-explicit-any': 'off',

      // Don't require explicit return types
      '@typescript-eslint/explicit-function-return-type': 'off',
      '@typescript-eslint/explicit-module-boundary-types': 'off',
    },
  },
  {
    // logging.ts is the one module for the console; theme-preload.ts is a classic script that cannot import it.
    files: ['tests/**/*.ts', 'src/js/lib/logging.ts', 'src/js/theme-preload.ts'],
    rules: { 'no-console': 'off' },
  },
  {
    // Puppeteer's waits can need animation frames, which a page that is not shown never gets; the tests wait with
    // helpers/wait.ts, which polls with a timer (see its comment for which waits and where Puppeteer's code shows it).
    files: ['tests/browser/**/*.ts'],
    ignores: ['tests/browser/helpers/wait.ts'],
    rules: {
      'no-restricted-properties': [
        'error',
        { property: 'waitForFunction', message: 'Use waitUntil from helpers/wait.ts (timer polling).' },
        { property: 'waitForSelector', message: 'Use waitForElement or waitForRendered from helpers/wait.ts.' },
        { property: 'locator', message: 'A locator waits for animation frames; use waitUntil from helpers/wait.ts.' },
      ],
    },
  },
  {
    ignores: ['node_modules/**', 'dist/**', 'out/**', 'build/**', '**/*.js'],
  },
];
