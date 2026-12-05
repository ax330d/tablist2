/**
 * Runs before the page paints: sets the colour mode from the theme mirror in `localStorage` so there is no flash of
 * the wrong theme. Does not read `chrome.storage` (too slow here) and does not apply any other style.
 */
(function () {
  try {
    const theme = localStorage.getItem('theme_switch');
    let mode = 'light';

    if (theme === 'dark_mode' || (theme === 'follow_os' && window.matchMedia('(prefers-color-scheme: dark)').matches)) {
      mode = 'dark';
    }

    document.documentElement.setAttribute('color-mode', mode);
  } catch (error) {
    // A classic script (it must run before the first paint) cannot import `logError`, so this is the one console
    // call outside logging.ts (eslint.config.js allows it for this file only).
    // https://parceljs.org/languages/javascript/#classic-scripts
    console.error('[theme-preload] Error setting preload theme', error);
    // Fallback to light mode on error
    document.documentElement.setAttribute('color-mode', 'light');
  }
})();
