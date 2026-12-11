/**
 * Favicon addresses (Chrome's `_favicon` endpoint) and the colour check that inverts a favicon that would blend
 * with the background.
 * Does not put favicons on the page (see TabManager).
 */
import { logError } from './logging';
import fallbackIconUrl from 'data-url:../../assets/icons/broken_image_24dp_UNDEFINED_FILL0_wght400_GRAD0_opsz24.png';

/**
 * Analyses a favicon on a canvas, to tell whether it is almost all white or all black (see `analyzeColor`).
 */
class FaviconAnalyser {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;

  constructor() {
    this.canvas = document.createElement('canvas');
    const ctx = this.canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) {
      throw new Error('Unable to get 2D context');
    }
    this.ctx = ctx;
  }

  /**
   * Load an image from a URL as HTMLImageElement
   */
  private loadImage(url: string): Promise<HTMLImageElement> {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = (_err) => reject(new Error(`Failed to load image: ${url}`));
      img.src = url;
    });
  }

  /**
   * Analyze a favicon to see if it’s virtually all white or black, reusing the constructor canvas.
   * @param faviconUrl URL of the favicon to test.
   * @returns An object with:
   *   - `white`: true if ≥99.5% of non-transparent pixels are pure white.
   *   - `black`: true if ≥99.5% of non-transparent pixels are pure black.
   */
  public async analyzeColor(faviconUrl: string): Promise<{ white: boolean; black: boolean }> {
    // 1) Load image
    const img = await this.loadImage(faviconUrl);

    // 2) Resize canvas to image dimensions
    this.canvas.width = img.width;
    this.canvas.height = img.height;

    // 3) Draw and extract pixel data
    this.ctx.clearRect(0, 0, img.width, img.height);
    this.ctx.drawImage(img, 0, 0);

    let imageData: ImageData;
    try {
      imageData = this.ctx.getImageData(0, 0, img.width, img.height);
    } catch (e) {
      throw new Error('Failed to analyze favicon color: unable to access pixel data', { cause: e });
    }

    const data = imageData.data;
    let total = 0,
      whiteCount = 0,
      blackCount = 0;
    for (let i = 0; i < data.length; i += 4) {
      const [r, g, b, a] = [data[i], data[i + 1], data[i + 2], data[i + 3]];
      if (a === 0) continue;
      total++;
      if (r === 255 && g === 255 && b === 255) whiteCount++;
      if (r === 0 && g === 0 && b === 0) blackCount++;
    }

    if (total === 0) {
      return { white: false, black: false };
    }

    const whiteRatio = whiteCount / total;
    const blackRatio = blackCount / total;
    return {
      white: whiteRatio >= 0.995,
      black: blackRatio >= 0.995,
    };
  }
}

const optionsURL = chrome.runtime.getURL('options.html');

// Fallback for invalid/empty input. `data-url:` makes Parcel inline the file as a data: URL (see src/url-modules.d.ts).
const FALLBACK_ICON = fallbackIconUrl;

/**
 * The extension's own icon. The build renames it (`favicon_128.<hash>.png`), and the manifest has the
 * real path.
 * https://developer.chrome.com/docs/extensions/reference/api/runtime#method-getManifest
 */
function extensionIcon(): string {
  return chrome.runtime.getManifest().icons?.['128'] ?? FALLBACK_ICON;
}

/**
 * Schemes of pages that have no site to ask for an icon, with or without `//` after the colon and whatever follows
 * (`javascript:123`, `about:123`, `tel:123` and `data://host/x` are not hosts with a port). Checked before
 * `NO_AUTHORITY_URL`, whose port exception is only for schemes that are not known.
 * https://url.spec.whatwg.org/#url-parsing
 */
const NO_SITE_SCHEME = /^(about|javascript|tel|data|blob|mailto|view-source):/i;

/**
 * A scheme without `//` (`data:text/html,...`, `about:blank`, `javascript:...`). A colon followed by a port number
 * (`localhost:3000/a`) is a host with a port, which gets `https://` like any address without a scheme.
 * https://url.spec.whatwg.org/#url-parsing
 */
