/**
 * Page-level UI of the new tab page: theme and style from the settings, the theme buttons, the footer buttons and
 * popups, scrolling and "go to the most recent tab".
 * Does not render tab lines (see TabManager).
 */
import type { Options } from './constants';
import { DEBUG, logError, logInfo } from './logging';
import { showPopup } from './popup';
import { validOption, type OptionRevisions } from './settings';
import type { StorageFeed } from './StorageFeed';
import { mirrorTheme } from './themeMirror';
import { systemPrefersDark, watchSystemTheme } from './systemTheme';
import { TabManager } from './TabManager';
import { findRow } from './TabRow';

const E_TYPE = 'UIManager';

/**
 * Sets the theme styles on the document's root element by applying CSS variables and a color mode.
 * @param fromColor - The starting color of the background gradient.
 * @param toColor - The ending color of the background gradient.
 * @param radius - The angle of the gradient in degrees.
 * @param colorMode - The color mode to set ('light' or 'dark').
 */
function setThemeStyles(fromColor: string, toColor: string, radius: number, colorMode: 'light' | 'dark'): void {
  const root = document.documentElement;
  root.style.setProperty('--bg-gradient-start', fromColor);
  root.style.setProperty('--bg-gradient-end', toColor);
  root.style.setProperty('--bg-gradient-deg', `${radius}deg`);
  root.setAttribute('color-mode', colorMode);
}

/** The page-level UI of the new tab page: theme, style, footer buttons, popups and scrolling. */
export class UIManager {
  private options: Options;
  private container: HTMLElement | null = null;
  private tabManager: TabManager | null = null;
  /** The theme this page has just saved, until the matching `storage.onChanged` echo arrives (or the save fails). */
  private pendingThemeSave: string | null = null;

  private revisions: OptionRevisions;

  /**
   * @param options - The page's settings; may still be the defaults while the first read is under way.
   * @param feed - The page's storage listener (see StorageFeed): it has applied a theme change to `options` and noted
   *   it in its revisions before this manager hears of it, so a write or read that finishes after a newer change
   *   neither sets the theme nor the mirror. Build the feed and this manager BEFORE the first read.
   */
  constructor(options: Options, feed: StorageFeed) {
    this.options = options;
    this.revisions = feed.revisions;

    // Re-apply styles whenever theme_switch changes in sync storage
    feed.subscribe({
      onSyncChanged: (_changes, applied) => {
        if (!applied.includes('theme_switch')) return;
        mirrorTheme(this.options.theme_switch);
        this.checkStyles();
        this.checkUserTheme();
      },
    });
    // "Follow OS" follows the system while the page is open, not only at load.
    watchSystemTheme(() => {
      if (this.options.theme_switch === 'follow_os') this.checkStyles();
    });
  }

  /** Applies the font sizes, the theme, the interface style and the compact view from the settings. */
  public checkStyles(): void {
    const root = document.documentElement;
    root.style.setProperty('--dynamic-font-size-title', `${this.options.title_font_size.toFixed(2)}rem`);
    root.style.setProperty('--dynamic-font-size-info', `${this.options.info_font_size.toFixed(2)}rem`);

    switch (this.options.theme_switch) {
      case 'follow_os':
        systemPrefersDark() ? this.enableDarkTheme() : this.enableLightTheme();
        break;
      case 'dark_mode':
        this.enableDarkTheme();
        break;
      default:
        this.enableLightTheme();
    }

    const style = this.options.selected_style;
    if (style === 'square_style' || style === 'round_style') {
      root.setAttribute('ui-style', style);
    } else {
      logError(E_TYPE, `No such style: ${style}!`);
    }

    this.options.compact_view ? root.setAttribute('ui-view', 'compact') : root.removeAttribute('ui-view');
  }

  /**
   * Marks the chosen theme button, checks its radio (the radio shows the applied theme, also when it was set by a
   * saved choice or another page, and again after a save failed) and shows the page (removes the `preload` class).
   */
  public checkUserTheme(): void {
    document
      .querySelectorAll<HTMLInputElement>('input[name="theme_switch"]')
      .forEach((radio) => (radio.checked = radio.value === this.options.theme_switch));
    document.querySelectorAll('.mode-item').forEach((label) => label.classList.remove('selected'));
    const label = document.querySelector(`label[for="${this.options.theme_switch}"]`) as HTMLElement | null;
    if (label) label.classList.add('selected');
    document.body.classList.remove('preload');
  }

