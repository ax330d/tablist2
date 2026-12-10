/**
 * The two build checks, `scripts/check-dist.mjs` and `scripts/check-remote.mjs`, run on a tiny fixture package that is
 * damaged on purpose (M4 release review, findings 10, 11 and 18): a check that cannot fail is no check. Each case
 * runs the real script in a child process against a folder in the system temp directory, never against `dist/`.
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const ROOT = join(__dirname, '../..');
const PAGE =
  '<html><head><link rel=stylesheet href=/a.css></head><body><div id="x" class="c"></div>' +
  '<dialog id="menu-about"><a href=/assets/fonts/Ubuntu/UFL-LICENSE.txt>licence</a></dialog>' +
  '<script src=/a.js></script></body></html>';
const SOURCE_PAGE = '<div id="x" class="c"></div><dialog id="menu-about"></dialog>';
const CSS = '@font-face{font-family:F;src:url(f.woff2)}input[type=range]::-webkit-slider-thumb{color:red}';
const MANIFEST = {
  manifest_version: 3,
  name: 'TabList',
  version: '1.0.0',
  chrome_url_overrides: { newtab: 'newtab.html' },
  icons: { '16': 'i16.png' },
  options_page: 'options.html',
  permissions: ['tabs', 'tabGroups', 'storage', 'favicon'],
  incognito: 'split',
};

let dir: string;
let dist: string;
let src: string;

/** Writes the fixture: a built package and its source pages; returns nothing, the paths are in `dist` and `src`. */
function writeFixture(): void {
  mkdirSync(join(dist, 'assets/fonts/Ubuntu'), { recursive: true });
  mkdirSync(src, { recursive: true });
  writeFileSync(join(dist, 'manifest.json'), JSON.stringify(MANIFEST));
  writeFileSync(join(dist, 'i16.png'), 'png');
  for (const page of ['newtab.html', 'options.html']) {
    writeFileSync(join(dist, page), PAGE);
    writeFileSync(join(src, page), SOURCE_PAGE);
  }
  writeFileSync(join(dist, 'a.css'), CSS);
  writeFileSync(join(dist, 'f.woff2'), 'font');
  writeFileSync(join(dist, 'a.js'), '');
  writeFileSync(join(dist, 'assets/fonts/Ubuntu/UFL-LICENSE.txt'), 'licence');
}

const run = (script: string, ...args: string[]) =>
  spawnSync(process.execPath, [join(ROOT, 'scripts', script), ...args], { encoding: 'utf8' });
const checkDist = () => run('check-dist.mjs', dist, src);
const checkRemote = () => run('check-remote.mjs', dist);
const change = (file: string, edit: (text: string) => string) =>
  writeFileSync(join(dist, file), edit(readFileSync(join(dist, file), 'utf8')));