const NO_AUTHORITY_URL = /^[a-z][a-z0-9+.-]*:(?!\d+(\/|\?|#|$))(?!\/\/)/i;

/**
 * A short, stable text for the address of a page's icon (32-bit FNV-1a, base 36): the same address always gives the same
 * text, a different address almost always a different one. The icon address can be a long `data:` URL, which must not go
 * into the favicon URL whole.
 * http://www.isthe.com/chongo/tech/comp/fnv/
 */
function iconVersion(iconUrl: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < iconUrl.length; i++) {
    hash = Math.imul(hash ^ iconUrl.charCodeAt(i), 0x01000193);
  }
  return (hash >>> 0).toString(36);
}

/**
 * Builds the favicon URL of a page for the browser's `_favicon` endpoint (the `favicon` permission), or the fallback
 * icon for a page that has no site to ask (`data:`, `about:blank`, an invalid address), and tells whether an icon is
 * almost all white or all black so the page can invert it (`analyzeColor`). Does not fetch, cache or show icons.
 * https://developer.chrome.com/docs/extensions/how-to/ui/favicons
 */
export class FaviconHandler {
  private favAnalyser: FaviconAnalyser;
  private baseUrl: string;

  constructor() {
    this.baseUrl = chrome.runtime.getURL('/_favicon/');
    this.favAnalyser = new FaviconAnalyser();
  }

  /**
   * Returns the favicon URL for a given page URL.
   * The result is a pure function of its arguments: it changes only when the page or the page's icon changes. A row that
   * shows it is therefore reassigned only then, and an icon that Chrome has just replaced is requested under a URL the
   * renderer has not seen (the same URL would show the old image; Astra's measurements, M5 Performance step 1 re-check).
   * @param urlStr - The URL of the page for which to retrieve the favicon.
   * @param iconUrl - The address of the icon the tab reports (`Tab.favIconUrl`); it goes, hashed, into the `t` parameter.
   * @returns The favicon URL as a string, or a fallback icon if the URL is invalid.
   * @throws {Error} Logs an error to the console if the favicon URL construction fails.
   */
  async faviconURL(urlStr: string, iconUrl?: string): Promise<string> {
    if (urlStr === 'chrome://newtab/' || urlStr === optionsURL) {
      return extensionIcon();
    }

    if (!urlStr || typeof urlStr !== 'string') {
      return FALLBACK_ICON;
    }

    // `data:`, `about:blank` and the like have a scheme but no `//` and no site to ask for an icon.
    if (NO_SITE_SCHEME.test(urlStr) || NO_AUTHORITY_URL.test(urlStr)) {
      return FALLBACK_ICON;
    }

    // Validate and normalize URL
    let pageUrl: string;
    try {
      // Add https:// only when there is no scheme: chrome://, file:// and other schemes stay as they are.
      if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(urlStr)) {
        pageUrl = `https://${urlStr}`;
      } else {
        pageUrl = urlStr;
      }
      new URL(pageUrl); // Throws if still invalid
    } catch (e) {
      logError('[faviconURL]', `Invalid URL for favicon: ${urlStr}`, e);
      return FALLBACK_ICON;
    }

    // Build favicon URL
    try {
      const url = new URL(this.baseUrl);
      url.searchParams.set('pageUrl', pageUrl);
      url.searchParams.set('size', '32');
      // `t` is not one of the endpoint's documented parameters (only `pageUrl` and `size`):
      // https://developer.chrome.com/docs/extensions/how-to/ui/favicons
      // It is used because it works: the endpoint ignores it, and a URL that differs makes Chrome fetch the icon again
      // instead of showing the image the renderer already has for the old URL (measured in Chrome 159, M5 step 3).
      // `file:` pages never had it.
      if (iconUrl && !urlStr.startsWith('file://')) {
        url.searchParams.set('t', iconVersion(iconUrl));
      }

      return url.toString();
    } catch (e) {
      logError('[faviconURL]', `Failed to construct favicon URL for: ${pageUrl}`, e);
      return FALLBACK_ICON;
    }
  }

  async analyzeColor(favUrl: string) {
    return this.favAnalyser.analyzeColor(favUrl);
  }
}
