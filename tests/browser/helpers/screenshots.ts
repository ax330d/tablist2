/**
 * Screenshots: always taken (so a page that cannot be drawn fails everywhere), compared with the reference PNGs in
 * tests/browser/screenshots/ only when `TABLIST_COMPARE_SCREENSHOTS=1`, which CI sets; then a missing reference fails.
 * The references come from CI (Linux): font rendering differs between systems, so a Mac never compares them (to try a
 * change on a Mac, write Mac references into a scratch copy with `TABLIST_UPDATE_SCREENSHOTS=1`, never into the
 * repository). The comparison runs in the browser (canvas pixels), so no image library is needed. Does not decide what
 * a page should look like.
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { Page } from 'puppeteer';
import type { Session } from './session';
import { waitUntil } from './wait';

const ROOT = join(import.meta.dirname, '..');
/** Approved reference images, committed. */
const REFERENCE_DIR = join(ROOT, 'screenshots');
/** What this run drew, what the references looked like, and where they differ. Git-ignored; CI uploads it. */
const OUTPUT_DIR = join(ROOT, '__output__');

/**
 * A pixel differs when any colour channel (0-255) differs by more than this. Absorbs anti-aliasing noise between two
 * runs of the same Chrome on the same system; a changed colour, size or position is far above it.
 */
const CHANNEL_TOLERANCE = 8;
/**
 * A screenshot fails when more than this many pixels differ.
 *
 * Measured, not guessed (2026-12-07). Noise between two runs of the same build on the same system: 0 differing pixels
 * on every one of the nine pictures, in five comparison runs on a Mac (Chrome for Testing 158; references and
 * comparisons both written there, in a scratch copy), and 0.000 % (fewer than 6 of 1,152,000 pixels) on Linux in CI
 * (GitHub Actions run 47872791852, commit `f43b207`, all nine pictures). Smallest changes tried, on the Mac, in
 * `newtab-light-square`: group header text `#f5f5f5` to `#fff` 405 pixels, group name hidden 1,006, group name red 1,034,
 * tab line corner radius 5 px to 7 px 230. 50 sits far above the noise and far below those, and allows a few
 * anti-aliased edge pixels to move. A share of the picture (the first value, 0.1 % = 1,152 pixels) let both group-name
 * breaks through. Revisit with the numbers of a CI run after any change of Chrome for Testing or of the runner image.
 */
const MAX_DIFFERING_PIXELS = 50;

/** What happened when a screenshot was compared. */
export type Comparison =
  { kind: 'skipped' } | { kind: 'updated' } | { kind: 'same'; pixels: number } | { kind: 'different'; pixels: number };

/** Result of comparing two images in the browser. */
interface PixelDiff {
  pixels: number;
  sizeMismatch: boolean;
  diffPng: string;
}

/**
 * The URL line of each seeded tab as the picture shows it. The real URLs are `file:` paths in a random temporary folder,
 * which changes from run to run, so the page gets these instead; TabList writes the URL with `textContent`, so the
 * test does too. One is long enough to be cut off, as a long URL is. A tab without an entry gets `https://example.com/`
 * and its title.
 */
const SHOWN_URLS: Record<string, string> = {
  'Alpha tab': 'https://example.com/alpha',
  'Beta tab': 'https://www.example.org/docs/beta?section=2',
  'Gamma tab':
    'https://example.com/guides/getting-started/a-very-long-address-that-does-not-fit-on-one-line?utm_source=newsletter&utm_medium=email&utm_campaign=autumn',
  'Delta tab': 'https://example.net/delta',
  'Epsilon tab': 'https://example.net/epsilon',
  'TabList Options': 'chrome-extension://abcdefghijklmnopabcdefghijklmnop/options.html',
  TabList: 'chrome-extension://abcdefghijklmnopabcdefghijklmnop/newtab.html',
};

/**
 * The last-used line, in the format TabList itself writes: `new Date(tab.lastAccessed).toLocaleString()`
 * (TabManager.updateTabLine). A fixed moment, in one locale and time zone, so the text is the same everywhere.
 * https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Date/toLocaleString
 */
const SHOWN_LAST_USED = new Date(Date.UTC(2026, 0, 2, 15, 4, 5)).toLocaleString('en-US', { timeZone: 'UTC' });

/**
 * Gives every tab line its fixed URL and last-used text, and keeps it so: the page rewrites a line when its tab changes
 * (a favicon arrives, a title is set), so a mutation observer puts the text back whenever the page replaces it, and
 * the picture is taken only after every line shows the fixed text.
 */
async function showFixedLineText(page: Page): Promise<void> {
  await page.evaluate(
    (urls: Record<string, string>, lastUsed: string) => {
      const apply = (): void => {
        for (const line of document.querySelectorAll('.data-container')) {
          const title = line.querySelector('.text-container-title')?.textContent ?? '';
          const url = urls[title] ?? `https://example.com/${encodeURIComponent(title)}`;
          const urlElement = line.querySelector('.text-container-url');
          const timeElement = line.querySelector('.text-container-la');
          if (urlElement && urlElement.textContent !== url) urlElement.textContent = url;
          if (timeElement && timeElement.textContent !== lastUsed) timeElement.textContent = lastUsed;
        }
      };
      apply();
      new MutationObserver(apply).observe(document.body, { subtree: true, childList: true, characterData: true });
    },
    SHOWN_URLS,
    SHOWN_LAST_USED,
  );
  await waitUntil(
    page,
    (urls: Record<string, string>, lastUsed: string) =>
      [...document.querySelectorAll('.data-container')].every((line) => {
        const title = line.querySelector('.text-container-title')?.textContent ?? '';
        return (
          line.querySelector('.text-container-url')?.textContent ===
            (urls[title] ?? `https://example.com/${encodeURIComponent(title)}`) &&
          line.querySelector('.text-container-la')?.textContent === lastUsed
        );
      }),
    SHOWN_URLS,
    SHOWN_LAST_USED,
  );
}

