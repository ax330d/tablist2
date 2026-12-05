import { FaviconHandler } from '../../../src/js/lib/Favicons';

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
});
