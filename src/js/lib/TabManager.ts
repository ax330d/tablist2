/**
 * Tab lines in the list: builds and updates a line from a tab, renders the whole list, and owns the bookkeeping of
 * removed lines (count, most recently used tab).
 * Does not decide where a created line goes (see TabPlacement) or react to events (see TabEventHandlers).
 */
import type { Options } from './constants';
import { FaviconHandler } from './Favicons';
import { GroupManager } from './GroupManager';
import { logError, logInfo } from './logging';
import { isPlainEnter } from './shortcuts';
import { getTabId, setupTabActions } from './TabActions';
import { TabKeyboardNavigation } from './TabKeyboardNavigation';
import { isSecureUrl, days, updateDomIndices } from './utils';

const E_TYPE = 'TabManager';

/**
 * URL of this extension's new tab page, read from the manifest (the build writes the real file name there).
 * https://developer.chrome.com/docs/extensions/reference/api/runtime#method-getManifest
 * @returns The `chrome-extension://` URL, or `null` if the manifest has no new tab override.
 */
function newTabPageUrl(): string | null {
  const page = chrome.runtime.getManifest().chrome_url_overrides?.['newtab'];
  return page ? chrome.runtime.getURL(page) : null;
}

/**
 * Manages the creation and rendering of tab lines in a Chrome extension.
 * This class is responsible for creating, updating, and handling interactions with tab lines,
 * which represent individual tabs in the extension's UI.
 */
export class TabManager {
  private favHandler: FaviconHandler;
  private container: HTMLElement;
  private options: Options;
  public tabCount: number = 0;
  /** Number of the latest `renderTabs` call; an older call that finishes later gives up (N5). */
  private renderGeneration = 0;
  /** Renders that have started and not yet put their lines in the list. */
  private pendingRenders = 0;
  public recentActiveTabId: number;
  private recentActiveTime: number;
  /** The manifest never changes while the page is open, so the URL is worked out once. */
  private readonly ownPageUrl: string | null;
  /**
   * Creates a new TabManager instance.
   * @param container - The HTML element that will contain the tab lines.
   * @param options - Configuration options for tab rendering and behavior.
   */
  constructor(container: HTMLElement, options: Options) {
    this.container = container;
    this.options = options;
    this.ownPageUrl = newTabPageUrl();
    new TabKeyboardNavigation(container);
    this.setupFaviconActions();

    this.recentActiveTabId = 0;
    this.recentActiveTime = 0;
    this.favHandler = new FaviconHandler();
  }

  /**
   * Tells whether a tab URL is a TabList page: the browser's `chrome://newtab/` or this extension's own page.
   * @param url - The tab URL; empty if the tab has none.
   * @returns `true` for TabList's own new tab page.
   */
  private isOwnUrl(url: string): boolean {
    return url === 'chrome://newtab/' || (this.ownPageUrl !== null && url === this.ownPageUrl);
  }

  /**
   * Creates a new tab line element for a given Chrome tab.
   * @param tab - The Chrome tab to create a line for.
   * @returns The created tab line element, or `null` if the template is not found.
   */
  public async createTabLine(tab: chrome.tabs.Tab): Promise<HTMLElement | null> {
    const template = document.querySelector('#line-template') as HTMLTemplateElement | null;
    if (!template) return null;

    const timestamp = Date.now();
    if (this.options.discard_old_tabs > 0 && !tab.discarded && tab.lastAccessed) {
      if (timestamp - days(this.options.discard_old_tabs) > tab.lastAccessed) {
        chrome.tabs
          .discard(tab.id)
          .catch((err) => logError(E_TYPE, `Failed to auto-discard the old tab ${tab.id}`, err));
        logInfo(E_TYPE, `Auto discarded old tab: ${tab.lastAccessed} - ${tab.url}`);
      }
    }

    const tabLine = template.content.firstElementChild!.cloneNode(true) as HTMLElement;
    tabLine.setAttribute('tabindex', '0');
    tabLine.dataset['tabId'] = tab.id!.toString();
    tabLine.dataset['tabIndex'] = tab.index.toString();

    tabLine.querySelector('.drag-handle')?.setAttribute('draggable', 'true');
    await this.updateTabContent(tabLine, tab);
    setupTabActions(tabLine, (id) => this.removeTabLine(id));
    if (!this.options.show_full_title) {
      tabLine.querySelector('.text-container-title')?.classList.add('hide-text-overflow');
    }
    if (!this.options.show_full_url) {
      tabLine.querySelector('.tab-url-time')?.classList.add('hide-text-overflow');
    }

    return tabLine;
  }