const withManifest = (extra: Record<string, unknown>) =>
  writeFileSync(join(dist, 'manifest.json'), JSON.stringify({ ...MANIFEST, ...extra }));

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'tablist-build-checks-'));
  dist = join(dir, 'dist');
  src = join(dir, 'src');
  writeFixture();
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('check-dist', () => {
  it('passes on the intact fixture and says how many local references it resolved', () => {
    const result = checkDist();
    expect(result.stderr).toBe('');
    expect(result.status).toBe(0);
    expect(result.stdout).toMatch(/\d+ local references in pages and stylesheets \(all found\)/);
  });

  it.each([
    ['a stylesheet the page links', 'a.css', /newtab\.html: href="\/a\.css" is not in /],
    ['a script the page loads', 'a.js', /src="\/a\.js" is not in /],
    ['a font the stylesheet uses', 'f.woff2', /a\.css: url\(f\.woff2\) is not in /],
    ['the licence file the About dialog links', 'assets/fonts/Ubuntu/UFL-LICENSE.txt', /UFL-LICENSE\.txt/],
  ])('fails when %s is missing from the build', (_name, file, message) => {
    rmSync(join(dist, file));
    const result = checkDist();
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(message);
  });

  it.each([
    ['alone', 'input[type=range]::-webkit-slider-thumb{-webkit-appearance:none}'],
    ['last in a selector list', '.a,input::-webkit-slider-thumb{appearance:none}'],
    ['first in a selector list', 'input::-webkit-slider-thumb,.a{appearance:none}'],
    ['in the middle of a selector list', '.a,::-webkit-slider-runnable-track,.b{-webkit-appearance:none}'],
    ['inside a media query', '@media (min-width:1px){::-webkit-slider-thumb,.a{appearance:none}}'],
  ])('fails when a rule removes the slider thumb, %s', (_name, rule) => {
    change('a.css', (css) => css + rule);
    const result = checkDist();
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/removes the native look of the range slider/);
  });

  it('leaves a rule for another element with appearance none alone', () => {
    change('a.css', (css) => css + 'select,.b{appearance:none}');
    expect(checkDist().status).toBe(0);
  });

  it.each([
    ['a new permission', { permissions: [...MANIFEST.permissions, 'bookmarks'] }, /permissions is/],
    ['a host permission', { host_permissions: ['<all_urls>'] }, /host_permissions is/],
    ['an optional permission', { optional_permissions: ['history'] }, /optional_permissions is/],
    ['an optional host permission', { optional_host_permissions: ['https://*/*'] }, /optional_host_permissions is/],
    [
      'a web-accessible resource',
      { web_accessible_resources: [{ resources: ['_favicon/*'], matches: ['<all_urls>'] }] },
      /web_accessible_resources is/,
    ],
    ['a content script', { content_scripts: [{ matches: ['<all_urls>'], js: ['a.js'] }] }, /content_scripts is/],
    ['another incognito mode', { incognito: 'spanning' }, /incognito is/],
    [
      'a content security policy',
      { content_security_policy: { extension_pages: "script-src 'self'" } },
      /content_security_policy is/,
    ],
    ['a removed permission', { permissions: ['tabs', 'tabGroups', 'storage'] }, /permissions is/],
    [
      'an unlisted top-level key',
      { chrome_settings_overrides: { homepage: 'https://example.com/' } },
      /top-level key "chrome_settings_overrides"/,
    ],
  ])('fails when the manifest has %s that is not approved', (_name, extra, message) => {
    withManifest(extra);
    const result = checkDist();
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(message);
    expect(result.stderr).toMatch(/scripts\/approved-manifest\.mjs/);
  });
});

describe('check-remote', () => {
  it('passes on the intact fixture and says what it scanned', () => {
    const result = checkRemote();
    expect(result.status).toBe(0);
    expect(result.stdout).toMatch(
      /No remote resources in 3 HTML and CSS files .*no meta refresh; JavaScript is not read/,
    );
  });

  it.each([
    ['to another site', '<meta http-equiv="refresh" content="0;url=https://example.com/">'],
    ['to a package page', '<meta http-equiv="refresh" content="5;url=options.html">'],
    ['of the page itself', "<meta content='30' http-equiv='Refresh'>"],
    ['written without quotes', '<meta http-equiv=refresh content=0>'],
  ])('fails on a meta refresh %s', (_name, tag) => {
    change('newtab.html', (html) => html.replace('<head>', `<head>${tag}`));
    const result = checkRemote();
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/Remote resource in .*newtab\.html: automatic refresh/);
  });

  it('leaves other meta tags alone', () => {
    change('newtab.html', (html) =>
      html.replace('<head>', '<head><meta charset=utf-8><meta http-equiv="content-type" content="text/html">'),
    );
    expect(checkRemote().status).toBe(0);
  });

  it('still fails on a remote stylesheet', () => {
    change('newtab.html', (html) => html.replace('href=/a.css', 'href=https://example.com/a.css'));
    expect(checkRemote().status).toBe(1);
  });
});
