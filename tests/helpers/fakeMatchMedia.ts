/**
 * `window.matchMedia` for jsdom, which has none: only `(prefers-color-scheme: dark)` is modelled, as light until a
 * test calls `setSystemDark`. A change fires the `change` event of every list that was asked for, as a browser does.
 * https://developer.mozilla.org/en-US/docs/Web/API/MediaQueryList/change_event
 */
const lists = new Set<FakeMediaQueryList>();
let dark = false;

class FakeMediaQueryList extends EventTarget {
  constructor(readonly media: string) {
    super();
    lists.add(this);
  }
  get matches(): boolean {
    return this.media === '(prefers-color-scheme: dark)' ? dark : false;
  }
}

/** Installs the fake and resets the system to light. Called by the Jest setup file before every test file. */
export function installFakeMatchMedia(): void {
  dark = false;
  lists.clear();
  window.matchMedia = ((query: string) => new FakeMediaQueryList(query)) as unknown as typeof window.matchMedia;
}

/** Switches the system colour scheme and fires `change` on the lists in use. */
export function setSystemDark(value: boolean): void {
  if (dark === value) return;
  dark = value;
  lists.forEach((list) => list.dispatchEvent(new Event('change')));
}
