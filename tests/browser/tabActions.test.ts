/**
 * Tab actions by key and by button (`x` close, `m` discard, `r` reload, `p` pin, `a` mute): each acts on the focused
 * line's tab only; with Ctrl, Cmd or Alt held nothing happens; a held key acts once. docs/design.md §5.
 */
import type { Page } from 'puppeteer';
import { type Session, startSession } from './helpers/session';
import { seedTabs } from './helpers/seed';
import {
  barrierByClosing,
  recordCalls,
  driverWindow,
  expectOutcome,
  recordLoads,
  rowSelector,
  tabState,
  waitForTab,
  windowTabIds,
} from './helpers/tabs';
import { waitUntil, waitForRendered } from './helpers/wait';

let s: Session;
let page: Page;
let ids: number[];
/** Every tab of the window before the test acts, the driver's and the page's own included. */
let before: number[];

beforeAll(async () => {
  s = await startSession();
});
afterAll(async () => {
  await s?.close();
});
beforeEach(async () => {
  await s.reset();
  // Five tabs: four to act on and one canary for the ordering barrier (see barrierByClosing).
  ids = await seedTabs(s, ['A', 'B', 'C', 'D', 'Canary']);
  ({ page } = await s.openPage());
  await waitUntil(page, (id) => !!document.querySelector(`[data-tab-id="${id}"]`), ids[4]);
  before = await windowTabIds(s, await driverWindow(s));
});

// Tab D (index 3) is an untouched bystander.
const [A, B, C, , CANARY] = [0, 1, 2, 3, 4] as const;

describe('by key', () => {
  test('x closes the focused tab and no other', async () => {
    await page.focus(rowSelector(ids[B]!));
    await page.keyboard.press('x');
    await waitForTab(s, ids[B]!, 'gone');
    await waitUntil(page, (id) => !document.querySelector(`[data-tab-id="${id}"]`), ids[B]);
    // Ordered barrier: an extra close (the neighbour, the next line) has reached Chrome before the canary's close has.
    await barrierByClosing(s, page, ids[CANARY]!);
    await expectOutcome(s, ids, before, { gone: [ids[B]!, ids[CANARY]!] });
  });

  // Each key toggles one flag of the focused tab only. The state with the flag on is checked on every tab behind an
  // ordered barrier (a second press would flip an extra tab's flag back, and hide it), then the key is pressed again.
  test.each([
    ['p', 'pinned', 'unpinned'],
    ['a', 'muted', 'unmuted'],
  ] as const)('%s toggles %s on the focused tab only', async (key, on, off) => {
    await page.focus(rowSelector(ids[B]!));
    await page.keyboard.press(key);
    await waitForTab(s, ids[B]!, on);
    await barrierByClosing(s, page, ids[CANARY]!);
    await expectOutcome(s, ids, before, { gone: [ids[CANARY]!], changed: { [ids[B]!]: { [on]: true } } });
    await page.focus(rowSelector(ids[B]!));
    await page.keyboard.press(key);
    await waitForTab(s, ids[B]!, off);
  });

  test('m discards the focused tab', async () => {
    await page.focus(rowSelector(ids[C]!));
    await page.keyboard.press('m');
    await waitForTab(s, ids[C]!, 'discarded');
    // Ordered barrier, then every tab: only C was discarded (not the next line's tab, D, nor any other).
    await barrierByClosing(s, page, ids[CANARY]!);
    await expectOutcome(s, ids, before, { gone: [ids[CANARY]!], changed: { [ids[C]!]: { discarded: true } } });
  });

  test('r reloads the focused tab', async () => {
    const loads = await recordLoads(s);
    try {
      await page.focus(rowSelector(ids[B]!));
      await page.keyboard.press('r');
      await waitUntil(
        s.driver,
        (id) => ((window as unknown as { loads: Record<number, number> }).loads[id] ?? 0) >= 1,
        ids[B]!,
      );
      expect(Object.keys(await loads.counts())).toEqual([String(ids[B])]);
    } finally {
      await loads.stop();
    }
  });
});

