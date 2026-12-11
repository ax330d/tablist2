/**
 * What a row of the list shows as its icon, read from the decoded image on the page: the centre pixel of each row's image.
 * Shared by the favicon browser test and the benchmark. Does not serve icons (see faviconServer.ts) or change them.
 */
import type { Page } from 'puppeteer';

/**
 * The centre pixel `[r, g, b, a]` of the decoded image of each row, or `null` for a row without a loaded image. The image
 * is drawn on a canvas of the extension's own origin, so the canvas is not tainted.
 * https://developer.mozilla.org/en-US/docs/Web/API/HTMLImageElement/decode
 */
export function rowIconPixels(page: Page, ids: number[]): Promise<(number[] | null)[]> {
  return page.evaluate(async (ids) => {
    const canvas = document.createElement('canvas');
    const context = canvas.getContext('2d', { willReadFrequently: true }) as CanvasRenderingContext2D;
    const pixels: (number[] | null)[] = [];
    for (const id of ids) {
      const image = document.querySelector(`.data-container[data-tab-id="${id}"] .favicon-container-image`);
      try {
        if (!(image instanceof HTMLImageElement)) throw new Error('no image');
        await image.decode();
        canvas.width = image.naturalWidth;
        canvas.height = image.naturalHeight;
        context.drawImage(image, 0, 0);
        pixels.push([...context.getImageData(canvas.width >> 1, canvas.height >> 1, 1, 1).data]);
      } catch {
        pixels.push(null);
      }
    }
    return pixels;
  }, ids);
}

/** A fully opaque pixel of the colour `[r, g, b]`. */
export function opaque(color: number[]): number[] {
  return [...color, 255];
}
