/**
 * The frame loop of a mouse drag: remembers where the pointer is and, once per animation frame, asks `follow` to place
 * the drop placeholder for it. A frame is asked for when the pointer reports a position, when the page scrolls
 * (Chrome autoscrolls a held pointer with no drag event) and when the list changes (a row closes, appears, hides, folds
 * or is pinned). While rows still animate after such a change the loop keeps looking, for one second at most.
 * Does not choose the place (see DropPlaces and DragPlaceholder) and does not decide when a drag ends (see
 * DragDropManager): everything it listens to or has scheduled is owned by the `AbortSignal` it is started with, so
 * aborting that signal stops it at once, with no frame needed to clean up.
 */

/** How long after the last change of the list the loop keeps looking while animations run (some run forever). */
const SETTLE_MS = 1000;

/** Follows the pointer of one mouse drag at a time. */
export class DragFollower {
  private signal: AbortSignal | null = null;
  private observer: MutationObserver | null = null;
  private frame = 0;
  private pointerY: number | null = null;
  /** `performance.now()` until which animations in the list are waited for after a change; 0 when not waiting. */
  private settleUntil = 0;

  /**
   * @param container - The list (`#tabs-container`).
   * @param follow - Places the placeholder for a pointer at this viewport height; may end the drag.
   */
  constructor(
    private readonly container: HTMLElement,
    private readonly follow: (clientY: number) => void,
  ) {}

  /**
   * Starts following; a new drag calls it again with its own signal.
   * `MutationObserver`: https://developer.mozilla.org/en-US/docs/Web/API/MutationObserver
   * `transitionrun` bubbles: it marks the start of a CSS transition of any row or group, such as a fold's `max-height`
   * (https://developer.mozilla.org/en-US/docs/Web/API/Element/transitionrun_event; the event bubbles, which MDN's page does
   * not say and the specification does: https://www.w3.org/TR/css-transitions-1/#transitionrun). CSS animations are not
   * listened to: the placeholder's own fade-in starts one on every move, and a row that closes is removed from the page,
   * which the observer sees.
   * @param signal - Aborted when the drag ends; stops the loop, the listeners and the observer.
   */
  public start(signal: AbortSignal): void {
    this.pointerY = null;
    this.settleUntil = 0;
    this.signal = signal;
    // Attributes that decide a row's box or place: hidden and folded rows (`class`), the pinned boundary (`data-pinned`).
    const observer = new MutationObserver(() => this.changed());
    observer.observe(this.container, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['class', 'data-pinned'],
    });
    this.observer = observer;
    window.addEventListener('scroll', () => this.arm(), { passive: true, signal });
    this.container.addEventListener('transitionrun', () => this.changed(), { signal });
    signal.addEventListener('abort', () => this.stop(), { once: true });
  }

  /** The pointer is at this viewport height (a `dragover` or `dragenter`): it is followed from the next frame. */
  public point(clientY: number): void {
    if (!this.signal || this.signal.aborted) return;
    this.pointerY = clientY;
    this.arm();
  }

  /** The pointer has left the list: nothing is placed until it reports a position again. */
  public forget(): void {
    this.pointerY = null;
  }

  private stop(): void {
    this.observer?.disconnect();
    this.observer = null;
    if (this.frame) cancelAnimationFrame(this.frame);
    this.frame = 0;
    this.pointerY = null;
    this.signal = null;
  }

  /** The list changed: look again, and keep looking while its animations run. */
  private changed(): void {
    this.settleUntil = performance.now() + SETTLE_MS;
    this.arm();
  }

  private arm(): void {
    if (!this.signal || this.signal.aborted || this.frame) return;
    this.frame = requestAnimationFrame(() => this.run());
  }

  private run(): void {
    this.frame = 0;
    const signal = this.signal;
    if (!signal || signal.aborted) return;
    if (this.pointerY !== null) this.follow(this.pointerY);
    // `follow` may have ended the drag; and what it wrote to the list is not a change to look at again: the place it
    // chose is stable for this pointer (docs/design.md §5), and a second look would only write the same place.
    if (signal.aborted) return;
    this.observer?.takeRecords();
    if (this.settleUntil > performance.now()) {
      // https://developer.mozilla.org/en-US/docs/Web/API/Element/getAnimations
      if (this.container.getAnimations({ subtree: true }).length > 0) this.arm();
      else this.settleUntil = 0;
    }
  }
}
