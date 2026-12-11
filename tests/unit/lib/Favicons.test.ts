import { FaviconHandler } from '../../../src/js/lib/Favicons';
import { logError } from '../../../src/js/lib/logging';

jest.mock('../../../src/js/lib/logging', () => ({
  logError: jest.fn(),
}));

// The build renames packaged files (`favicon_128.<hash>.png`); the manifest holds the real names.
const BUILT_MANIFEST = {
  manifest_version: 3,
  icons: { '16': 'favicon_16.1111aaaa.png', '128': 'favicon_128.2222bbbb.png' },
  chrome_url_overrides: { newtab: 'newtab.3333cccc.html' },
};

afterEach(() => {
  jest.restoreAllMocks();
  jest.mocked(logError).mockClear();
});

describe('FaviconHandler.faviconURL', () => {
  beforeEach(() => {
    // jsdom has no canvas; the handler only needs a context object to be constructed.
    jest.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({} as CanvasRenderingContext2D);
    (chrome.runtime.getManifest as jest.Mock).mockReturnValue(BUILT_MANIFEST);
  });

  it('returns the extension icon named in the built manifest for the new tab page', async () => {
    const handler = new FaviconHandler();
    await expect(handler.faviconURL('chrome://newtab/')).resolves.toBe('favicon_128.2222bbbb.png');
  });

  it('returns a bundled fallback icon (the data-url: import), not a hand-written path, for empty input', async () => {
    const handler = new FaviconHandler();
    // tests/helpers/fileTransform.cjs gives imported png files the value '/<file name>'
    await expect(handler.faviconURL('')).resolves.toBe('/broken_image_24dp_UNDEFINED_FILL0_wght400_GRAD0_opsz24.png');
  });

  it('builds a _favicon URL for a normal page', async () => {
    const handler = new FaviconHandler();
    const url = new URL(await handler.faviconURL('https://example.com/a'));
    expect(url.pathname).toBe('/_favicon/');
    expect(url.searchParams.get('pageUrl')).toBe('https://example.com/a');
  });

  it.each(['chrome://extensions/', 'chrome-extension://abc/page.html', 'file:///tmp/a.html', 'ftp://host/a'])(
    'keeps the scheme of %s (A6)',
    async (page) => {
      const url = new URL(await new FaviconHandler().faviconURL(page));
      expect(url.searchParams.get('pageUrl')).toBe(page);
    },
  );

  it('adds https:// to an address without a scheme', async () => {
    const url = new URL(await new FaviconHandler().faviconURL('example.com/a'));
    expect(url.searchParams.get('pageUrl')).toBe('https://example.com/a');
  });

  // B1 (M3b): a scheme without `//` got `https://` in front, `new URL` threw and an error was logged.
  const FALLBACK = '/broken_image_24dp_UNDEFINED_FILL0_wght400_GRAD0_opsz24.png';

  // M4 release review, finding 16: a number after a known page scheme is not a port (`javascript:123` is no host).
  it.each([
    'javascript:123',
    'about:123',
    'tel:123',
    'javascript:123456',
    'data://host/path,hello',
    'view-source:https://example.com/',
  ])('gives %s the fallback icon without logging an error (finding 16)', async (page) => {
    await expect(new FaviconHandler().faviconURL(page)).resolves.toBe(FALLBACK);
    expect(logError).not.toHaveBeenCalled();
  });

  it.each(['data:text/html,<title>D</title>', 'about:blank', 'javascript:void(0)', 'blob:null/1234', 'mailto:a@b.c'])(
    'gives %s the fallback icon without logging an error (B1)',
    async (page) => {
      await expect(new FaviconHandler().faviconURL(page)).resolves.toBe(FALLBACK);
      expect(logError).not.toHaveBeenCalled();
    },
  );

  it.each([
    ['localhost:3000', 'https://localhost:3000'],
    ['localhost:3000/a?b#c', 'https://localhost:3000/a?b#c'],
    ['example.com:8080/a', 'https://example.com:8080/a'],
  ])('treats %s as a host with a port, not as a scheme (B1)', async (page, expected) => {
    const url = new URL(await new FaviconHandler().faviconURL(page));
    expect(url.searchParams.get('pageUrl')).toBe(expected);
    expect(logError).not.toHaveBeenCalled();
  });

  it.each(['http://', 'https://[', ':::'])('still logs an error for the malformed address %s', async (page) => {
    await expect(new FaviconHandler().faviconURL(page)).resolves.toBe(FALLBACK);
    expect(logError).toHaveBeenCalledTimes(1);
  });

  it.each(['http://example.com/', 'https://example.com/a?b=1#c'])('still asks _favicon for %s', async (page) => {
    const url = new URL(await new FaviconHandler().faviconURL(page));
    expect(url.pathname).toBe('/_favicon/');
    expect(url.searchParams.get('pageUrl')).toBe(page);
  });

  // M5 Performance step 3 (P9): the address changes exactly when the page or its icon does.
  describe('the icon version parameter t', () => {
    const page = 'https://example.com/a';
    const urlOf = async (p: string, icon?: string) => new URL(await new FaviconHandler().faviconURL(p, icon));

    it('is absent when the tab reports no icon', async () => {
      expect((await urlOf(page)).searchParams.has('t')).toBe(false);
      expect((await urlOf(page, '')).searchParams.has('t')).toBe(false);
    });

    it('is the same for the same icon and differs for another icon', async () => {
      const a1 = (await urlOf(page, 'https://example.com/a.png')).toString();
      expect((await urlOf(page, 'https://example.com/a.png')).toString()).toBe(a1);
      expect((await urlOf(page, 'https://example.com/b.png')).toString()).not.toBe(a1);
    });

    it('does not depend on the time', async () => {
      jest.useFakeTimers();
      try {
        const first = (await urlOf(page, 'x.png')).toString();
        jest.advanceTimersByTime(5000);
        expect((await urlOf(page, 'x.png')).toString()).toBe(first);
      } finally {
        jest.useRealTimers();
      }
    });

    it('stays short for a long data: icon, and differs when one character does', async () => {
      const long = `data:image/png;base64,${'A'.repeat(50_000)}`;
      const a = await urlOf(page, long);
      const b = await urlOf(page, `${long}B`);
      expect(a.toString().length).toBeLessThan(200);
      expect(a.searchParams.get('t')).not.toBe(b.searchParams.get('t'));
    });

    it.each(['file:///tmp/a.html'])('is never added for %s, whatever the tab reports', async (p) => {
      expect((await urlOf(p, 'x.png')).searchParams.has('t')).toBe(false);
    });

    it('is ignored where no site is asked: the extension icon and the fallback', async () => {
      await expect(new FaviconHandler().faviconURL('chrome://newtab/', 'x.png')).resolves.toBe(
        'favicon_128.2222bbbb.png',
      );
      await expect(new FaviconHandler().faviconURL('about:blank', 'x.png')).resolves.toBe(FALLBACK);
    });
  });
});
