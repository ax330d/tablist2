/**
 * Entry point of the new tab page: reads the settings and the saved fold state once, builds the managers, renders the
 * tabs and re-renders when asked (debounced).
 * Holds no tab, group or drag logic of its own (see lib/).
 */
import { TabManager } from './lib/TabManager';
import { GroupManager, parseGroupStates } from './lib/GroupManager';
import { DragDropManager } from './lib/DragDropManager';
import { EventListenerManager } from './lib/EventListenerManager';
import { DialogManager } from './lib/DialogManager';
import { KEY_OPTIONS, type Options } from './lib/constants';
import { OptionRevisions, parseOptions } from './lib/settings';
import { logError } from './lib/logging';
import { mirrorTheme } from './lib/themeMirror';
import { UIManager } from './lib/UIManager';

/**
 * Creates a debounced version of a function to limit its execution rate.
 * @template T - The function type to debounce.
 * @param {T} func - The function to debounce.
 * @param {number} wait - The debounce delay in milliseconds.
 * @returns {(...args: Parameters<T>) => void} The debounced function.
 */
function debounce<T extends (...args: any[]) => void>(func: T, wait: number): (...args: Parameters<T>) => void {
  let timeout: ReturnType<typeof setTimeout> | null = null;
  return (...args: Parameters<T>) => {
    if (timeout !== null) clearTimeout(timeout);
    timeout = setTimeout(() => func(...args), wait);
  };
}

/**
 * Manages the new tab page functionality, initializing managers and rendering tabs.
 */
export class NewTabPage {
  private tabManager!: TabManager;
  private groupManager!: GroupManager;
  private dragDropManager!: DragDropManager;
  private dialogManager!: DialogManager;
  private container: HTMLDivElement;
  /** Asks for a render, debounced: any number of requests within 100 ms make one render. */
  private requestRender = debounce(() => void this.renderTabs(), 100);

  /**
   * Initializes the NewTabPage with UI manager and options, setting up all managers.
   * @param {UIManager} uiManager - The UI manager instance.
   * @param {Options} options - Configuration options for the extension.
   */
  constructor(
    private uiManager: UIManager,
    private options: Options,
  ) {
    this.container = document.getElementById('tabs-container') as HTMLDivElement;
    if (!this.container) throw new Error('Tabs container not found');
    this.uiManager = uiManager;
  }

  /**
   * Renders all tabs in the current window, updating the UI. The structural-change mark is taken first, then the
   * window is asked for, then its tabs: a tab event that arrives after the mark makes the snapshot stale, and a stale
   * snapshot is never put on the page; one fresh render is scheduled instead (`requestRender` coalesces them).
   * Resolves when the list is committed, or the fresh render is scheduled; never rejects.
   */
  private async renderTabs(): Promise<void> {
    try {
      const revision = this.tabManager.currentRevision();
      const windowId = (await chrome.windows.getCurrent()).id;
      const tabs = await chrome.tabs.query(windowId === undefined ? { currentWindow: true } : { windowId });
      this.uiManager.setObserver(this.container);
      const result = await this.tabManager.renderTabs(tabs, this.groupManager, { revision, windowId });
      if (result === 'stale') this.requestRender();
      if (result !== 'superseded') this.dragDropManager.cancelIfOriginGone();
      this.uiManager.checkUserTheme();
      this.uiManager.checkStyles();
    } catch (err) {
      logError('NewTabPage', 'Failed to render the tab list', err);
    }
  }

  /**
   * Reads the saved fold state of the groups; an unreadable or malformed value gives an empty state.
   */
  private async readGroupStates(): Promise<ReturnType<typeof parseGroupStates>> {
    try {
      const data = await chrome.storage.session.get('groupStates');
      return parseGroupStates(data['groupStates']);
    } catch (err) {
      logError('initRendering', 'Failed to read the group fold states', err);
      return {};
    }
  }

  /**
   * Initiates the initial rendering of tabs.
   */
  public async initRendering() {
    const groupStates = await this.readGroupStates();
    this.tabManager = new TabManager(this.container, this.options, this.requestRender);
    this.groupManager = new GroupManager(this.container, groupStates, this.options);
    this.dragDropManager = new DragDropManager(this.container, this.groupManager);
    this.dialogManager = new DialogManager(this.container);

    new EventListenerManager(
      this.container,
      this.tabManager,
      this.groupManager,
      this.dragDropManager,
      this.uiManager,
      this.options,
      this.requestRender,
    );

    this.uiManager.setupUI(this.container, this.tabManager);
    this.uiManager.initializeToggleButton();
    this.dialogManager.setupTabSelection();

    // Connect DialogManager and GroupManager for selection state checking
    this.groupManager.setDialogManager(this.dialogManager);

    await this.renderTabs();
  }
}

async function main() {
  // The manager listens for theme changes from here on, before the first read, so a change that arrives while the
  // read is under way is kept and the older read does not replace it (or the theme mirror).
  const revisions = new OptionRevisions();
  const options = parseOptions(undefined);
  const uiManager = new UIManager(options, revisions);
  try {
    revisions.mergeRead(options, parseOptions(await chrome.storage.sync.get(KEY_OPTIONS)));
    if (!revisions.wasObserved('theme_switch')) mirrorTheme(options.theme_switch);
  } catch (err) {
    logError('main', 'Failed to read the settings, using the defaults', err);
  }
  uiManager.checkStyles();
  uiManager.checkUserTheme();
  const page = new NewTabPage(uiManager, options);
  await page.initRendering();
}

main().catch((err) => logError('main', 'The new tab page failed to start', err));
