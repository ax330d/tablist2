/**
 * What a drag looks like in motion (M6 decisions 1 and 8): when the drop placeholder moves, the rows near the viewport
 * glide from where they were drawn to their new place (170 ms, `ease-out`); when a tab or group is dropped, it slides into
 * its place from where the browser drew the drag image (mouse) or from the placeholder (keyboard), and the rows around it
 * close the gap at the same pace (240 ms). Everything is a Web Animation with the id `glide` on a row, an inner row or a
 * group header (a group's own drop slide is on the group, after the drag) and is off with `prefers-reduced-motion: reduce`.
 * Animations are fire and forget: nothing waits for one to finish, and every state is right without them.
 * Does not choose a place (see DropPlaces), move the placeholder or the dropped row in the DOM, or talk to Chrome (see
 * DragPlaceholder and DropHandler): it is given the move as a function and looks at the page before and after it.
 * `Element.animate`: https://developer.mozilla.org/en-US/docs/Web/API/Element/animate
 * `getAnimations`: https://developer.mozilla.org/en-US/docs/Web/API/Element/getAnimations
 * `prefers-reduced-motion`: https://developer.mozilla.org/en-US/docs/Web/CSS/@media/prefers-reduced-motion
 */
import type { DragState } from './DragDropManager';
import { firstBelow, layoutTop, shownFrom } from './DropPlaces';

/** The id of every animation of the drag, so that they can be found and cancelled. */
const GLIDE_ID = 'glide';
const GLIDE_MS = 170;
const GLIDE_EASE = 'ease-out';
/** The drop is slower and settles gently, so that the eye can follow the row. */
const DROP_MS = 240;
const DROP_EASE = 'cubic-bezier(0.2, 0, 0, 1)';
/** Rows this far (px) above and below the viewport glide too; farther ones are not looked at, so 1,000 tabs cost no more than 30. */
const NEAR_PX = 200;

/** Where rows are drawn, in document coordinates, before something moves them. */
type Drawn = Map<HTMLElement, number>;

/** What `drop` remembers from before the dropped row moves. */
interface DropStart {
  rows: Drawn;
  /** The top of the placeholder in the document: where a keyboard drop slides from. */
  from: number;
}

/** Animates the rows of the list while a tab or group is dragged. */
export class DragMotion {
  /** The glide of each row that has one, so that a new glide takes the old one over without searching the page. */
  private readonly running = new WeakMap<Element, Animation>();
  private readonly reducedMotion: MediaQueryList | null;

  /**
   * @param container - The list (`#tabs-container`).
   * @param dragState - The drag state owned by DragDropManager.
   */
  constructor(
    private readonly container: HTMLElement,
    private readonly dragState: DragState,
  ) {
    this.reducedMotion =
      typeof window.matchMedia === 'function' ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;
    // Reduced motion turned on during a glide ends it. This listener is never removed: it is on the page's own query list,
    // which lives as long as the page, and so does this object (one per page, like the listeners on the container).
    // https://developer.mozilla.org/en-US/docs/Web/API/MediaQueryList/change_event
    this.reducedMotion?.addEventListener('change', (e) => {
      if (e.matches) this.finishAll();
    });
  }

  /** Whether the browser has Web Animations (`animate` and `getAnimations`; Chrome 84 and later). */
  private static get capable(): boolean {
    return typeof Element.prototype.animate === 'function' && typeof Element.prototype.getAnimations === 'function';
  }

  /** Whether motion is on: the user has not asked for less of it, and the browser can animate. */
  private get enabled(): boolean {
    return DragMotion.capable && !this.reducedMotion?.matches;
  }

  /**
   * Ends every animation of a drag that is still running in the list, at once, rows at their layout place. Called when a
   * drag starts: a group's drop slide runs on the group for 240 ms, and rows inside a translated group would otherwise be
   * read at the wrong place (DropPlaces reads the layout minus the row's own translation only).
   */
  public finishAll(): void {
    if (!DragMotion.capable) return;
    for (const animation of this.container.getAnimations({ subtree: true })) {
      if (animation.id === GLIDE_ID) animation.cancel();
    }
  }

  /**
   * Runs `move`, which moves the placeholder, and glides the rows it pushed.
   * @param move - Puts the placeholder at its new place.
   */
  public moving(move: () => void): void {
    if (!this.enabled) {
      move();
      return;
    }
    const before = this.drawnNearViewport();
    move();
    this.glide(before, GLIDE_MS, GLIDE_EASE);
  }

