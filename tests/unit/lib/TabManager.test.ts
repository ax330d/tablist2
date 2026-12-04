// This test reads the real tab line template from disk; tsconfig.json has no Node types for the other tests.
/// <reference types="node" />
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Options } from '../../../src/js/lib/constants';
import { DEFAULT_OPTIONS } from '../../../src/js/lib/constants';
import { TabManager } from '../../../src/js/lib/TabManager';

jest.mock('../../../src/js/lib/logging', () => ({
  logError: jest.fn(),
  logInfo: jest.fn(),
}));

// The favicon handler needs a canvas, which jsdom does not have; these tests are about tab lines.
jest.mock('../../../src/js/lib/Favicons', () => ({
  FaviconHandler: jest.fn().mockImplementation(() => ({ faviconURL: jest.fn().mockResolvedValue('') })),
}));

// The real tab line template, so the tests fail when its class names and the code drift apart.
const LINE_TEMPLATE = readFileSync(resolve(__dirname, '../../../src/html/newtab-template.html'), 'utf8');

const getManifest = chrome.runtime.getManifest as jest.Mock;

function manifestWithNewTab(page?: string) {
  return { manifest_version: 3, ...(page ? { chrome_url_overrides: { newtab: page } } : {}) };
}

function makeTab(id: number, url: string): chrome.tabs.Tab {
  return { id, index: id, url, title: `Tab ${id}`, active: false, groupId: -1 } as chrome.tabs.Tab;
}

function makeManager(options: Partial<Options>): TabManager {
  return new TabManager(document.createElement('div'), { ...DEFAULT_OPTIONS, ...options });
}

beforeEach(() => {
  document.body.innerHTML = LINE_TEMPLATE;
  getManifest.mockReset();
});

describe('TabManager hides its own new tab page (hide_tablist)', () => {
  it('takes the page URL from the manifest, whatever name the build gave the page', async () => {
    getManifest.mockReturnValue(manifestWithNewTab('newtab.3333cccc.html'));
    const manager = makeManager({ hide_tablist: true });

    const own = await manager.createTabLine(makeTab(1, chrome.runtime.getURL('newtab.3333cccc.html')));
    const other = await manager.createTabLine(makeTab(2, chrome.runtime.getURL('newtab.html')));

    expect(own?.classList.contains('hidden')).toBe(true);
    expect(other?.classList.contains('hidden')).toBe(false);
  });

  it('hides the browser new tab page chrome://newtab/ and keeps other pages', async () => {
    getManifest.mockReturnValue(manifestWithNewTab('newtab.html'));
    const manager = makeManager({ hide_tablist: true });

    const browserNewTab = await manager.createTabLine(makeTab(1, 'chrome://newtab/'));
    const web = await manager.createTabLine(makeTab(2, 'https://example.com/'));
    const noUrl = await manager.createTabLine({ ...makeTab(3, ''), url: undefined });

    expect(browserNewTab?.classList.contains('hidden')).toBe(true);
    expect(web?.classList.contains('hidden')).toBe(false);
    expect(noUrl?.classList.contains('hidden')).toBe(false);
  });

  it('does not hide its own page when hide_tablist is off', async () => {
    getManifest.mockReturnValue(manifestWithNewTab('newtab.html'));
    const manager = makeManager({ hide_tablist: false });

    const own = await manager.createTabLine(makeTab(1, chrome.runtime.getURL('newtab.html')));

    expect(own?.classList.contains('hidden')).toBe(false);
  });

  it('has no own page URL when the manifest has no new tab override', async () => {
    getManifest.mockReturnValue(manifestWithNewTab());
    const manager = makeManager({ hide_tablist: true });

    const line = await manager.createTabLine(makeTab(1, chrome.runtime.getURL('newtab.html')));

    expect(line?.classList.contains('hidden')).toBe(false);
  });

  it('reads the manifest once, when the manager is created, not once per tab', async () => {
    getManifest.mockReturnValue(manifestWithNewTab('newtab.html'));
    const manager = makeManager({ hide_tablist: true });
    expect(getManifest).toHaveBeenCalledTimes(1);

    for (let id = 1; id <= 20; id++) await manager.createTabLine(makeTab(id, `https://example.com/${id}`));

    expect(getManifest).toHaveBeenCalledTimes(1);
  });
});
