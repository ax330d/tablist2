/**
 * Parcel namer plugin: keeps the new tab page's file name `newtab.html` in the build.
 *
 * Why: `docs/design.md` §4 names the page (`chrome_url_overrides.newtab: newtab.html`), and users can have
 * `chrome-extension://<id>/newtab.html` as a bookmark or start page. Parcel's web-extension transformer
 * adds the page named in the manifest as a normal dependency, so Parcel names it `newtab.<hash>.html`.
 * `options.html` keeps its name only because it is a second entry in the build command.
 *
 * Every other bundle returns `null`, which leaves the name to the next namer (`"..."` in `.parcelrc`).
 * Does not rename anything else and has no configuration.
 *
 * Plugin API: https://parceljs.org/plugin-system/namer/
 * Local plugins in .parcelrc: https://parceljs.org/features/plugins/
 */
const path = require('node:path');
const { Namer } = require('@parcel/plugin');

const NEW_TAB_SOURCE = path.join('src', 'newtab.html');
const NEW_TAB_NAME = 'newtab.html';

module.exports = new Namer({
  name({ bundle, options }) {
    const entry = bundle.getMainEntry();
    if (bundle.type !== 'html' || !entry) return null;
    return path.relative(options.projectRoot, entry.filePath) === NEW_TAB_SOURCE ? NEW_TAB_NAME : null;
  },
});