  /**
   * Updates the content of a tab line element based on the tab's properties.
   * @param tabLine - The tab line element to update.
   * @param tab - The Chrome tab containing the updated information.
   * @param changeInfo - Optional change information for partial updates (e.g., favicon or status).
   */
  public async updateTabContent(
    tabLine: HTMLElement,
    tab: chrome.tabs.Tab,
    changeInfo: chrome.tabs.OnUpdatedInfo | null = null,
  ): Promise<void> {
    const selectors = {
      title: '.text-container-title',
      url: '.text-container-url',
      lock: '.text-container-lock',
      pin: '.text-container-pin',
      mute: '.text-container-mute',
      audio: '.text-container-audio',
      froze: '.text-container-froze',
      favicon: '.favicon-container-image',
      lastAccessed: '.text-container-la',
    };

    const faviconElement = tabLine.querySelector(selectors.favicon) as HTMLImageElement | null;

    if (changeInfo) {
      if (changeInfo.status === 'loading') tabLine.classList.add('reload');
      if (changeInfo.status === 'complete') tabLine.classList.remove('reload');
      // This is sort of a hack. Sometimes Chrome does not load favicon for us?
      if (changeInfo.favIconUrl && tab.url) {
        const newFaviconUrl = await this.favHandler.faviconURL(tab.url, true);
        this.loadFavicon(newFaviconUrl, faviconElement);
      }
    }

    const titleElement = tabLine.querySelector(selectors.title) as HTMLElement | null;
    if (titleElement) titleElement.textContent = tab.title || '';

    const urlElement = tabLine.querySelector(selectors.url) as HTMLElement | null;
    if (urlElement) urlElement.textContent = tab.url || '';

    const lockIcon = tabLine.querySelector(selectors.lock) as HTMLElement | null;
    if (lockIcon) lockIcon.style.display = isSecureUrl(tab.url || '') ? 'none' : 'initial';

    const pinIcon = tabLine.querySelector(selectors.pin) as HTMLElement | null;
    if (pinIcon) {
      const spanIcon = tabLine.querySelector('.options-container-pin') as HTMLElement | null;
      if (spanIcon) {
        tab.pinned ? (spanIcon.textContent = 'keep_off') : (spanIcon.textContent = 'keep');
      }
      pinIcon.style.display = tab.pinned ? 'initial' : 'none';
    }

    const muteIcon = tabLine.querySelector(selectors.mute) as HTMLElement | null;
    if (muteIcon) {
      const spanIcon = tabLine.querySelector('.options-container-mute') as HTMLElement | null;
      if (spanIcon) {
        tab.mutedInfo?.muted ? (spanIcon.textContent = 'music_note') : (spanIcon.textContent = 'music_off');
      }
      muteIcon.style.display = tab.mutedInfo?.muted ? 'initial' : 'none';
    }

    const audioIcon = tabLine.querySelector(selectors.audio) as HTMLElement | null;
    if (audioIcon) {
      audioIcon.style.display = tab.audible ? 'inline-block' : 'none';
    }

    const frozeIcon = tabLine.querySelector(selectors.froze) as HTMLElement | null;
    // `Tab.frozen` needs Chrome 132, which is why `minimum_chrome_version` is 132.
    // https://developer.chrome.com/docs/extensions/reference/api/tabs#property-Tab-frozen
    if (frozeIcon) frozeIcon.style.display = tab.frozen ? 'inline-block' : 'none';

    if (tab.url) {
      const newFaviconUrl = await this.favHandler.faviconURL(tab.url);
      this.loadFavicon(newFaviconUrl, faviconElement);
    }

    const laElement = tabLine.querySelector(selectors.lastAccessed) as HTMLElement | null;
    if (laElement && tab.lastAccessed) {
      laElement.textContent = new Date(tab.lastAccessed).toLocaleString();
      if (tab.lastAccessed > this.recentActiveTime && !this.isOwnUrl(tab.url || '')) {
        this.recentActiveTime = tab.lastAccessed;
        this.recentActiveTabId = tab.id || 0;
      }
    }

    // Every update decides again, in both directions: a tab that opens the new tab page later, or leaves it, follows.
    tabLine.classList.toggle('hidden', !!this.options.hide_tablist && !!tab.url && this.isOwnUrl(tab.url));
    tabLine.classList.toggle('discarded-tab', !!tab.discarded);
    tabLine.dataset['tabIndex'] = tab.index.toString();
  }

