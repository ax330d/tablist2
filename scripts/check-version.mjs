/**
 * Fails when the version or the minimum Chrome version is not the same everywhere it is written.
 *
 * - `version` in package.json and in src/manifest.json (AGENTS.md: "Version is the same in both").
 * - `browserslist` in package.json must be exactly `chrome >= N` with N equal to `minimum_chrome_version`
 *   in src/manifest.json: Parcel compiles for the browsers in `browserslist`
 *   (https://parceljs.org/features/targets/#package.json%23browserslist), and the manifest tells Chrome which versions may
 *   install the extension (https://developer.chrome.com/docs/extensions/reference/manifest/minimum-chrome-version).
 *   If they differ, the code is compiled for a browser the extension does not support, or the other way round.
 * - No other source of build targets: Parcel also reads `engines.browsers` and `targets` in package.json and a
 *   `.browserslistrc` file, and some of them override `browserslist`
 *   (https://parceljs.org/features/targets/#package.json%23engines), so each one fails here.
 * Does not build anything and has no dependencies.
 */
import { existsSync, readFileSync } from 'node:fs';

const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
const manifest = JSON.parse(readFileSync('src/manifest.json', 'utf8'));
const errors = [];

if (pkg.version !== manifest.version) {
  errors.push(`Version mismatch: package.json ${pkg.version}, src/manifest.json ${manifest.version}`);
}

const chromeTargets = (Array.isArray(pkg.browserslist) ? pkg.browserslist : []).map((query) =>
  /^chrome\s*>=\s*(\d+)$/i.exec(String(query).trim()),
);
if (chromeTargets.length !== 1 || chromeTargets[0] === null) {
  errors.push(
    `package.json browserslist must be exactly one "chrome >= N" entry, found ${JSON.stringify(pkg.browserslist)}`,
  );
} else if (chromeTargets[0][1] !== String(manifest.minimum_chrome_version)) {
  errors.push(
    `Chrome version mismatch: package.json browserslist says ${chromeTargets[0][1]}, ` +
      `src/manifest.json minimum_chrome_version says ${manifest.minimum_chrome_version}`,
  );
}

const otherTargets = [
  ['package.json engines.browsers', pkg.engines?.browsers !== undefined],
  ['package.json targets', pkg.targets !== undefined],
  ['.browserslistrc', existsSync('.browserslistrc')],
];
for (const [name, present] of otherTargets) {
  if (present) {
    errors.push(`${name} is another source of build targets; only package.json browserslist may set them`);
  }
}

for (const message of errors) console.error(message);
if (errors.length > 0) process.exit(1);
console.log(
  `Version ${pkg.version} and Chrome ${manifest.minimum_chrome_version} agree in package.json and src/manifest.json.`,
);
