/**
 * The ledger of echoes: the moves this page asked Chrome for whose `onMoved` event has not come yet, so the event
 * can be told from somebody else's move. An entry is for one tab id or group id, belongs to one operation, is used
 * up by its first matching event and is given up 500 ms after Chrome answered the call.
 * Does not call Chrome, does not decide what to move (see DropHandler, DropTarget) and does not render.
 */

/** How long after Chrome answered a move its echo is still expected. */
const EXPIRY_MS = 500;

/** The `toIndex` values of `onMoved` events that belong to one move. */
interface IndexSpan {
  lo: number;
  hi: number;
}

/** One expected echo; opaque outside this module, handed back to `settle` and `forget` by the operation that made it. */
export interface ExpectedMove {
  span: IndexSpan | null;
  /** Ends the entry; null while Chrome has not answered the call. */
  timer: ReturnType<typeof setTimeout> | null;
}

/** Echoes of one kind of id (tabs, or groups). */
export class ExpectedMoves {
  private readonly entries = new Map<number, ExpectedMove>();

  /**
   * Starts expecting an echo, before the Chrome call is made (the event may come before the call answers). A
   * newer entry of the same id replaces the older one.
   * @param id - The tab id or group id.
   * @param span - The `toIndex` values that count as this move's echo; none: any event of this id (a group's
   *   `tabGroups.onMoved` carries no index: https://developer.chrome.com/docs/extensions/reference/api/tabGroups#event-onMoved).
   * @returns The entry, for `settle` and `forget`.
   */
  public expect(id: number, span?: IndexSpan): ExpectedMove {
    this.forget(id);
    const move: ExpectedMove = { span: span ?? null, timer: null };
    this.entries.set(id, move);
    return move;
  }

  /** The call has answered: the echo is expected for 500 ms more, unless a newer operation replaced the entry. */
  public settle(id: number, move: ExpectedMove): void {
    if (this.entries.get(id) === move) move.timer = setTimeout(() => this.forget(id, move), EXPIRY_MS);
  }

  /** Drops the entry of `id`; `only` limits it to that operation's own entry. */
  public forget(id: number, only?: ExpectedMove): void {
    const move = this.entries.get(id);
    if (!move || (only && move !== only)) return;
    if (move.timer) clearTimeout(move.timer);
    this.entries.delete(id);
  }

  /**
   * Tells whether an `onMoved` event is the echo of an expected move, and uses the entry up.
   * @param id - The tab or group of the event.
   * @param toIndex - The event's `toIndex`; an entry with a span matches only an index inside it.
   * @returns `true` once per entry; a move of any other id, to an index outside the span, or a second one, is foreign.
   */
  public consume(id: number, toIndex?: number): boolean {
    const move = this.entries.get(id);
    if (!move) return false;
    if (move.span && (toIndex === undefined || toIndex < move.span.lo || toIndex > move.span.hi)) return false;
    this.forget(id, move);
    return true;
  }
}
