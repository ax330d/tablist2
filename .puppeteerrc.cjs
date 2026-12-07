const { join } = require('node:path');

/**
 * Puppeteer configuration. The browser is installed into the repository, never into the home folder.
 * https://pptr.dev/guides/configuration (`cacheDirectory`)
 * @type {import('puppeteer').Configuration}
 */
module.exports = {
  cacheDirectory: join(__dirname, '.cache', 'puppeteer'),
};
