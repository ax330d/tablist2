/**
 * Tab lines in the list: builds and updates a line from a tab, renders the whole list, and owns the bookkeeping of
 * removed lines (count, most recently used tab).
 * Does not decide where a created line goes (see TabPlacement) or react to events (see TabEventHandlers).
 */
import type { Options } from './constants';
import { FaviconHandler } from './Favicons';
import { GroupManager } from './GroupManager';
import { closeExtraTabListTabs, NEW_TAB_URL } from './KeepOneTabList';
import { logError, logInfo } from './logging';
import { setupFaviconActivation, setupTabActions } from './TabActions';
import { TabKeyboardNavigation } from './TabKeyboardNavigation';
import { findRow, setRowTabId } from './TabRow';
import { isSecureUrl, days, updateDomIndices } from './utils';

const E_TYPE = 'TabManager';

/**
 * Shows what a toggle button does now: its glyph, tooltip and accessible name change together (the button shows the
 * action, so "Unpin tab" while the tab is pinned). Written only when the state changed since the last call, as
 * this runs for every line on every render and update (a hot path); the template starts in the "Pin" / "Mute" state.
 */
function setActionState(button: HTMLElement, glyph: string, label: string): void {
  if (button.textContent === glyph) return;
  button.textContent = glyph;
  button.title = label;
  button.setAttribute('aria-label', label);
}

/** What a render needs to tell whether the tabs it was given are still the window's tabs: see `currentRevision`. */
export interface SnapshotMark {
  revision: number;
  /** The window the snapshot is of; `undefined` if Chrome did not say, then any change counts. */
  windowId: number | undefined;
}

