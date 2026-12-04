/**
 * Fails when the built extension loads anything from outside its package.
 *
 * Why: Chrome Web Store MV3 policy forbids remotely hosted code
 * (https://developer.chrome.com/docs/webstore/program-policies/mv3-requirements), and AGENTS.md
 * says "No remote code or remote resources": no request may leave the browser when a page opens.
 *
 * Checks every .html and .css file in the folder given as argument (default check-build/dist):
 * - HTML: src, href and srcset on link, script, img, source, iframe, video, audio, object, embed
 *   starting with http:, https: or // (object also checks data). <a href> is navigation, not a load, so it is allowed.
 * - CSS: url(...) and @import starting with those prefixes, in .css files and also in HTML: the text of every
 *   <style> element and the value of every `style` attribute. The default extension CSP does not restrict
 *   styles or images, so CSS in a page can load from the network as well as a stylesheet
 *   (https://developer.chrome.com/docs/extensions/reference/manifest/content-security-policy).
 * It does not read JavaScript; remote code in scripts is covered by the CSP and code review.
 * Does not build anything and has no dependencies.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const root = process.argv[2] ?? 'check-build/dist';
const REMOTE = /^\s*(?:https?:|\/\/)/i;
const LOADING_TAGS = 'link|script|img|source|iframe|video|audio|object|embed';
const LOADING_ATTRS = new Set(['src', 'href', 'srcset', 'data']);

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
  const tag = new RegExp(`<(?:${LOADING_TAGS})\\b[^>]*>`, 'gi');
  const attr = /([^\s=/"'<>]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/g;
  for (const [element] of html.matchAll(tag)) {
    for (const [, name, dq, sq, bare] of element.matchAll(attr)) {
      if (!LOADING_ATTRS.has((name ?? '').toLowerCase())) continue;
      const value = dq ?? sq ?? bare ?? '';
      // srcset holds "url descriptor, url descriptor"; the other attributes hold one URL.
      const urls = name?.toLowerCase() === 'srcset' ? value.split(',') : [value];
      found.push(...urls.filter((url) => REMOTE.test(url)));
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
console.log(`No remote resources in ${checked} HTML and CSS files in ${root}.`);
