/**
 * Checks that the built extension (default `check-build/dist`) still has what the source says it has.
 * Parcel renames files and its HTML minifier rewrites markup, and neither shows up in tsc, Jest or lint.
 * Does not build anything; has no dependencies.
 *
 * 1. Manifest: `chrome_url_overrides.newtab` is `newtab.html` and `options_page` is `options.html` (the page names
 *    in docs/design.md §4, which users may have as bookmarks; scripts/parcel-namer-stable.cjs keeps the first
 *    from being hashed), and both pages and every icon exist in the build.
 * 2. File paths in code: every string literal in the built JavaScript that looks like a local file
 *    (png, svg, jpg, gif, webp, ico, html, woff2, ttf) exists in the build. A hand-written 'assets/icons/x.png'
 *    fails here because Parcel hashes or drops the file; use Parcel's `data-url:` import
 *    (src/url-modules.d.ts) or `chrome.runtime.getManifest()` instead.
 *    It does not see paths built at run time (template strings, concatenation).
 * 3. Markup: every element with an `id` in a source page is in the built page with all its attributes (values
 *    compared, `class` as a set of words, except src, href and srcset, which Parcel rewrites). The source of a
 *    page is the entry file (src/newtab.html, src/options.html) and the partials it reaches through
 *    `<include src>`, followed recursively; HTML comments are ignored. A source id missing from the built page
 *    is an error. Every `type` on input and button is kept: if no source input or button lacks `type`, none in
 *    the build may. It does not see elements without an id except through that `type` rule, and it does not
 *    compare text, element order or attributes added by the build.
 * 4. Inline scripts: no `<script>` in a built page lacks a `src`, because the default extension CSP blocks
 *    inline scripts (https://developer.chrome.com/docs/extensions/reference/manifest/content-security-policy).
 *    Parcel adds one (an import map) for `url:` imports.
 * 5. Font licence: `assets/fonts/Ubuntu/UFL-LICENSE.txt` is in the build exactly once, and both pages link to it
 *    from inside their About dialog (`<dialog id="menu-about">`, not anywhere else on the page) (Ubuntu Font Licence 1.0, condition 1: each copy of the fonts comes with the licence text). Two
 *    copies would mean the two pages were built in different Parcel environments (see check-version.mjs).
 * 6. Slider thumb: no built CSS rule gives `::-webkit-slider-thumb` or `::-webkit-slider-runnable-track`
 *    `appearance: none`, in either spelling (`-webkit-appearance` or the standard `appearance`). Users have always seen the browser's own thumb on the options page; a rule that
 *    removes it leaves a slider with no handle (found after M3 part 3, where a merge of two CSS blocks changed which
 *    selectors the minifier kept). A narrow check: it pins this one look, not CSS in general.
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

const dist = process.argv[2] ?? 'check-build/dist';
const srcDir = process.argv[3] ?? 'src';
const errors = [];

/** @param {string} dir @returns {string[]} */
function listFiles(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? listFiles(join(dir, e.name)) : [join(dir, e.name)],
  );
}

const FONT_LICENCE = 'assets/fonts/Ubuntu/UFL-LICENSE.txt';

/** @param {string} html @returns {string} the HTML without `<!-- ... -->` comments, whose elements are not in any page */
const stripComments = (html) => html.replace(/<!--[\s\S]*?-->/g, '');

