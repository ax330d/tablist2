/**
 * `StorageFeed`, the one `chrome.storage.onChanged` listener of the new tab page: applying sync changes to the
 * options, ignoring the wrong storage area, unknown keys and wrong types, keeping a change that arrives before the
 * first read, and telling subscribers (docs/design.md §3.1 and §3.3).
 * Does not test what a subscriber does with a change (see the tests of each manager) and does not write storage.
 */
import { DEFAULT_OPTIONS } from '../../../src/js/lib/constants';
import { parseOptions } from '../../../src/js/lib/settings';
import { StorageFeed } from '../../../src/js/lib/StorageFeed';
import { logError } from '../../../src/js/lib/logging';
import { installFakeChrome } from '../../helpers/fakeChrome';

jest.mock('../../../src/js/lib/logging', () => jest.requireActual('../../helpers/loggingMock').loggingMock());

type Changes = Record<string, chrome.storage.StorageChange>;

function setup() {
  const fake = installFakeChrome([]);
  const options = parseOptions(undefined);
  const feed = new StorageFeed(options);
  const emit = (changes: object, area: string) => fake.emit.storageChanged.emit(changes as Changes, area);
  return { fake, options, feed, emit };
}

afterEach(() => jest.clearAllMocks());

describe('StorageFeed', () => {
  it('is the only storage listener and listens from its creation', () => {
    const { fake } = setup();
    expect(fake.emit.storageChanged.listeners).toHaveLength(1);
  });

  it('applies sync changes to the options, notes them as seen, and tells subscribers in order', () => {
    const { options, feed, emit } = setup();
    const calls: string[] = [];
    feed.subscribe({ onSyncChanged: (_c, applied) => calls.push(`a:${applied.join()}:${options.title_font_size}`) });
    feed.subscribe({ onSyncChanged: () => calls.push('b') });

    emit({ title_font_size: { newValue: 1.75 }, not_an_option: { newValue: 1 } }, 'sync');

    expect(options.title_font_size).toBe(1.75);
    expect(feed.revisions.wasObserved('title_font_size')).toBe(true);
    expect(calls).toEqual(['a:title_font_size:1.75', 'b']);
    expect(logError).toHaveBeenCalledWith('StorageFeed', expect.stringContaining('not_an_option'));
  });

  it('a first read does not replace a value that an event already applied', () => {
    const { options, feed, emit } = setup();
    emit({ keep_one_tablist: { newValue: false } }, 'sync');
    feed.revisions.mergeRead(options, parseOptions({ keep_one_tablist: true, title_font_size: 2 }));
    expect(options.keep_one_tablist).toBe(false);
    expect(options.title_font_size).toBe(2); // not seen by an event: the read decides
  });

  it('prefers the newest session fold map it saw over a read', () => {
    const { feed, emit } = setup();
    expect(feed.groupStatesOr({ 5: false })).toEqual({ 5: false });
    const seen: unknown[] = [];
    feed.subscribe({ onGroupStates: (v) => seen.push(v) });
    emit({ groupStates: { newValue: { 5: true } } }, 'session');
    expect(feed.groupStatesOr({ 5: false })).toEqual({ 5: true });
    expect(seen).toEqual([{ 5: true }]);
  });

  it('a removed fold map (no newValue) is also newer than the read', () => {
    const { feed, emit } = setup();
    emit({ groupStates: { oldValue: { 5: true } } }, 'session');
    expect(feed.groupStatesOr({ 5: true })).toBeUndefined();
  });

  it('ignores other areas and other session keys, and never changes DEFAULT_OPTIONS', () => {
    const { feed, options, emit } = setup();
    const onSync = jest.fn();
    const onGroups = jest.fn();
    feed.subscribe({ onSyncChanged: onSync, onGroupStates: onGroups });
    emit({ title_font_size: { newValue: 9 } }, 'local');
    emit({ other: { newValue: 1 } }, 'session');
    expect(onSync).not.toHaveBeenCalled();
    expect(onGroups).not.toHaveBeenCalled();
    emit({ show_full_url: { newValue: true } }, 'sync');
    expect(options.show_full_url).toBe(true);
    expect(DEFAULT_OPTIONS.show_full_url).toBe(false);
  });
});
