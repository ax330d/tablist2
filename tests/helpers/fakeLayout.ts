/**
 * A stacked layout for jsdom, which has none: every element gets a `getBoundingClientRect` computed from the DOM at the
 * moment of the call, so a test can add, hide or remove rows between two reads. Rows are 30 px (or `data-h`), a group is
 * its header (30 px) above its content (nothing when `.collapsed`), the placeholder (`.drop-placeholder`) is 59 px, `.hidden`
 * is 0 high and has the rect 0, 0, 0, 0 wherever it stands in the list, as Chrome gives an element with no box
 * (a `display: none` row): https://drafts.csswg.org/cssom-view/#dom-element-getboundingclientrect. An element's inline
 * `transform` is drawn on top (the rect moves by its translation) and does not move the layout.
 */
const ROW = 30;
const MARKER = 59;

function height(e: Element): number {
  if (e.classList.contains('hidden')) return 0;
  if (e.classList.contains('drop-placeholder')) return MARKER;
  if (e.classList.contains('tab-group-container')) {
    return e.classList.contains('collapsed') ? height(e.firstElementChild!) : sum(e.children);
  }
  if (e.classList.contains('tab-group-content') || e.id === 'tabs-container') return sum(e.children);
  return Number((e as HTMLElement).dataset['h'] ?? ROW);
}
function sum(kids: HTMLCollection): number {
  let total = 0;
  for (const k of Array.from(kids)) total += height(k);
  return total;
}
function layoutTopOf(e: Element): number {
  const parent = e.parentElement;
  if (!parent || parent === document.body) return 0;
  let top = layoutTopOf(parent);
  for (const s of Array.from(parent.children)) {
    if (s === e) break;
    top += height(s);
  }
  return top;
}
function translation(e: Element): number {
  const m = /^matrix(3d)?\(([^)]*)\)$/.exec((e as HTMLElement).style.transform);
  return m ? Number((m[2] ?? '').split(',')[m[1] ? 13 : 5]) : 0;
}

/**
 * Installs the layout on every element, and `getAnimations` (jsdom has no Web Animations) reporting none running;
 * returns the function that removes both.
 */
export function installFakeLayout(): () => void {
  const original = Element.prototype.getBoundingClientRect;
  const originalAnimations = Element.prototype.getAnimations;
  Element.prototype.getAnimations = () => [];
  Element.prototype.getBoundingClientRect = function (this: Element): DOMRect {
    if (this.classList.contains('hidden')) {
      return { top: 0, bottom: 0, height: 0, left: 0, right: 0, width: 0, x: 0, y: 0, toJSON: () => ({}) };
    }
    const top = layoutTopOf(this) + translation(this) - window.scrollY;
    const h = height(this);
    return { top, bottom: top + h, height: h, left: 0, right: 100, width: 100, x: 0, y: top, toJSON: () => ({}) };
  };
  return () => {
    Element.prototype.getBoundingClientRect = original;
    Element.prototype.getAnimations = originalAnimations;
  };
}

/** Marks `el` as drawn `dy` px lower (or higher) by a glide, as `Element.animate` does while it runs. */
export function glide(el: HTMLElement, dy: number): void {
  el.style.transform = `matrix(1, 0, 0, 1, 0, ${dy})`;
}