  /**
   * Renders a list of tabs into the container, organizing them into groups if applicable.
   * @param tabs - The list of Chrome tabs to render.
   * @param groupManager - The GroupManager instance for handling tab groups.
   */
  public async renderTabs(tabs: chrome.tabs.Tab[], groupManager: GroupManager): Promise<void> {
    this.pendingRenders++;
    try {
      await this.render(tabs, groupManager);
    } finally {
      this.pendingRenders--;
    }
  }

  /** Whether a render is building lines that are not in the list yet; a created tab must not add its own then. */
  public isRendering(): boolean {
    return this.pendingRenders > 0;
  }

  private async render(tabs: chrome.tabs.Tab[], groupManager: GroupManager): Promise<void> {
    const generation = ++this.renderGeneration;
    // Cleared before the lines are built, not after: building 500 lines next to 500 old ones is 8 times slower in jsdom.
    this.container.innerHTML = '';
    groupManager.resetGroupContainers();
    const fragment = document.createDocumentFragment();
    const sortedTabs = tabs.sort((a, b) => a.index - b.index);
    // Find all newtab instances
    const newtabInstances = sortedTabs.filter((tab) => tab.url === 'chrome://newtab/');
    if (newtabInstances.length > 1) {
      // Remove all newtab instances except the last one
      if (this.options?.keep_one_tablist) {
        // Remove all newtab instances except the last one
        newtabInstances.slice(0, -1).forEach((tab) => {
          if (tab.id && !tab.active) {
            chrome.tabs
              .remove(tab.id)
              .catch((err) => logError(E_TYPE, `Failed to close the extra TabList tab ${tab.id}`, err));
          }
        });
      }
    }

    const tabLinePromises = sortedTabs.map((tab) => {
      return this.createTabLine(tab);
    });

    const tabLines = await Promise.all(tabLinePromises);
    // N5: a newer render has started while the lines were built; it will fill the list, this one must not.
    if (generation !== this.renderGeneration) return;
    this.tabCount = tabLines.filter(Boolean).length;

    tabLines.forEach((tabLine, index) => {
      const tab = sortedTabs[index];
      if (tab && tabLine) {
        if (tab.groupId !== -1) {
          groupManager.appendToGroup(tab, tabLine, fragment);
        } else {
          fragment.appendChild(tabLine);
        }
      }
    });

    this.container.appendChild(fragment);
  }

  /**
   * Loads and configures a favicon for a tab line, including click and keydown handlers.
   * @param newFaviconUrl - The URL of the favicon to load.
   * @param faviconElement - The HTML image element to display the favicon.
   * @private
   */
  private loadFavicon(newFaviconUrl: string, faviconElement: HTMLImageElement | null): void {
    if (!newFaviconUrl || !faviconElement || faviconElement.src === newFaviconUrl) {
      return;
    }

    faviconElement.src = newFaviconUrl;
    // Analyzes image and inverts favicon colors if it will blend with background
    if (this.options.invert_favicons) {
      this.favHandler
        .analyzeColor(newFaviconUrl)
        .then((result) => {
          const attr = document.documentElement.getAttribute('color-mode');
          faviconElement.style.filter =
            (result.white && attr === 'light') || (result.black && attr === 'dark') ? 'invert(1)' : '';
        })
        .catch((err) => logError(E_TYPE, `Failed to analyze the favicon ${newFaviconUrl}`, err));
    }
  }

