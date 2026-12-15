/**
 * `window.matchMedia` for jsdom, which has none: `(prefers-color-scheme: dark)` and `(prefers-reduced-motion: reduce)` are
 * modelled, as light and with motion until a test calls `setSystemDark` or `setReducedMotion`. A change fires the `change`
 * event of every list that was asked for the changed query, as a browser does, with the new `matches` on the event.
 * https://developer.mozilla.org/en-US/docs/Web/API/MediaQueryList/change_event
 */
const lists = new Set<FakeMediaQueryList>();
const DARK = '(prefers-color-scheme: dark)';
const REDUCED = '(prefers-reduced-motion: reduce)';
let dark = false;
let reduced = false;

/** The `change` event of a `MediaQueryList` (`MediaQueryListEvent`: jsdom has none). */
class FakeChange extends Event {
  constructor(readonly matches: boolean) {
    super('change');
  }
}

class FakeMediaQueryList extends EventTarget {
  constructor(readonly media: string) {
    super();
    lists.add(this);
  }
  get matches(): boolean {
    if (this.media === DARK) return dark;
    return this.media === REDUCED ? reduced : false;
  }
}

/** Installs the fake and resets the system to light. Called by the Jest setup file before every test file. */
export function installFakeMatchMedia(): void {
  dark = false;
  reduced = false;
  lists.clear();
  window.matchMedia = ((query: string) => new FakeMediaQueryList(query)) as unknown as typeof window.matchMedia;
}

/** Switches the system colour scheme and fires `change` on the lists in use. */
export function setSystemDark(value: boolean): void {
  if (dark === value) return;
  dark = value;
  lists.forEach((list) => list.media === DARK && list.dispatchEvent(new Event('change')));
}

/** Switches `prefers-reduced-motion` and fires `change` (with the new value) on the lists asked for that query. */
export function setReducedMotion(value: boolean): void {
  if (reduced === value) return;
  reduced = value;
  lists.forEach((list) => list.media === REDUCED && list.dispatchEvent(new FakeChange(value)));
}