  /**
   * Tells whether a `storage.onChanged` event is only the echo of this page's own theme save (N10): the theme
   * is applied already and nothing needs a re-render. The expected echo is used up by the first event of any kind:
   * a save that failed or changed nothing (Chrome sends no event for it) is forgotten as soon as another event
   * arrives, so it cannot swallow a later change from another page. An echo that arrives after some other event is
   * treated as foreign: one more, harmless, re-render.
   * @param changes - The changed keys of a `sync` event.
   */
  public consumeOwnThemeEcho(changes: Record<string, chrome.storage.StorageChange>): boolean {
    const keys = Object.keys(changes);
    const isEcho =
      this.pendingThemeSave !== null &&
      keys.length === 1 &&
      keys[0] === 'theme_switch' &&
      changes['theme_switch']?.newValue === this.pendingThemeSave;
    this.pendingThemeSave = null;
    return isEcho;
  }

  /** Makes the theme buttons save the chosen theme to `chrome.storage.sync` and mirror it once it is saved. */
  public initializeToggleButton(): void {
    document.querySelectorAll<HTMLInputElement>('input[name="theme_switch"]').forEach((radio) =>
      radio.addEventListener('change', () => {
        if (!radio.checked) return;
        // the onChanged handler will pick this up and re-apply styles/UI
        const theme = validOption('theme_switch', radio.value);
        this.pendingThemeSave = theme;
        const token = this.revisions.begin('theme_switch');
        chrome.storage.sync
          .set({ theme_switch: theme })
          .then(() => {
            // Only a saved theme is mirrored (docs/design.md §3.2), and not over a newer one that arrived meanwhile.
            if (this.revisions.isCurrent('theme_switch', token)) mirrorTheme(theme);
          })
          .catch((err) => {
            this.pendingThemeSave = null;
            logError(E_TYPE, 'Failed to save the theme', err);
            this.checkUserTheme(); // the radio goes back to the theme that is stored and applied
          });
      }),
    );
  }

