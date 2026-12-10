/**
 * The system colour scheme (`prefers-color-scheme`) for the pages that follow it ("Follow OS" in
 * docs/design.md §3.1): reads it and tells a page when it changes while the page is open.
 * Does not decide whether a page follows the system (the caller checks its `theme_switch`) and does not apply a theme.
 * https://developer.mozilla.org/en-US/docs/Web/CSS/@media/prefers-color-scheme
 * https://developer.mozilla.org/en-US/docs/Web/API/MediaQueryList/change_event
 */

const DARK_QUERY = '(prefers-color-scheme: dark)';

/** Whether the system asks for a dark colour scheme right now. */
export function systemPrefersDark(): boolean {
  return window.matchMedia(DARK_QUERY).matches;
}

/**
 * Calls `onChange` whenever the system switches between light and dark, for the life of the page (no page of TabList
 * replaces its UI manager, so there is nothing to remove the listener for).
 * @param onChange - Re-applies the theme; the caller ignores the call unless its theme is "Follow OS".
 */
export function watchSystemTheme(onChange: () => void): void {
  window.matchMedia(DARK_QUERY).addEventListener('change', onChange);
}
