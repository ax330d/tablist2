/**
 * Fails when the version or the minimum Chrome version is not the same everywhere it is written.
 *
 * - `version` in package.json and in src/manifest.json (AGENTS.md: "Version is the same in both").
 * - `targets.default.engines.browsers` in package.json must be exactly `chrome >= N` with N equal to
 *   `minimum_chrome_version` in src/manifest.json: Parcel compiles for these browsers, and the manifest tells Chrome
 *   which versions may install the extension (https://developer.chrome.com/docs/extensions/reference/manifest/minimum-chrome-version).
 *   If they differ, the code is compiled for a browser the extension does not support, or the other way round.
 * - Why `targets` and not `browserslist`: a page reached through the manifest (newtab.html) is built for
 *   `engines.browsers` only, but a command-line entry (options.html) also keeps `engines.node` from
 *   package.json, so the two pages got different environments and every file both use was built twice. A target-level
 *   `engines` overrides the top-level `engines` and `browserslist`
 *   (https://parceljs.org/features/targets/#engines), so both pages get one environment.
 *   The top-level `engines` field stays (AGENTS.md); the Parcel source is in
 *   @parcel/core TargetRequest.js and @parcel/transformer-webextension WebExtensionTransformer.js.
 * - No other source of build targets: `browserslist` and `engines.browsers` in package.json, a `.browserslistrc`
 *   file, any target other than `default`, and any other key under `default` or under its `engines` fail here
 *   (https://parceljs.org/features/targets/#package.json%23browserslist).
 * Does not build anything and has no dependencies.
 */
import { existsSync, readFileSync } from 'node:fs';

const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
const manifest = JSON.parse(readFileSync('src/manifest.json', 'utf8'));
const errors = [];

if (pkg.version !== manifest.version) {
  errors.push(`Version mismatch: package.json ${pkg.version}, src/manifest.json ${manifest.version}`);
}

const defaultTarget = pkg.targets?.default;
const queries = defaultTarget?.engines?.browsers;
const chromeTargets = (Array.isArray(queries) ? queries : []).map((query) =>
  /^chrome\s*>=\s*(\d+)$/i.exec(String(query).trim()),
);
if (chromeTargets.length !== 1 || chromeTargets[0] === null) {
  errors.push(
    `package.json targets.default.engines.browsers must be exactly one "chrome >= N" entry, found ${JSON.stringify(queries)}`,
  );
} else if (chromeTargets[0][1] !== String(manifest.minimum_chrome_version)) {
  errors.push(
    `Chrome version mismatch: package.json targets.default.engines.browsers says ${chromeTargets[0][1]}, ` +
      `src/manifest.json minimum_chrome_version says ${manifest.minimum_chrome_version}`,
  );
}

/** @param {unknown} value @param {string} allowed @returns {string[]} keys of the object other than `allowed` */
const extraKeys = (value, allowed) =>
  value !== null && typeof value === 'object' ? Object.keys(value).filter((key) => key !== allowed) : [];
const otherTargets = [
  ['package.json browserslist', pkg.browserslist !== undefined],
  ['package.json engines.browsers', pkg.engines?.browsers !== undefined],
  ['.browserslistrc', existsSync('.browserslistrc')],
  ...extraKeys(pkg.targets, 'default').map((key) => [`package.json targets.${key}`, true]),
  ...extraKeys(defaultTarget, 'engines').map((key) => [`package.json targets.default.${key}`, true]),
  ...extraKeys(defaultTarget?.engines, 'browsers').map((key) => [`package.json targets.default.engines.${key}`, true]),
];
for (const [name, present] of otherTargets) {
  if (present) {
    errors.push(
      `${name} is another source of build targets; only package.json targets.default.engines.browsers may set them`,
    );
  }
}

for (const message of errors) console.error(message);
if (errors.length > 0) process.exit(1);
console.log(
  `Version ${pkg.version} and Chrome ${manifest.minimum_chrome_version} agree in package.json and src/manifest.json.`,
);
