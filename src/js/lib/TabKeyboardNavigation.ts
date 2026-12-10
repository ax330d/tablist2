/**
 * Keyboard navigation inside the tab list: arrow keys, Shift+Arrow focus movement and the per-line options menu.
 * Does not create or update tab lines (see TabManager) and does not run tab actions (see TabActions).
 */
import { hasCommandModifier, isDragActive, isModalOpen } from './shortcuts';

/**
 * Owns the keyboard listeners of the tabs container and which line has its options open. The listeners are added once,
 * when the object is created, and live as long as the page: rendering replaces the lines, not the container.
 */
export class TabKeyboardNavigation {
  private currentOpenTabLine: HTMLElement | null = null;

  /**
   * @param container - The tabs container.
   */
  constructor(private container: HTMLElement) {
    this.setupKeyboardNavigation();
  }

  /** Forgets the open options of a line that has left the page (the list was cleared). */
  public reset(): void {
    this.currentOpenTabLine = null;
  }

  /**
   * Sets up keyboard navigation for tab lines, including Shift + Up/Down and Arrow key navigation.
   * @private
   */
  private setupKeyboardNavigation(): void {
    this.container.addEventListener('keydown', (e: KeyboardEvent) => {
      // The page behind a modal is inert anyway (second line of defence); during a drag the keys belong to it.
      if (isModalOpen() || isDragActive()) return;
      const activeElement = document.activeElement as HTMLElement;
      if (!activeElement || !this.container.contains(activeElement)) return;
      // Ctrl, Cmd or Alt with an arrow is a browser shortcut (back, forward): leave it alone.
      if (hasCommandModifier(e)) return;
      if (e.key === 'ArrowRight') {
        e.preventDefault();
        const tabLine = activeElement.closest('.data-container') as HTMLElement | null;

        const favicon = activeElement.closest('.favicon-container-image') as HTMLElement | null;
        if (favicon && favicon.hasAttribute('tabindex')) {
          favicon.removeAttribute('tabindex');
          tabLine?.focus();
          return;
        }

        if (tabLine) {
          this.openTabOptions(tabLine);
          const firstOption = tabLine.querySelector('.options-container > [tabindex="0"]') as HTMLElement | null;
          if (firstOption) firstOption.focus();
        }
        return;
      }

      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        if (this.currentOpenTabLine) {
          const option = activeElement.closest('.options-container > [tabindex="0"]') as HTMLElement | null;
          if (option) {
            const tabLine = option.closest('.data-container') as HTMLElement;
            this.closeTabOptions(tabLine);
            tabLine.focus();
          }
        } else {
          const favicon = activeElement.querySelector('.favicon-container-image') as HTMLElement | null;
          if (favicon) {
            favicon.setAttribute('tabindex', '0');
            if (favicon) {
              favicon.focus();
            }
          }
        }
        return;
      }

      // Shift key is needed because we may drag smth.
      if (!e.shiftKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return;
      e.preventDefault();

      // Lines inside the content of a folded group are inert and "Hide TabList" rows are `display: none`: focus cannot
      // land on either, so they are not in the cycle (a hidden row in it made the key stay on the current row).
      const focusableElements = Array.from(
        this.container.querySelectorAll<HTMLElement>('.data-container[tabindex="0"], .tab-group-header[tabindex="0"]'),
      ).filter((el) => !el.closest('[inert], .hidden'));
      const currentIndex = focusableElements.indexOf(activeElement);
      if (currentIndex === -1) return;

      const direction = e.key === 'ArrowUp' ? -1 : 1;
      let newIndex = this.wrapIndex(currentIndex + direction, focusableElements.length);

      const nextElement = focusableElements[newIndex];
      nextElement?.focus();
    });

    // Listen for focus changes (e.g., Tab key or Shift+Arrow Down)
    document.addEventListener('focusin', this.handleFocusChange.bind(this));
  }

  /**
   * Wraps the index around the array bounds for circular navigation.
   * @param index - The current index.
   * @param length - The length of the positions array.
   * @returns The wrapped index.
   * @private
   */
  private wrapIndex(index: number, length: number): number {
    return (index + length) % length;
  }

  /**
   * Handles focus changes to close tab options when focus moves outside the current tab line.
   * @param e - The focus event.
   * @private
   */
  private handleFocusChange(e: FocusEvent): void {
    const newFocusedElement = e.target as HTMLElement;
    // If there's an open tab line and focus moves outside it, close its options
    if (this.currentOpenTabLine && !this.currentOpenTabLine.contains(newFocusedElement)) {
      this.closeTabOptions(this.currentOpenTabLine);
      this.currentOpenTabLine = null;
    }
  }

  /**
   * Opens the options menu for a tab line.
   * @param tabLine - The tab line element to open options for.
   * @private
   */
  private openTabOptions(tabLine: HTMLElement): void {
    // Close any previously open options
    if (this.currentOpenTabLine) {
      this.closeTabOptions(this.currentOpenTabLine);
    }
    const optionsContainer = tabLine.querySelector('.options-container') as HTMLElement | null;
    if (optionsContainer) {
      optionsContainer.classList.add('options-open');
      this.currentOpenTabLine = tabLine;
    }
  }

  /**
   * Closes the options menu for a tab line.
   * @param tabLine - The tab line element to close options for.
   * @private
   */
  private closeTabOptions(tabLine: HTMLElement): void {
    const optionsContainer = tabLine.querySelector('.options-container') as HTMLElement | null;
    if (optionsContainer) {
      optionsContainer.classList.remove('options-open');
    }
    this.currentOpenTabLine = null;
  }
}