/** How a render ended: its lines are in the list, a newer render took over, or the tabs it had were out of date. */
export type RenderResult = 'committed' | 'superseded' | 'stale';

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
  /** Number of tab lines in the list. */
  public tabCount: number = 0;
  /** Number of the latest `renderTabs` call; an older call that finishes later gives up (N5). */
  private renderGeneration = 0;
  /** Renders that have started and not yet put their lines in the list. */
  private pendingRenders = 0;
  /**
   * Structural changes (a tab or group created, removed, moved, attached, detached, replaced, or its group changed) as
   * they are reported, newest number last; a render that asked Chrome for its tabs before a change of its own window
   * must not put its list on the page (A2).
   */
  private structureRevision = 0;
  /** Revision of the latest structural change, by window id. */
  private lastChangeInWindow = new Map<number, number>();
  /** Revision of the latest change whose window is not known (`onReplaced` has none). */
  private lastChangeAnywhere = 0;
  private navigation: TabKeyboardNavigation;
  /** The most recently used tab that is not a TabList page, 0 if none; the target of "go to recent tab". */
  public recentActiveTabId: number;
  private recentActiveTime: number;
  /** The manifest never changes while the page is open, so the URL is worked out once. */
  private readonly ownPageUrl: string | null;
  /**
   * Creates a new TabManager instance.
   * @param container - The HTML element that will contain the tab lines.
   * @param options - Configuration options for tab rendering and behavior.
   * @param requestRender - Asks the page for one (debounced) render; used when a line was removed for a tab that may still exist.
   */
  constructor(
    container: HTMLElement,
    options: Options,
    private readonly requestRender: () => void,
  ) {
    this.container = container;
    this.options = options;
    this.ownPageUrl = newTabPageUrl();
    this.navigation = new TabKeyboardNavigation(container);
    setupFaviconActivation(container);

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
    setRowTabId(tabLine, tab.id!);
    tabLine.dataset['tabIndex'] = tab.index.toString();

    tabLine.querySelector('.drag-handle')?.setAttribute('draggable', 'true');
    await this.updateTabContent(tabLine, tab);
    setupTabActions(
      tabLine,
      (id) => this.removeTabLine(id),
      () => this.requestRender(),
    );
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
      if (spanIcon) setActionState(spanIcon, tab.pinned ? 'keep_off' : 'keep', tab.pinned ? 'Unpin tab' : 'Pin tab');
      pinIcon.style.display = tab.pinned ? 'initial' : 'none';
    }

    const muteIcon = tabLine.querySelector(selectors.mute) as HTMLElement | null;
    if (muteIcon) {
      const spanIcon = tabLine.querySelector('.options-container-mute') as HTMLElement | null;
      if (spanIcon) {
        const muted = !!tab.mutedInfo?.muted;
        setActionState(spanIcon, muted ? 'music_note' : 'music_off', muted ? 'Unmute tab' : 'Mute tab');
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
      // One URL for every path (first render, update, re-render): it changes only when the site or its icon does.
      const newFaviconUrl = await this.favHandler.faviconURL(tab.url, tab.favIconUrl);
      this.loadFavicon(newFaviconUrl, faviconElement);
    }

    const laElement = tabLine.querySelector(selectors.lastAccessed) as HTMLElement | null;
    if (laElement && tab.lastAccessed) {
      laElement.textContent = new Date(tab.lastAccessed).toLocaleString();
      // Only a line that is in the list counts: a line still being built may never get there (B2).
      if (tabLine.isConnected) this.trackRecent(tab);
    }

    // Every update decides again, in both directions: a tab that opens the new tab page later, or leaves it, follows.
    tabLine.classList.toggle('hidden', !!this.options.hide_tablist && !!tab.url && this.isOwnUrl(tab.url));
    tabLine.classList.toggle('discarded-tab', !!tab.discarded);
    tabLine.dataset['tabIndex'] = tab.index.toString();
    // The drag reads it: Chrome keeps pinned tabs before the others (see DragPlaceholder.buildDragPositions).
    const pinned = tab.pinned ? 'true' : 'false';
    if (tabLine.dataset['pinned'] !== pinned) tabLine.dataset['pinned'] = pinned;
  }

  /**
   * Records that the tabs of a window changed structurally. Called by the event handlers as the first, synchronous
   * step of an event (before any `await`), so a render that is about to commit sees it.
   * @param windowId - The window of the event; omit when the event does not say (it then counts for every window).
   */
  public noteStructureChange(windowId?: number): void {
    this.structureRevision++;
    if (windowId === undefined) this.lastChangeAnywhere = this.structureRevision;
    else this.lastChangeInWindow.set(windowId, this.structureRevision);
  }

  /** The revision to put in a `SnapshotMark`. Read it BEFORE asking Chrome for the tabs. */
  public currentRevision(): number {
    return this.structureRevision;
  }

  /** Whether a structural change of the snapshot's window was reported after the mark was taken. */
  private isStale(mark: SnapshotMark): boolean {
    if (this.lastChangeAnywhere > mark.revision) return true;
    if (mark.windowId === undefined) return this.structureRevision > mark.revision;
    return (this.lastChangeInWindow.get(mark.windowId) ?? 0) > mark.revision;
  }

  /**
   * Makes a tab the most recently used one if it is newer than the current one and is not a TabList page.
   * Called for lines that are in the list: when one is put there, and when one in the list is updated.
   * @param tab - The tab of a committed line.
   */
  public trackRecent(tab: chrome.tabs.Tab): void {
    if (!tab.lastAccessed || tab.lastAccessed <= this.recentActiveTime || this.isOwnUrl(tab.url || '')) return;
    this.recentActiveTime = tab.lastAccessed;
    this.recentActiveTabId = tab.id || 0;
  }

  /**
   * Renders a list of tabs into the container, organizing them into groups if applicable. A render whose `mark`
   * shows a change after the tabs were asked for puts nothing in the list (the caller schedules a fresh one).
   * @param tabs - The list of Chrome tabs to render.
   * @param groupManager - The GroupManager instance for handling tab groups.
   * @param mark - Taken (`currentRevision` and the window) before the tabs were asked for, as `NewTabPage.renderTabs` does.
   * @returns How the render ended.
   */
  public async renderTabs(
    tabs: chrome.tabs.Tab[],
    groupManager: GroupManager,
    mark: SnapshotMark,
  ): Promise<RenderResult> {
    this.pendingRenders++;
    try {
      return await this.render(tabs, groupManager, mark);
    } finally {
      this.pendingRenders--;
    }
  }

  /** Whether a render is building lines that are not in the list yet; a created tab must not add its own then. */
  public isRendering(): boolean {
    return this.pendingRenders > 0;
  }

  private async render(tabs: chrome.tabs.Tab[], groupManager: GroupManager, mark: SnapshotMark): Promise<RenderResult> {
    if (this.isStale(mark)) return 'stale'; // before the list is touched: the old one stays
    const generation = ++this.renderGeneration;
    // Cleared before the lines are built, not after: building 500 lines next to 500 old ones is 8 times slower in jsdom.
    this.clearList(groupManager);
    const fragment = document.createDocumentFragment();
    const sortedTabs = tabs.sort((a, b) => a.index - b.index);
    const tabLinePromises = sortedTabs.map((tab) => {
      return this.createTabLine(tab);
    });

    const tabLines = await Promise.all(tabLinePromises);
    // N5: a newer render has started while the lines were built; it will fill the list, this one must not.
    if (generation !== this.renderGeneration) return 'superseded';
    // Nothing is put in the list from a snapshot that a structural event has overtaken: the list stays empty, and
    // everything that follows the list (count, recent tab, navigation, groups) stays as `clearList` left it.
    if (mark && this.isStale(mark)) return 'stale';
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
    sortedTabs.forEach((tab, index) => {
      if (tabLines[index]) this.trackRecent(tab);
    });
    this.closeExtraNewTabs(sortedTabs);
    return 'committed';
  }

  /**
   * "Keep one TabList": with more than one new tab page in the window, closes the inactive ones except the last.
   * Only after a committed render, and each candidate is read again right before it is closed (KeepOneTabList).
   */
  private closeExtraNewTabs(sortedTabs: chrome.tabs.Tab[]): void {
    if (!this.options?.keep_one_tablist) return;
    const newTabs = sortedTabs.filter((tab) => tab.url === NEW_TAB_URL);
    const keeper = newTabs[newTabs.length - 1];
    if (!keeper || newTabs.length < 2) return;
    closeExtraTabListTabs(
      newTabs.slice(0, -1).filter((tab) => !tab.active),
      keeper,
      () => !!this.options?.keep_one_tablist,
    ).catch((err) => logError(E_TYPE, 'The cleanup of extra TabList tabs failed', err));
  }

  /** Empties the list and everything that describes its lines, so the page's state matches the empty DOM. */
  private clearList(groupManager: GroupManager): void {
    this.container.innerHTML = '';
    groupManager.resetGroupContainers();
    this.tabCount = 0;
    this.recentActiveTabId = 0;
    this.recentActiveTime = 0;
    this.navigation.reset();
  }

  /**
   * Loads and configures a favicon for a tab line, including click and keydown handlers.
   * @param newFaviconUrl - The URL of the favicon to load.
   * @param faviconElement - The HTML image element to display the favicon.
   * @private
   */
  private loadFavicon(newFaviconUrl: string, faviconElement: HTMLImageElement | null): void {
    if (!newFaviconUrl || !faviconElement || faviconElement.getAttribute('src') === newFaviconUrl) {
      return;
    }

    faviconElement.src = newFaviconUrl;
    // The inversion belongs to the previous image: it stays only if the analysis of this one sets it again, so a
    // failed analysis leaves a new icon as it is.
    if (faviconElement.style.filter) faviconElement.style.filter = '';
    // Analyzes image and inverts favicon colors if it will blend with background
    if (this.options.invert_favicons) {
      this.favHandler
        .analyzeColor(newFaviconUrl)
        .then((result) => {
          // A newer icon may have been assigned while this one was analysed; its own analysis decides then.
          if (faviconElement.getAttribute('src') !== newFaviconUrl) return;
          const attr = document.documentElement.getAttribute('color-mode');
          faviconElement.style.filter =
            (result.white && attr === 'light') || (result.black && attr === 'dark') ? 'invert(1)' : '';
        })
        .catch((err) => logError(E_TYPE, `Failed to analyze the favicon ${newFaviconUrl}`, err));
    }
  }

  /**
   * Takes the line of a tab out of the list and does the bookkeeping that goes with it: the count of lines and the
   * most recently used tab. The one owner of that, whichever of "the close finished", `onRemoved` and `onDetached`
   * comes first; the second one finds no line and does nothing.
   * @param tabId - The id of the tab that is gone from this window.
   */
  public removeTabLine(tabId: number): void {
    const tabLine = findRow(tabId);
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
}
