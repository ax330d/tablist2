/**
 * Folding groups on the new tab page: by click and by Enter, and two new tab pages folding at the same moment keep
 * both folds (the Web Lock of docs/design.md §3.3).
 */
import { type Session, startSession } from './helpers/session';
import { seedGroup, seedTabs } from './helpers/seed';
import { holdNextCall, releaseHold, waitHeld } from './helpers/hold';
import { waitUntil, waitForElement } from './helpers/wait';

let s: Session;
beforeAll(async () => {
  s = await startSession();
});
afterAll(async () => {
  await s?.close();
});
beforeEach(() => s.reset());

type FoldMap = Record<number, boolean>;

const foldStates = (): Promise<FoldMap | undefined> =>
  s.run(async () => (await chrome.storage.session.get('groupStates'))['groupStates'] as FoldMap | undefined);

test('a click and Enter on a group header fold and unfold it, and the state is stored', async () => {
  const [a, b] = await seedTabs(s, ['A', 'B']);
  const group = await seedGroup(s, [a!, b!], 'G');
  const { page } = await s.openPage();
  const container = `[data-group-id="${group}"]`;
  await waitForElement(page, `${container} .data-container`);

  await page.click(`${container} .tab-group-header`);
  await waitForElement(page, `${container}.collapsed .tab-group-content[inert]`);
  await waitUntil(
    page,
    async (id) =>
      ((await chrome.storage.session.get('groupStates'))['groupStates'] as FoldMap | undefined)?.[id] === true,
    group,
  );

  await page.focus(`${container} .tab-group-header`);
  await page.keyboard.press('Enter');
  await waitForElement(page, `${container}:not(.collapsed) .tab-group-content:not([inert])`);
  await waitUntil(
    page,
    async (id) =>
      ((await chrome.storage.session.get('groupStates'))['groupStates'] as FoldMap | undefined)?.[id] === false,
    group,
  );
});

test('two pages folding at the same moment keep both folds', async () => {
  const [a, b] = await seedTabs(s, ['A', 'B']);
  const [g1, g2] = [await seedGroup(s, [a!], 'G1'), await seedGroup(s, [b!], 'G2', 'red')];
  // Known bug B1 (see pageOpen.test.ts): `openPage` makes the second page with `browser.newPage()`, a tab that is
  // `about:blank` for a moment, and the page that is already open lists it and logs the error for its favicon.
  s.expectConsoleError(/Invalid URL for favicon: about:blank/);
  const p1 = (await s.openPage()).page;
  const p2 = (await s.openPage()).page;
  for (const p of [p1, p2]) await waitForElement(p, `[data-group-id="${g2}"] .data-container`);

  // Each page reads the stored folds before it writes; the first read is held so both pages are "in the middle".
  for (const p of [p1, p2]) await holdNextCall(p, 'storage.session.get', 'after');
  await p1.evaluate(
    (id) => document.querySelector<HTMLElement>(`[data-group-id="${id}"] .tab-group-header`)?.click(),
    g1,
  );
  await waitHeld(p1);
  await p2.evaluate(
    (id) => document.querySelector<HTMLElement>(`[data-group-id="${id}"] .tab-group-header`)?.click(),
    g2,
  );
  // Without the lock p2 reads the same (empty) map now; with it p2 is queued behind p1 and has not read yet.
  await waitUntil(p2, async () => {
    const gate = (window as any).__gate;
    const { pending } = await navigator.locks.query();
    return gate.reached || (pending ?? []).some((l) => l.name === 'tablist-group-states');
  });
  await releaseHold(p1);
  await waitHeld(p2);
  await releaseHold(p2);

  await waitUntil(
    s.driver,
    async (a, b) => {
      const states = ((await chrome.storage.session.get('groupStates'))['groupStates'] ?? {}) as FoldMap;
      return states[a] === true && states[b] === true;
    },
    g1,
    g2,
  );
  expect(await foldStates()).toEqual({ [g1]: true, [g2]: true });
});
