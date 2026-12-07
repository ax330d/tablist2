/**
 * Tab actions by key and by button (`x` close, `m` discard, `r` reload, `p` pin, `a` mute): each acts on the focused
 * line's tab only; with Ctrl, Cmd or Alt held nothing happens; a held key acts once. docs/design.md §5.
 */
import type { Page } from 'puppeteer';
import { type Session, startSession } from './helpers/session';
import { seedTabs } from './helpers/seed';
import { barrierByClosing, rowSelector, tabState, waitForTab } from './helpers/tabs';

let s: Session;
let page: Page;
let ids: number[];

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
  await page.waitForFunction((id) => !!document.querySelector(`[data-tab-id="${id}"]`), {}, ids[4]);
});

const [A, B, C] = [0, 1, 2] as const;

describe('by key', () => {
  test('x closes the focused tab and no other', async () => {
    await page.focus(rowSelector(ids[B]!));
    await page.keyboard.press('x');
    await waitForTab(s, ids[B]!, 'gone');
    expect(await tabState(s, ids[A]!)).not.toBeNull();
    expect(await tabState(s, ids[C]!)).not.toBeNull();
    await page.waitForFunction((id) => !document.querySelector(`[data-tab-id="${id}"]`), {}, ids[B]);
  });

  test('p pins and unpins, a mutes and unmutes, only the focused tab', async () => {
    await page.focus(rowSelector(ids[B]!));
    await page.keyboard.press('p');
    await waitForTab(s, ids[B]!, 'pinned');
    await page.keyboard.press('a');
    await waitForTab(s, ids[B]!, 'muted');
    await page.keyboard.press('p');
    await waitForTab(s, ids[B]!, 'unpinned');
    await page.keyboard.press('a');
    await waitForTab(s, ids[B]!, 'unmuted');
    for (const other of [A, C]) {
      const t = await tabState(s, ids[other]!);
      expect([t?.pinned, t?.muted]).toEqual([false, false]);
    }
  });

  test('m discards the focused tab', async () => {
    await page.focus(rowSelector(ids[C]!));
    await page.keyboard.press('m');
    await waitForTab(s, ids[C]!, 'discarded');
    expect((await tabState(s, ids[A]!))?.discarded).toBe(false);
  });

  test('r reloads the focused tab', async () => {
    await s.run(async (id) => {
      const w = window as unknown as { loads: Record<number, number> };
      w.loads = {};
      chrome.tabs.onUpdated.addListener((tabId, info) => {
        if (info.status === 'loading') w.loads[tabId] = (w.loads[tabId] ?? 0) + 1;
      });
      return id;
    }, 0);
    await page.focus(rowSelector(ids[B]!));
    await page.keyboard.press('r');
    await s.driver.waitForFunction(
      (id) => ((window as unknown as { loads: Record<number, number> }).loads[id] ?? 0) >= 1,
      { polling: 50 },
      ids[B]!,
    );
    const w = await s.driver.evaluate(() => (window as unknown as { loads: Record<number, number> }).loads);
    expect(Object.keys(w)).toEqual([String(ids[B])]);
  });
});

describe('by button', () => {
  /** Hovers the line, then clicks one of its action buttons with the real mouse. */
  async function clickButton(tabId: number, name: 'pin' | 'mute' | 'discard' | 'close'): Promise<void> {
    // A tab update re-renders the list within 100 ms, which can replace the line between finding and clicking the
    // button ("Node is detached", or not clickable while the new line is laid out); a real user would simply click again, so the test does too, on that error only.
    for (let attempt = 0; ; attempt++) {
      try {
        await page.waitForSelector(rowSelector(tabId), { visible: true });
        await page.hover(rowSelector(tabId));
        await page.click(`${rowSelector(tabId)} .options-container-${name}`);
        return;
      } catch (err) {
        if (attempt >= 5 || !/detached|not clickable/.test(String(err))) throw err;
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
    expect((await tabState(s, ids[B]!))?.pinned).toBe(false);
    expect((await tabState(s, ids[A]!))?.discarded).toBe(false);
  });

  test('Enter on a focused button runs that button and nothing else', async () => {
    // ArrowRight opens the line's options and focuses the first button (pin): docs/design.md §5.
    await page.focus(rowSelector(ids[A]!));
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('Enter');
    await waitForTab(s, ids[A]!, 'pinned');
    expect((await tabState(s, ids[A]!))?.muted).toBe(false);
  });
});

describe('with a modifier held nothing happens', () => {
  // Cmd on macOS, Ctrl elsewhere; the page treats Ctrl, Meta and Alt alike (shortcuts.ts hasCommandModifier).
  test.each(['Control', 'Meta', 'Alt'] as const)('%s + x, p, a, m, r', async (modifier) => {
    await page.focus(rowSelector(ids[A]!));
    await page.keyboard.down(modifier);
    for (const key of ['x', 'p', 'a', 'm', 'r']) await page.keyboard.press(key as 'x');
    await page.keyboard.up(modifier);
    // Ordered barrier: the canary closed by a later plain key means every earlier call has reached Chrome.
    await barrierByClosing(s, page, ids[4]!);
    const t = await tabState(s, ids[A]!);
    expect(t).toMatchObject({ pinned: false, muted: false, discarded: false });
    await page.waitForFunction((id) => !document.querySelector(`[data-tab-id="${id}"].disintegrate`), {}, ids[A]);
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
    await barrierByClosing(s, page, ids[4]!);
    expect((await tabState(s, ids[A]!))?.pinned).toBe(true);
  });

  test('x held down closes the one tab, not the neighbours', async () => {
    await page.focus(rowSelector(ids[A]!));
    await page.keyboard.down('x');
    await page.keyboard.down('x');
    await page.keyboard.down('x');
    await page.keyboard.up('x');
    await waitForTab(s, ids[A]!, 'gone');
    await barrierByClosing(s, page, ids[4]!);
    for (const other of [B, C]) expect(await tabState(s, ids[other]!)).not.toBeNull();
  });
});
