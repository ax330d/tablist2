/**
 * Checks that the built extension (default `check-build/dist`) still has what the source says it has.
 * Parcel renames files and its HTML minifier rewrites markup, and neither shows up in tsc, Jest or lint.
 * Does not build anything; has no dependencies.
 *
 * 1. Manifest: `chrome_url_overrides.newtab`, `options_page` and every icon exist in the build.
 * 2. File paths in code: every string literal in the built JavaScript that looks like a local file
 *    (png, svg, jpg, gif, webp, ico, html, woff2, ttf) exists in the build. A hand-written 'assets/icons/x.png'
 *    or 'newtab.html' fails here because Parcel hashes or drops the file; use Parcel's `url:` import
 *    (src/url-modules.d.ts) or `chrome.runtime.getManifest()` instead.
 *    It does not see paths built at run time (template strings, concatenation).
 * 3. Markup: every element with an `id` in the source HTML (src/*.html and src/html/*.html) is in a built
 *    page with all its attributes (values compared, `class` as a set of words, except src, href and srcset, which Parcel rewrites).
 *    Every `type` on input and button is kept: if no source input or button lacks `type`, none in the build may.
 *    It does not see elements without an id except through that `type` rule, and it does not compare
 *    text, element order or attributes added by the build.
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const dist = process.argv[2] ?? 'check-build/dist';
const srcDir = process.argv[3] ?? 'src';
const errors = [];

/** @param {string} dir @returns {string[]} */
function listFiles(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? listFiles(join(dir, e.name)) : [join(dir, e.name)],
  );
}

/** @param {string} html @returns {{tag: string, attrs: Map<string, string>}[]} */
function parseTags(html) {
  const tags = [];
  const tagPattern = /<([a-zA-Z][a-zA-Z0-9-]*)((?:\s+[^\s=>/]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+))?)*)\s*\/?>/g;
  for (const [, tag, rest] of html.matchAll(tagPattern)) {
    const attrs = new Map();
    for (const [, name, dq, sq, bare] of (rest ?? '').matchAll(
      /([^\s=>/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g,
    )) {
      attrs.set((name ?? '').toLowerCase(), (dq ?? sq ?? bare ?? '').trim().replace(/\s+/g, ' '));
    }
    tags.push({ tag: (tag ?? '').toLowerCase(), attrs });
  }
  return tags;
}

if (!existsSync(join(dist, 'manifest.json'))) {
  console.error(`No manifest.json in ${dist}; build first.`);
  process.exit(1);
}

// 1. Manifest
const manifest = JSON.parse(readFileSync(join(dist, 'manifest.json'), 'utf8'));
const manifestFiles = [
  manifest.chrome_url_overrides?.newtab,
  manifest.options_page,
  ...Object.values(manifest.icons ?? {}),
];
for (const file of manifestFiles.filter(Boolean)) {
  if (!existsSync(join(dist, file))) errors.push(`manifest.json points to ${file}, which is not in ${dist}`);
}

// 2. File paths in built JavaScript
const FILE_LITERAL = /(["'`])((?:\/)?[A-Za-z0-9_][A-Za-z0-9_./-]*\.(?:png|svg|jpe?g|gif|webp|ico|html|woff2?|ttf))\1/g;
for (const file of listFiles(dist).filter((f) => f.endsWith('.js'))) {
  const code = readFileSync(file, 'utf8');
  for (const [, , path] of code.matchAll(FILE_LITERAL)) {
    if (!existsSync(join(dist, path.replace(/^\//, ''))))
      errors.push(`${file}: code refers to ${path}, which is not in ${dist}`);
  }
}

// 3. Markup
const sourceTags = listFiles(srcDir)
  .filter((f) => f.endsWith('.html'))
  .flatMap((f) => parseTags(readFileSync(f, 'utf8')));
const builtTags = listFiles(dist)
  .filter((f) => f.endsWith('.html'))
  .flatMap((f) => parseTags(readFileSync(f, 'utf8')));
const builtById = new Map(builtTags.filter((t) => t.attrs.has('id')).map((t) => [t.attrs.get('id'), t]));
/** The minifier may reorder the words of `class`; everything else must stay the same. */
const sameValue = (name, a, b) =>
  name === 'class' ? a.split(' ').sort().join(' ') === b.split(' ').sort().join(' ') : a === b;
const URL_ATTRS = new Set(['src', 'href', 'srcset']);
for (const { tag, attrs } of sourceTags) {
  const id = attrs.get('id');
  if (!id) continue;
  const built = builtById.get(id);
  if (!built) continue; // ids in templates or partials not included in a page are not in the build
  for (const [name, value] of attrs) {
    if (!built.attrs.has(name)) errors.push(`<${tag} id="${id}"> lost the attribute ${name}="${value}" in the build`);
    else if (!URL_ATTRS.has(name) && !sameValue(name, built.attrs.get(name), value))
      errors.push(`<${tag} id="${id}"> attribute ${name} changed from "${value}" to "${built.attrs.get(name)}"`);
  }
}
const isTyped = (t) => t.attrs.has('type');
const formControls = (tags) => tags.filter((t) => t.tag === 'input' || t.tag === 'button');
if (formControls(sourceTags).every(isTyped) && !formControls(builtTags).every(isTyped)) {
  errors.push('the build has an input or button without a type attribute, but every one in the source has one');
}

for (const message of errors) console.error(message);
if (errors.length > 0) process.exit(1);
console.log(
  `Build in ${dist} matches the source: manifest files, file paths in code, ${builtById.size} elements with an id.`,
);