describe('by button', () => {
  /** Hovers the line, then clicks one of its action buttons with the real mouse. */
  async function clickButton(tabId: number, name: 'pin' | 'mute' | 'discard' | 'close'): Promise<void> {
    // A tab update re-renders the list within 100 ms, which can replace the line between finding and clicking the
    // button ("Node is detached", or not clickable while the new line is laid out). The new line shows its buttons only
    // once Chrome sees the pointer on it, and until then the click point is "covered by" the line itself. A real user
    // would simply click again, so the test does too, on those errors only.
    for (let attempt = 0; ; attempt++) {
      try {
        await waitForRendered(page, rowSelector(tabId));
        await page.hover(rowSelector(tabId));
        await page.click(`${rowSelector(tabId)} .options-container-${name}`);
        return;
      } catch (err) {
        if (attempt >= 5 || !/detached|not clickable|is covered by/.test(String(err))) throw err;
      }
    }
  }

  test('the pin, mute, discard and close buttons act on their own line', async () => {
    await clickButton(ids[A]!, 'pin');
    await waitForTab(s, ids[A]!, 'pinned');
    await clickButton(ids[A]!, 'mute');
    await waitForTab(s, ids[A]!, 'muted');
    await clickButton(ids[B]!, 'discard');
    await waitForTab(s, ids[B]!, 'discarded');
    await clickButton(ids[C]!, 'close');
    await waitForTab(s, ids[C]!, 'gone');
    // Ordered barrier, then every tab: each button acted on its own line and on nothing else (D and the canary included).
    await barrierByClosing(s, page, ids[CANARY]!);
    await expectOutcome(s, ids, before, {
      gone: [ids[C]!, ids[CANARY]!],
      changed: { [ids[A]!]: { pinned: true, muted: true }, [ids[B]!]: { discarded: true } },
    });
  });

  test('Enter on a focused button runs that button and nothing else', async () => {
    // ArrowRight opens the line's options and focuses the first button (pin): docs/design.md §5.
    await page.focus(rowSelector(ids[A]!));
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('Enter');
    await waitForTab(s, ids[A]!, 'pinned');
    await barrierByClosing(s, page, ids[CANARY]!);
    await expectOutcome(s, ids, before, { gone: [ids[CANARY]!], changed: { [ids[A]!]: { pinned: true } } });
  });
});

describe('with a modifier held nothing happens', () => {
  // Cmd on macOS, Ctrl elsewhere; the page treats Ctrl, Meta and Alt alike (shortcuts.ts hasCommandModifier).
  test.each(['Control', 'Meta', 'Alt'] as const)('%s + x, p, a, m, r', async (modifier) => {
    const loads = await recordLoads(s);
    const calls = await recordCalls(page, ['tabs.remove', 'tabs.update', 'tabs.discard', 'tabs.reload']);
    try {
      await page.focus(rowSelector(ids[A]!));
      await page.keyboard.down(modifier);
      for (const key of ['x', 'p', 'a', 'm', 'r']) await page.keyboard.press(key as 'x');
      await page.keyboard.up(modifier);
      // Ordered barrier: the canary closed by a later plain key means every earlier call has reached Chrome.
      await barrierByClosing(s, page, ids[CANARY]!);
      await expectOutcome(s, ids, before, { gone: [ids[CANARY]!] });
      expect(await loads.counts()).toEqual({}); // `r` did not reload any tab
      // No call was dispatched at all, apart from the barrier's own close of the canary.
      expect((await calls()).filter((c) => !(c.path === 'tabs.remove' && c.firstArg === ids[CANARY]))).toEqual([]);
      await waitUntil(page, (id) => !document.querySelector(`[data-tab-id="${id}"].disintegrate`), ids[A]);
    } finally {
      await loads.stop();
    }
  });
});

describe('a held key acts once', () => {
  test('p held down pins once (the repeats do not toggle it back)', async () => {
    await page.focus(rowSelector(ids[A]!));
    // Puppeteer sends the second `down` of a key that is already down as an auto-repeat (`repeat: true`).
    // https://pptr.dev/api/puppeteer.keyboard.down
    await page.keyboard.down('p');
    await waitForTab(s, ids[A]!, 'pinned'); // the press has acted; the repeats come after it
    await page.keyboard.down('p'); // one repeat: toggling twice would unpin
    await page.keyboard.up('p');
    await barrierByClosing(s, page, ids[CANARY]!);
    expect((await tabState(s, ids[A]!))?.pinned).toBe(true);
  });

  test('x held down closes the one tab, not the neighbours', async () => {
    await page.focus(rowSelector(ids[A]!));
    await page.keyboard.down('x');
    await page.keyboard.down('x');
    await page.keyboard.down('x');
    await page.keyboard.up('x');
    await waitForTab(s, ids[A]!, 'gone');
    await barrierByClosing(s, page, ids[CANARY]!);
    await expectOutcome(s, ids, before, { gone: [ids[A]!, ids[CANARY]!] });
  });
});
