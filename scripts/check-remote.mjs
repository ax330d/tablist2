/**
 * Fails when the built extension loads anything from outside its package.
 *
 * Why: Chrome Web Store MV3 policy forbids remotely hosted code
 * (https://developer.chrome.com/docs/webstore/program-policies/mv3-requirements), and AGENTS.md
 * says "No remote code or remote resources": no request may leave the browser when a page opens.
 *
 * Checks every .html and .css file in the folder given as argument (default check-build/dist):
 * - HTML (fails closed): a value starting with http:, https: or // in ANY attribute of ANY element fails,
 *   whatever the attribute is called (src, href, srcset, poster, data, ...; srcset-style values are split at
 *   commas). The only exceptions are navigation, which loads nothing: `a[href]`, `area[href]`, `form[action]`.
 * - CSS: url(...) and @import "..." starting with those prefixes, in .css files and also in HTML: the text of
 *   every <style> element and the value of every `style` attribute. The default extension CSP does not restrict
 *   styles or images, so CSS in a page can load from the network as well as a stylesheet
 *   (https://developer.chrome.com/docs/extensions/reference/manifest/content-security-policy).
 * - `<meta http-equiv="refresh">` in any HTML file fails, whatever its URL: it navigates the page without a user action,
 *   so a page could leave the package on its own (no page of TabList has a reason to refresh itself). The tag is read
 *   with its attributes, in any case and spelling of the quotes.
 * Known limits of the CSS check: CSS escapes (`\68ttps://...`) and bare strings in `image-set()` are not read.
 * It does not read JavaScript; remote code in scripts is covered by the CSP and code review.
 * Does not build anything and has no dependencies.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const root = process.argv[2] ?? 'check-build/dist';
const REMOTE = /^\s*(?:https?:|\/\/)/i;
/** Attributes that only navigate when the user acts; they load nothing. */
const NAVIGATION = new Set(['a:href', 'area:href', 'form:action']);

/** @param {string} dir @returns {string[]} */
function listFiles(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? listFiles(join(dir, entry.name)) : [join(dir, entry.name)],
  );
}

/** The value of an HTML attribute has its character references decoded: `url(&quot;https://x&quot;)` is `url("https://x")`. */
function decodeAttribute(value) {
  const named = { quot: '"', apos: "'", amp: '&' };
  return value.replace(/&(?:(quot|apos|amp)|#(\d+)|#x([0-9a-f]+));/gi, (_, name, dec, hex) =>
    name ? named[name.toLowerCase()] : String.fromCodePoint(dec ? Number(dec) : parseInt(hex, 16)),
  );
}

/** @param {string} html @returns {string[]} remote URLs found in <style> elements and `style` attributes */
function remoteInInlineCss(html) {
  const found = [];
  for (const [, css] of html.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style\s*>/gi)) {
    found.push(...remoteInCss(css ?? ''));
  }
  const tag = /<[a-zA-Z][a-zA-Z0-9-]*(?:\s+[^\s=>/]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+))?)*\s*\/?>/g;
  const attr = /\sstyle\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/gi;
  for (const [element] of html.matchAll(tag)) {
    for (const [, dq, sq, bare] of element.matchAll(attr)) {
      found.push(...remoteInCss(decodeAttribute(dq ?? sq ?? bare ?? '')));
    }
  }
  return found;
}

/** @param {string} html @returns {string[]} remote URLs found */
function remoteInHtml(html) {
  const found = remoteInInlineCss(html);
  const metaTag = /<meta\b((?:\s+[^\s=>/]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+))?)*)\s*\/?>/gi;
  const equiv = /\shttp-equiv\s*=\s*(?:"\s*refresh\s*"|'\s*refresh\s*'|refresh(?=[\s>/]))/i;
  for (const [element = ''] of html.matchAll(metaTag)) {
    if (equiv.test(element)) found.push(`automatic refresh ${element}`);
  }
  const tag = /<([a-zA-Z][a-zA-Z0-9-]*)((?:\s+[^\s=>/]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+))?)*)\s*\/?>/g;
  const attr = /([^\s=/"'<>]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/g;
  for (const [, element = '', attributes = ''] of html.matchAll(tag)) {
    for (const [, name = '', dq, sq, bare] of attributes.matchAll(attr)) {
      const lower = name.toLowerCase();
      if (NAVIGATION.has(`${element.toLowerCase()}:${lower}`)) continue;
      // Values hold one URL, or "url descriptor, url descriptor" (srcset); a comma-split test covers both.
      const value = decodeAttribute(dq ?? sq ?? bare ?? '');
      found.push(...value.split(',').filter((url) => REMOTE.test(url)));
    }
  }
  return found;
}

/** @param {string} css @returns {string[]} remote URLs found */
function remoteInCss(css) {
  const found = [];
  const patterns = [/url\(\s*(?:"([^"]*)"|'([^']*)'|([^)"'\s]*))\s*\)/gi, /@import\s*(?:"([^"]*)"|'([^']*)')/gi];
  for (const pattern of patterns) {
    for (const match of css.matchAll(pattern)) {
      const url = match[1] ?? match[2] ?? match[3] ?? '';
      if (REMOTE.test(url)) found.push(url);
    }
  }
  return found;
}

let failures = 0;
let checked = 0;
for (const file of listFiles(root)) {
  const isHtml = file.endsWith('.html');
  if (!isHtml && !file.endsWith('.css')) continue;
  checked += 1;
  const text = readFileSync(file, 'utf8');
  for (const url of isHtml ? remoteInHtml(text) : remoteInCss(text)) {
    console.error(`Remote resource in ${file}: ${url}`);
    failures += 1;
  }
}
if (checked === 0) {
  console.error(`No HTML or CSS files found in ${root}; build first.`);
  process.exit(1);
}
if (failures > 0) process.exit(1);
console.log(
  `No remote resources in ${checked} HTML and CSS files in ${root} (every attribute of every element, <style> and style ` +
    'attributes, url() and @import in CSS, no meta refresh; JavaScript is not read).',
);