/** Makes the page ready for a stable picture: no motion, no hover, no focus ring, fonts loaded, fixed line text. */
async function prepareForScreenshot(page: Page): Promise<void> {
  // https://pptr.dev/api/puppeteer.page.emulatemediafeatures
  await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }]);
  await showFixedLineText(page);
  await page.mouse.move(0, 0);
  await page.evaluate(async () => {
    (document.activeElement as HTMLElement | null)?.blur();
    await document.fonts.ready;
  });
}

/**
 * Takes the screenshot `name` of the page and compares it as described in the module comment.
 * `TABLIST_UPDATE_SCREENSHOTS=1` writes the references instead (only meaningful on the CI platform).
 * https://pptr.dev/api/puppeteer.page.screenshot
 */
export async function checkScreenshot(s: Session, page: Page, name: string): Promise<Comparison> {
  await prepareForScreenshot(page);
  const actual = Buffer.from(await page.screenshot({ type: 'png' }));
  const actualFile = join(OUTPUT_DIR, 'actual', `${name}.png`);
  await writeBinary(actualFile, actual);

  const referenceFile = join(REFERENCE_DIR, `${name}.png`);
  if (process.env['TABLIST_UPDATE_SCREENSHOTS'] === '1') {
    await writeBinary(referenceFile, actual);
    return { kind: 'updated' };
  }
  if (process.env['TABLIST_COMPARE_SCREENSHOTS'] !== '1') return { kind: 'skipped' };

  let reference: Buffer;
  try {
    reference = await readFile(referenceFile);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    throw new Error(
      `No reference image ${referenceFile} for the screenshot "${name}". Create it from a CI run (the Linux picture is ` +
        `in the artifact "browser-test-output", folder actual/) or write it with TABLIST_UPDATE_SCREENSHOTS=1.`,
    );
  }
  await writeBinary(join(OUTPUT_DIR, 'reference', `${name}.png`), reference);
  const diff = await compareInBrowser(s, actual, reference);
  if (diff.pixels > MAX_DIFFERING_PIXELS || diff.sizeMismatch) {
    await writeBinary(join(OUTPUT_DIR, 'diff', `${name}.png`), Buffer.from(diff.diffPng, 'base64'));
    return { kind: 'different', pixels: diff.pixels };
  }
  return { kind: 'same', pixels: diff.pixels };
}

async function writeBinary(file: string, data: Buffer): Promise<void> {
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, data);
}

/**
 * Decodes both PNGs in the session's driver page (an extension page that no list shows; a page of its own would be a
 * tab, and the new tab page under test would list it) and counts the differing pixels.
 * https://developer.mozilla.org/en-US/docs/Web/API/createImageBitmap
 * https://developer.mozilla.org/en-US/docs/Web/API/OffscreenCanvas/convertToBlob
 */
function compareInBrowser(s: Session, actual: Buffer, reference: Buffer): Promise<PixelDiff> {
  return s.driver.evaluate(
    async (actualB64: string, referenceB64: string, tolerance: number) => {
      const decode = async (b64: string): Promise<ImageData> => {
        const blob = await (await fetch(`data:image/png;base64,${b64}`)).blob();
        const bitmap = await createImageBitmap(blob);
        const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
        const ctx = canvas.getContext('2d') as OffscreenCanvasRenderingContext2D;
        ctx.drawImage(bitmap, 0, 0);
        return ctx.getImageData(0, 0, bitmap.width, bitmap.height);
      };
      const a = await decode(actualB64);
      const b = await decode(referenceB64);
      const width = Math.max(a.width, b.width);
      const height = Math.max(a.height, b.height);
      const sizeMismatch = a.width !== b.width || a.height !== b.height;
      const out = new ImageData(width, height);
      let differing = 0;
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          const o = (y * width + x) * 4;
          const inA = x < a.width && y < a.height;
          const inB = x < b.width && y < b.height;
          const pa = inA ? (y * a.width + x) * 4 : -1;
          const pb = inB ? (y * b.width + x) * 4 : -1;
          let differs = !inA || !inB;
          if (!differs) {
            for (let c = 0; c < 4; c++) {
              if (Math.abs((a.data[pa + c] as number) - (b.data[pb + c] as number)) > tolerance) differs = true;
            }
          }
          if (differs) differing++;
          const grey = inA
            ? Math.round(((a.data[pa] as number) + (a.data[pa + 1] as number) + (a.data[pa + 2] as number)) / 3)
            : 0;
          out.data[o] = differs ? 255 : grey;
          out.data[o + 1] = differs ? 0 : grey;
          out.data[o + 2] = differs ? 0 : grey;
          out.data[o + 3] = 255;
        }
      }
      const canvas = new OffscreenCanvas(width, height);
      (canvas.getContext('2d') as OffscreenCanvasRenderingContext2D).putImageData(out, 0, 0);
      const png = new Uint8Array(await (await canvas.convertToBlob({ type: 'image/png' })).arrayBuffer());
      let binary = '';
      for (let i = 0; i < png.length; i += 0x8000) binary += String.fromCharCode(...png.subarray(i, i + 0x8000));
      return { pixels: differing, sizeMismatch, diffPng: btoa(binary) };
    },
    actual.toString('base64'),
    reference.toString('base64'),
    CHANNEL_TOLERANCE,
  );
}
