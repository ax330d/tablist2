/**
 * The echo ledger: an entry is for one id, matches an `onMoved` index inside its span once, and is given up 500 ms after
 * Chrome answered the call (not before: the echo may come before the answer). Fake clock, no real wait.
 */
import { ExpectedMoves } from '../../../src/js/lib/ExpectedMoves';

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

describe('an entry with a span', () => {
  it('matches an index in the span, once', () => {
    const ledger = new ExpectedMoves();
    ledger.expect(1, { lo: 3, hi: 5 });
    expect(ledger.consume(1, 4)).toBe(true);
    expect(ledger.consume(1, 4)).toBe(false);
  });

  it.each([2, 6, -1])('does not match the index %i outside the span, and keeps waiting', (index) => {
    const ledger = new ExpectedMoves();
    ledger.expect(1, { lo: 3, hi: 5 });
    expect(ledger.consume(1, index)).toBe(false);
    expect(ledger.consume(1, 3)).toBe(true);
  });

  it('matches the ends of the span', () => {
    const ledger = new ExpectedMoves();
    ledger.expect(1, { lo: 3, hi: 5 });
    ledger.expect(2, { lo: 3, hi: 5 });
    expect(ledger.consume(1, 3)).toBe(true);
    expect(ledger.consume(2, 5)).toBe(true);
  });

  it('is for its own id only', () => {
    const ledger = new ExpectedMoves();
    ledger.expect(1, { lo: 0, hi: 0 });
    expect(ledger.consume(2, 0)).toBe(false);
  });

  it('needs an index: an event without one is not a match', () => {
    const ledger = new ExpectedMoves();
    ledger.expect(1, { lo: 0, hi: 0 });
    expect(ledger.consume(1)).toBe(false);
  });
});

describe('an entry without a span (a group: its event has no index)', () => {
  it('matches the id once, with or without an index', () => {
    const ledger = new ExpectedMoves();
    ledger.expect(7);
    expect(ledger.consume(7)).toBe(true);
    expect(ledger.consume(7)).toBe(false);
  });
});

describe('the 500 ms', () => {
  it('start when Chrome has answered, not when the call was made', async () => {
    const ledger = new ExpectedMoves();
    ledger.expect(1, { lo: 0, hi: 0 });
    await jest.advanceTimersByTimeAsync(10_000); // the call is still running
    expect(ledger.consume(1, 0)).toBe(true);
  });

  it('end the entry', async () => {
    const ledger = new ExpectedMoves();
    const move = ledger.expect(1, { lo: 0, hi: 0 });
    ledger.settle(1, move);
    await jest.advanceTimersByTimeAsync(499);
    expect(ledger.consume(1, 0)).toBe(true); // used up before the end
    const second = ledger.expect(1, { lo: 0, hi: 0 });
    ledger.settle(1, second);
    await jest.advanceTimersByTimeAsync(500);
    expect(ledger.consume(1, 0)).toBe(false);
  });

  it('are cleared with the entry when the echo comes first (no timer is left running)', () => {
    const ledger = new ExpectedMoves();
    const move = ledger.expect(1, { lo: 0, hi: 0 });
    ledger.settle(1, move);
    expect(ledger.consume(1, 0)).toBe(true);
    expect(jest.getTimerCount()).toBe(0);
  });
});

describe('an entry belongs to one operation', () => {
  it('a newer entry of the same id replaces the older one, and the older one cannot end the newer one', async () => {
    const ledger = new ExpectedMoves();
    const older = ledger.expect(1, { lo: 0, hi: 0 });
    const newer = ledger.expect(1, { lo: 2, hi: 2 });
    ledger.forget(1, older);
    ledger.settle(1, older);
    expect(ledger.consume(1, 0)).toBe(false);
    expect(ledger.consume(1, 2)).toBe(true);
    expect(newer).not.toBe(older);
  });

  it('a failed operation forgets its own entry, and only that one', () => {
    const ledger = new ExpectedMoves();
    const move = ledger.expect(1, { lo: 0, hi: 0 });
    const other = ledger.expect(2, { lo: 0, hi: 0 });
    ledger.forget(1, move);
    expect(ledger.consume(1, 0)).toBe(false);
    expect(ledger.consume(2, 0)).toBe(true);
    expect(other).toBeDefined();
  });

  it('forget without an entry clears whatever the id has', () => {
    const ledger = new ExpectedMoves();
    ledger.expect(1, { lo: 0, hi: 0 });
    ledger.forget(1);
    expect(ledger.consume(1, 0)).toBe(false);
  });
});

// Round 6, R12: `settle` of an entry that was consumed or replaced before Chrome's answer arrived starts no timer.
// Checked at once, before the clock advances: the timer would only have ended an entry that is no longer there, so the
// behaviour a test of the entries cannot see is the count of timers.
describe('the answer of an operation whose entry is gone starts no timer (R12)', () => {
  it('an entry already consumed', () => {
    const ledger = new ExpectedMoves();
    const move = ledger.expect(1, { lo: 0, hi: 0 });
    expect(ledger.consume(1, 0)).toBe(true); // the echo came before the answer
    ledger.settle(1, move);
    expect(jest.getTimerCount()).toBe(0);
  });

  it('an entry already replaced, and the newer entry still works', async () => {
    const ledger = new ExpectedMoves();
    const older = ledger.expect(1, { lo: 0, hi: 0 });
    const newer = ledger.expect(1, { lo: 2, hi: 2 });
    ledger.settle(1, older);
    expect(jest.getTimerCount()).toBe(0);
    ledger.settle(1, newer);
    expect(jest.getTimerCount()).toBe(1);
    await jest.advanceTimersByTimeAsync(499);
    expect(ledger.consume(1, 2)).toBe(true);
  });
});