  /**
   * Runs `move`, which puts the dropped row in its place, and slides the row there. The rows around it close the gap.
   * @param marker - The placeholder, when it is in the list.
   * @param dropped - The row or group that is dropped.
   * @param ghost - Where the drag image was drawn, its top left in the viewport; null: slide from the placeholder.
   * @param move - Puts `dropped` in its place and finishes the drop (it resets the drag state).
   */
  public drop(
    marker: Element | null,
    dropped: HTMLElement,
    ghost: { x: number; y: number } | null,
    move: () => void,
  ): void {
    // Read before `move`: finishing the drop resets `isGroupDrag`.
    const isGroup = this.dragState.isGroupDrag;
    const start = this.enabled && marker ? this.dropStart(marker) : null;
    move();
    if (!start) return;
    for (const row of Array.from(start.rows.keys())) if (dropped.contains(row)) start.rows.delete(row);
    this.glide(start.rows, DROP_MS, DROP_EASE);
    // The dropped row, or a group's header and rows, may still glide from a move of the placeholder: those go first, or
    // the box read below would include them.
    for (const animation of dropped.getAnimations({ subtree: true })) if (animation.id === GLIDE_ID) animation.cancel();
    const anchor = (isGroup ? dropped.querySelector<HTMLElement>('.tab-group-header') : null) ?? dropped;
    const box = anchor.getBoundingClientRect();
    const dx = ghost ? ghost.x - box.left : 0;
    const dy = ghost ? ghost.y - box.top : start.from - window.scrollY - box.top;
    if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) return;
    dropped.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'translate(0, 0)' }], {
      duration: DROP_MS,
      easing: DROP_EASE,
      id: GLIDE_ID,
    });
  }

  private dropStart(marker: Element): DropStart {
    return { rows: this.drawnNearViewport(), from: marker.getBoundingClientRect().top + window.scrollY };
  }

  /**
   * Where the rows near the viewport are drawn now (transforms of a running glide included): the leaf rows and the group
   * headers, not the placeholder and not hidden rows. The list and the rows of each open group are searched by binary
   * search over their layout boxes (`near`), so the cost does not grow with the list or with a group.
   */
  private drawnNearViewport(): Drawn {
    const drawn: Drawn = new Map();
    const from = window.scrollY - NEAR_PX;
    const to = window.scrollY + window.innerHeight + NEAR_PX;
    const add = (row: Element | null): void => {
      if (!row || row.classList.contains('hidden') || row.classList.contains('drop-placeholder')) return;
      drawn.set(row as HTMLElement, row.getBoundingClientRect().top + window.scrollY);
    };
    for (const kid of DragMotion.near(this.container.children, from, to)) {
      if (!kid.classList.contains('tab-group-container')) {
        add(kid);
        continue;
      }
      add(kid.querySelector('.tab-group-header'));
      if (kid.classList.contains('collapsed')) continue;
      const content = kid.querySelector('.tab-group-content');
      if (content) for (const row of DragMotion.near(content.children, from, to)) add(row);
    }
    return drawn;
  }

  /**
   * The shown children of a stacked list whose layout boxes touch the document range `from` to `to`: DropPlaces' binary
   * search for the first one that ends below `from` (the boxes are in order; a hidden row has no box and is skipped, not
   * read), then a scan over the shown ones until one starts below `to`.
   */
  private static near(kids: HTMLCollection, from: number, to: number): HTMLElement[] {
    const found: HTMLElement[] = [];
    for (let i = firstBelow(kids, from); i < kids.length; i = shownFrom(kids, i + 1)) {
      const kid = kids[i] as HTMLElement;
      if (layoutTop(kid) > to) break;
      found.push(kid);
    }
    return found;
  }

  /**
   * After a move, each row that is drawn elsewhere than its layout place glides there. All boxes are read first and the
   * animations started after, so no read follows a write.
   */
  private glide(drawn: Drawn, duration: number, easing: string): void {
    const moves: Array<[HTMLElement, number]> = [];
    for (const [row, was] of drawn) {
      const delta = was - layoutTop(row);
      if (Math.abs(delta) >= 0.5) moves.push([row, delta]);
    }
    for (const [row, delta] of moves) {
      this.running.get(row)?.cancel();
      this.running.set(
        row,
        row.animate([{ transform: `translateY(${delta}px)` }, { transform: 'translateY(0)' }], {
          duration,
          easing,
          id: GLIDE_ID,
        }),
      );
    }
  }
}