/** @param {string} html @returns {{tag: string, attrs: Map<string, string>}[]} */
function parseTags(html) {
  const tags = [];
  html = stripComments(html);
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
const newTabPage = manifest.chrome_url_overrides?.newtab;
const optionsPage = manifest.options_page;
if (newTabPage !== 'newtab.html') {
  errors.push(
    `manifest.json chrome_url_overrides.newtab is ${JSON.stringify(newTabPage)}, docs/design.md §4 says "newtab.html"`,
  );
}
if (optionsPage !== 'options.html') {
  errors.push(`manifest.json options_page is ${JSON.stringify(optionsPage)}, docs/design.md §4 says "options.html"`);
}
for (const file of [newTabPage, optionsPage, ...Object.values(manifest.icons ?? {})].filter(Boolean)) {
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
/**
 * The tags of a source page: the entry file and the partials reached through `<include src>`, recursively.
 * posthtml-include resolves `src` against the working directory (.posthtmlrc has no `root`), and the repository
 * writes it from the project root (`src/html/x.html`); here that root is the parent of the source folder.
 * @param {string} file @param {Set<string>} seen
 * @returns {{tag: string, attrs: Map<string, string>}[]}
 */
function sourceTags(file, seen = new Set()) {
  if (seen.has(file)) return [];
  seen.add(file);
  if (!existsSync(file)) {
    errors.push(`${file} is included by a source page but does not exist`);
    return [];
  }
  const tags = parseTags(readFileSync(file, 'utf8'));
  return tags.flatMap((t) =>
    t.tag === 'include' && t.attrs.has('src') ? [t, ...sourceTags(join(projectRoot, t.attrs.get('src')), seen)] : [t],
  );
}
const projectRoot = dirname(resolve(srcDir));
const pages = [
  { source: join(srcDir, 'newtab.html'), built: newTabPage },
  { source: join(srcDir, 'options.html'), built: optionsPage },
];
/** The minifier may reorder the words of `class`; everything else must stay the same. */
const sameValue = (name, a, b) =>
  name === 'class' ? a.split(' ').sort().join(' ') === b.split(' ').sort().join(' ') : a === b;
const URL_ATTRS = new Set(['src', 'href', 'srcset']);
const isTyped = (t) => t.attrs.has('type');
const formControls = (tags) => tags.filter((t) => t.tag === 'input' || t.tag === 'button');
let checkedElements = 0;
for (const { source, built: builtFile } of pages) {
  if (!builtFile || !existsSync(join(dist, builtFile))) continue; // reported in step 1
  const srcTags = sourceTags(source);
  const builtHtml = readFileSync(join(dist, builtFile), 'utf8');
  const builtTags = parseTags(builtHtml);
  const builtById = new Map(builtTags.filter((t) => t.attrs.has('id')).map((t) => [t.attrs.get('id'), t]));
  for (const { tag, attrs } of srcTags) {
    const id = attrs.get('id');
    if (!id) continue;
    checkedElements += 1;
    const built = builtById.get(id);
    if (!built) {
      errors.push(`<${tag} id="${id}"> from ${source} and its partials is not in ${builtFile}`);
      continue;
    }
    for (const [name, value] of attrs) {
      if (!built.attrs.has(name))
        errors.push(`<${tag} id="${id}"> lost the attribute ${name}="${value}" in ${builtFile}`);
      else if (!URL_ATTRS.has(name) && !sameValue(name, built.attrs.get(name), value))
        errors.push(
          `<${tag} id="${id}"> attribute ${name} changed from "${value}" to "${built.attrs.get(name)}" in ${builtFile}`,
        );
    }
  }
  if (formControls(srcTags).every(isTyped) && !formControls(builtTags).every(isTyped)) {
    errors.push(`${builtFile} has an input or button without a type attribute, but every one in its source has one`);
  }
}

// 4. Inline scripts
const builtPages = listFiles(dist).filter((f) => f.endsWith('.html'));
for (const file of builtPages) {
  for (const { tag, attrs } of parseTags(readFileSync(file, 'utf8'))) {
    if (tag === 'script' && !attrs.has('src'))
      errors.push(`${file} has an inline <script> (type="${attrs.get('type') ?? ''}"), which the extension CSP blocks`);
  }
}

// 5. Font licence (Parcel writes the link root-relative: `/assets/fonts/...`)
const licenceCopies = listFiles(dist).filter((f) => f.endsWith('UFL-LICENSE.txt'));
if (licenceCopies.length !== 1 || !existsSync(join(dist, FONT_LICENCE)))
  errors.push(`${FONT_LICENCE} must be in ${dist} exactly once, found: ${JSON.stringify(licenceCopies)}`);
/** The markup of the `<dialog>` with this id, from its start tag to the next `</dialog>`; `null` if there is none. */
function dialogMarkup(html, id) {
  const start = new RegExp(`<dialog\\b[^>]*\\bid=["']?${id}["']?(?:\\s[^>]*)?>`).exec(stripComments(html));
  if (!start) return null;
  const rest = stripComments(html).slice(start.index);
  const end = rest.indexOf('</dialog>');
  return end === -1 ? null : rest.slice(0, end);
}
for (const page of [newTabPage, optionsPage]) {
  const about =
    page && existsSync(join(dist, page)) ? dialogMarkup(readFileSync(join(dist, page), 'utf8'), 'menu-about') : null;
  if (about === null) {
    errors.push(`${page} has no About dialog (<dialog id="menu-about">) to hold the link to ${FONT_LICENCE}`);
    continue;
  }
  const linksLicence = parseTags(about).some(
    (t) => t.tag === 'a' && t.attrs.get('href')?.replace(/^\//, '') === FONT_LICENCE,
  );
  if (!linksLicence) errors.push(`${page} has no link to ${FONT_LICENCE} inside its About dialog`);
}

// 6. Slider thumb. Matches the minified, possibly nested form: a block whose selector ends in the pseudo-element.
const SLIDER_APPEARANCE_NONE = /::-webkit-slider-(?:thumb|runnable-track)(?::[\w-]+)*\s*\{[^{}]*appearance:\s*none/;
for (const file of listFiles(dist).filter((f) => f.endsWith('.css'))) {
  if (SLIDER_APPEARANCE_NONE.test(readFileSync(file, 'utf8')))
    errors.push(
      `${file}: a rule removes the native look of the range slider thumb or track (appearance: none, standard or -webkit-)`,
    );
}

for (const message of errors) console.error(message);
if (errors.length > 0) process.exit(1);
console.log(
  `Build in ${dist} matches the source: page names, manifest files, file paths in code, ` +
    `${checkedElements} source elements with an id (all found), no inline script, font licence shipped once and linked inside the About dialog of both pages, native slider thumb kept.`,
);