  /**
   * Adds the favicon's click and Enter handlers once, on the container, for every favicon now and later (`click` and
   * `keydown` bubble). The favicon switches to its tab. The selection handler (DialogManager) skips clicks on a
   * favicon by the same selector, so a Shift+click there is not also a selection.
   */
  private setupFaviconActions(): void {
    const faviconOf = (e: Event): Element | null =>
      e.target instanceof Element ? e.target.closest('.favicon-container-image') : null;
    const activate = (e: MouseEvent | KeyboardEvent): void => {
      const tabId = this.getTabLineFromEvent(e);
      if (!tabId) return;
      chrome.tabs
        .update(tabId, { active: true })
        .catch((err) => logError(E_TYPE, `Failed to activate tab ${tabId}`, err));
    };

    this.container.addEventListener('click', (e: MouseEvent) => {
      // DialogManager's selection click ignores favicon clicks by the same selector, so a Shift+click here only
      // switches the tab; no dependence on the order in which the listeners were added.
      if (!faviconOf(e)) return;
      activate(e);
    });

    this.container.addEventListener('keydown', (e: KeyboardEvent) => {
      const favicon = faviconOf(e);
      if (!favicon) return;
      if (isPlainEnter(e)) {
        activate(e);
      }
      if (e.key === 'Tab') {
        favicon.removeAttribute('tabindex');
      }
    });
  }

  /**
   * Takes the line of a tab out of the list and does the bookkeeping that goes with it: the count of lines and the
   * most recently used tab. The one owner of that, whichever of "the close finished", `onRemoved` and `onDetached`
   * comes first; the second one finds no line and does nothing.
   * @param tabId - The id of the tab that is gone from this window.
   */
  public removeTabLine(tabId: number): void {
    const tabLine = this.container.querySelector(`[data-tab-id="${tabId}"]`);
    if (!tabLine) return;
    tabLine.remove();
    this.tabCount--;
    this.resetActiveTabId(tabId);
    updateDomIndices(this.container);
  }

  /**
   * Called when a tab line is removed: if it was the most recently used tab, finds the newest of the others
   * (not this page itself), so "scroll to the active tab" keeps working.
   * @param removedTabId - The id of the closed tab.
   */
  public resetActiveTabId(removedTabId: number): void {
    if (this.recentActiveTabId !== removedTabId) return;
    this.recentActiveTabId = 0;
    this.recentActiveTime = 0;
    chrome.tabs
      .query({ currentWindow: true })
      .then((tabs) => {
        for (const tab of tabs) {
          if (tab.id === undefined || tab.id === removedTabId || !tab.lastAccessed) continue;
          if (this.isOwnUrl(tab.url || '') || tab.lastAccessed <= this.recentActiveTime) continue;
          this.recentActiveTime = tab.lastAccessed;
          this.recentActiveTabId = tab.id;
        }
      })
      .catch((err) => logError(E_TYPE, 'Failed to query the tabs of the current window', err));
  }

  /**
   * Retrieves the tab ID from a mouse or keyboard event.
   * @param e - The mouse or keyboard event.
   * @returns The tab ID as a number, or `null` if the tab line cannot be found.
   * @private
   */
  private getTabLineFromEvent(e: MouseEvent | KeyboardEvent): number | null {
    if (!e.target) {
      logError(E_TYPE, 'e.target is nul or undefined');
      return null;
    }
    const tabLine = (e.target as HTMLElement).closest('.data-container') as HTMLElement;
    if (!tabLine) {
      logError(E_TYPE, 'tabLine is nul or undefined');
      return null;
    }
    return getTabId(tabLine);
  }
}