  /**
   * Sets up the UI by initializing the container, tab manager, and event listeners for footer buttons and header interactions.
   * @param container - The HTML element that will contain the tab list.
   * @param tabManager - The TabManager instance for managing tab lines.
   * @throws {Error} Throws an error if the container is not set.
   */
  public setupUI(container: HTMLElement, tabManager: TabManager): void {
    this.container = container;
    this.tabManager = tabManager;

    if (!this.container) throw new Error('Container not set for setupUI');
    this.container.setAttribute('role', 'list');

    const footerButtons = [
      { id: 'footer-help', popup: 'menu-help' },
      { id: 'footer-about', popup: 'menu-about' },
      { id: 'footer-a11y', popup: 'menu-a11y' },
      { id: 'footer-options', action: () => this.openOptions() },
      { id: 'page-scroll-up', action: () => this.scrollUp() },
      { id: 'page-scroll-down', action: () => this.scrollDown() },
      { id: 'go-to-recent', action: () => this.goToRecentTab() },
    ];
    if (DEBUG) {
      footerButtons.push({ id: 'footer-check', action: () => this.checkIntegrity() });
    }

    footerButtons.forEach(({ id, popup, action }) => {
      const btn = document.getElementById(id) as HTMLElement | null;
      btn?.addEventListener('keyup', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          popup ? showPopup(popup, btn) : action?.();
        }
      });
      btn?.addEventListener('click', (e: Event) => {
        e.preventDefault();
        popup ? showPopup(popup, btn) : action?.();
      });
    });

    const headerText = document.getElementById('headerText') as HTMLElement | null;
    if (headerText && this.tabManager) {
      headerText.style.transition = 'opacity 0.5s ease';
      const header = document.getElementById('header');
      header?.addEventListener('keydown', (e) => {
        if (e.key !== 'Enter') {
          return;
        }
        this.headerShowInfo(headerText);
        setTimeout(() => {
          this.headerHideInfo(headerText);
        }, 2_000);
      });
      header?.addEventListener('mouseenter', () => {
        this.headerShowInfo(headerText);
      });
      header?.addEventListener('mouseleave', () => {
        this.headerHideInfo(headerText);
      });
    } else if (!headerText) {
      logError(E_TYPE, 'No header text!');
    }
  }

  private openOptions() {
    location.href = chrome.runtime.getURL('options.html');
  }

  private scrollUp() {
    window.scrollTo({
      top: 0,
      behavior: 'smooth',
    });
  }

  private scrollDown() {
    window.scrollTo({
      top: document.body.scrollHeight,
      behavior: 'smooth',
    });
  }

  private goToRecentTab() {
    if (this.tabManager?.recentActiveTabId) {
      const element = findRow(this.tabManager.recentActiveTabId);
      if (element && element.parentElement) {
        const parent = element.parentElement;
        const isInGroup = parent.classList.contains('tab-group-content') || false;
        element.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'center' });
        if (isInGroup) {
          if (parent.parentElement?.classList.contains('collapsed')) {
            (parent.parentElement?.firstElementChild as HTMLElement)?.click();
          }
        }
        element.classList.add('flash');
        setTimeout(() => {
          element.classList.remove('flash');
        }, 5000);
        return;
      }
    }

    this.scrollDown();
  }

  private headerShowInfo(headerText: HTMLElement) {
    if (!headerText.dataset['originalText']) {
      headerText.dataset['originalText'] = headerText.textContent || '';
    }
    headerText.style.opacity = '0';
    setTimeout(() => {
      headerText.textContent = `${this.tabManager?.tabCount} tabs opened`;
      headerText.style.opacity = '1';
    }, 300);
  }

  private headerHideInfo(headerText: HTMLElement) {
    headerText.style.opacity = '0';
    setTimeout(() => {
      headerText.textContent = headerText.dataset['originalText'] || '';
      headerText.style.opacity = '1';
    }, 300);
  }

  private enableLightTheme(): void {
    setThemeStyles(this.options.light_from_color, this.options.light_to_color, this.options.light_radius, 'light');
  }

  private enableDarkTheme(): void {
    setThemeStyles(this.options.dark_from_color, this.options.dark_to_color, this.options.dark_radius, 'dark');
  }

  /**
   * Sets up a MutationObserver to maintain scroll position when the container's content changes.
   * @param container - The HTML element to observe for changes.
   */
  public setObserver(container: HTMLElement): void {
    const currentScrollTop = document.documentElement.scrollTop || document.body.scrollTop;
    const observer = new MutationObserver((_mutations, obs) => {
      if (container.childElementCount > 0) {
        window.scrollTo({ top: currentScrollTop, left: 0, behavior: 'instant' });
        obs.disconnect();
      }
    });
    observer.observe(container, { childList: true });
  }

  /**
   * Performs an integrity check to ensure the DOM matches the current tabs, reporting any discrepancies.
   * @throws {Error} Throws an error if the container or TabManager is not set.
   * @private
   */
  private checkIntegrity(): void {
    if (!this.container || !this.tabManager) throw new Error('Container or TabManager not set');
    // https://developer.chrome.com/docs/extensions/reference/api/tabs#method-query
    chrome.tabs
      .query({ currentWindow: true })
      .then((tabs) => {
        const errors: string[] = [];
        const domElements = Array.from(this.container!.querySelectorAll('.data-container')) as HTMLElement[];

        tabs
          .sort((a, b) => a.index - b.index)
          .forEach((tab, i) => {
            const tabElement = domElements.find((el) => el.dataset['tabId'] === String(tab.id));
            const domTabIndex = tabElement?.dataset['tabIndex'];
            if (parseInt(domTabIndex || '', 10) !== tab.index) {
              errors.push(`Tab ${tab.id} has wrong DOM tabindex: ${domTabIndex} vs ${tab.index}`);
            }

            if (!tabElement) {
              errors.push(`Tab ${tab.id} not found in DOM. URL: ${tab.url}`);
            } else if (domElements.indexOf(tabElement) !== i) {
              errors.push(
                `Tab ${tab.id} index mismatch: DOM index = ${domElements.indexOf(tabElement)}, expected = ${i}`,
              );
            }
          });

        const footerCheck = document.querySelector('#footer-check') as HTMLElement | null;
        if (errors.length > 0) {
          logError('[checkIntegrity]', 'Integrity check errors:', errors);
          if (footerCheck) footerCheck.style.color = 'red';
          alert('IC Error!');
        } else {
          logInfo('[checkIntegrity]', 'Integrity check passed.');
          if (footerCheck) footerCheck.style.color = 'green';
        }
      })
      .catch((err: unknown) => logError('[checkIntegrity]', 'Failed to read the tabs:', err));
  }
}
