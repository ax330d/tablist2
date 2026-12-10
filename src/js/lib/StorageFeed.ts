/**
 * The one `chrome.storage.onChanged` listener of the new tab page. It is created before the page reads anything, so
 * a change that arrives while a first read is under way is kept, and the older read never replaces it
 * (docs/design.md §3.1 and §3.3).
 * It applies sync settings to the page's `Options` the moment they arrive and remembers the latest session fold map.
 * It does not decide what to redraw (the subscribers do) and does not write to storage.
 *
 * Startup order (see `newTabPage.ts`): feed first, then the first reads, then `groupStates` picked with
 * `groupStatesOr`, then the managers are built and subscribed in one synchronous step, so no event falls between the
 * last read and the subscription. Whatever arrived before is already in `options` or in `groupStatesOr`.
 * https://developer.chrome.com/docs/extensions/reference/api/storage#event-onChanged
 */
import type { Options } from './constants';
import { applyOptionChanges, OptionRevisions } from './settings';
import { logError } from './logging';

const E_TYPE = 'StorageFeed';

type Changes = { [key: string]: chrome.storage.StorageChange };

/** What a part of the page wants to hear about. Both callbacks are optional. */
export interface StorageSubscriber {
  /** A sync change set was applied to `options`; `applied` are the known keys in it (maybe none). */
  onSyncChanged?(changes: Changes, applied: Array<keyof Options>): void;
  /** The session fold map changed; `newValue` is the raw stored value (unvalidated). */
  onGroupStates?(newValue: unknown): void;
}

/** Applies sync changes to the page's options, remembers session fold changes and tells its subscribers. */
export class StorageFeed {
  private subscribers: StorageSubscriber[] = [];
  private groupStates: { seen: boolean; value: unknown } = { seen: false, value: undefined };

  /**
   * @param options - The page's settings, changed in place by every sync event.
   * @param revisions - Which value of each setting the page has seen last; a first read never overwrites a newer one.
   */
  constructor(
    private options: Options,
    public readonly revisions = new OptionRevisions(),
  ) {
    chrome.storage.onChanged.addListener((changes, area) => this.handle(changes, area));
  }

  /** Adds a subscriber; events come in the order of subscription. */
  public subscribe(subscriber: StorageSubscriber): void {
    this.subscribers.push(subscriber);
  }

  /**
   * The fold map the page starts with: the newest one the feed saw, else the one that was read.
   * A session change that arrived while the read was under way is newer than the read, whichever answered first.
   * @param read - The raw value that `storage.session.get` returned (or `undefined` when it failed).
   */
  public groupStatesOr(read: unknown): unknown {
    return this.groupStates.seen ? this.groupStates.value : read;
  }

  private handle(changes: Changes, area: string): void {
    if (area === 'sync') {
      const { applied, unknown } = applyOptionChanges(this.options, changes);
      unknown.forEach((key) => logError(E_TYPE, `Such option does not exist: ${key}!`));
      this.revisions.observe(applied);
      this.subscribers.forEach((s) => s.onSyncChanged?.(changes, applied));
    } else if (area === 'session' && changes['groupStates']) {
      this.groupStates = { seen: true, value: changes['groupStates'].newValue };
      this.subscribers.forEach((s) => s.onGroupStates?.(changes['groupStates']?.newValue));
    }
  }
}
