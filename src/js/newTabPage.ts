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
import { parseOptions } from './lib/settings';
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
   * Renders all tabs in the current window, updating the UI.
   */
  private async renderTabs(): Promise<void> {
    chrome.tabs
      .query({ currentWindow: true })
      .then(async (tabs) => {
        this.uiManager.setObserver(this.container);
        await this.tabManager.renderTabs(tabs, this.groupManager);
        this.dragDropManager.cancelIfOriginGone();
        this.uiManager.checkUserTheme();
        this.uiManager.checkStyles();
      })
      .catch((err) => logError('renderTabs', err as string));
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
    this.tabManager = new TabManager(this.container, this.options);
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
      debounce(this.renderTabs.bind(this), 100),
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
  let options: Options;
  try {
    options = parseOptions(await chrome.storage.sync.get(KEY_OPTIONS));
    mirrorTheme(options.theme_switch);
  } catch (err) {
    logError('main', 'Failed to read the settings, using the defaults', err);
    options = parseOptions(undefined);
  }
  const uiManager = new UIManager(options);
  uiManager.checkStyles();
  uiManager.checkUserTheme();
  const page = new NewTabPage(uiManager, options);
  await page.initRendering();
}

main().catch((err) => logError('main', 'The new tab page failed to start', err));
