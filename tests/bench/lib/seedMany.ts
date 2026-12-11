/**
 * Seeds the window of the benchmark with hundreds of tabs that look like a real heavy user's: varied titles, favicons,
 * most tabs discarded, some in groups (two folded), a few pinned. Uses the real `chrome.tabs` and `chrome.tabGroups`
 * APIs through the session's driver page and the helpers of the browser tests. Measures nothing.
 */
import { pageUrl, seedGroup, type GroupColor } from '../../browser/helpers/seed';
import type { Session } from '../../browser/helpers/session';
import { waitUntil } from '../../browser/helpers/wait';
import { FAVICONS } from './favicons';

/** What a seeded window holds. */
export interface Seeded {
  /** The seeded tabs in list order (the driver's own tab is not one of them). */
  tabIds: number[];
  /** Tabs that stay loaded (not discarded), so a test can reload them. */
  loadedIds: number[];
  /** Number of tabs in groups. */
  grouped: number;
  groups: number;
}

/** Tabs created and discarded per round, so Chrome never holds hundreds of loaded pages at once. */
const BATCH = 50;
/** Tabs that stay loaded. */
const LOADED = 100;
/** The first tabs are pinned (the first `PINNED`) and the next ones stay ungrouped up to this index. */
const PINNED = 5;
const UNGROUPED_UNTIL = 45;
const GROUP_SIZES = [20, 30, 40];
const GAP = 15;
const GROUP_COLORS: GroupColor[] = ['blue', 'red', 'yellow', 'green', 'pink', 'purple', 'cyan', 'orange', 'grey'];

/** A small deterministic random number generator (mulberry32), so every run seeds the same titles. */
function random(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const WORDS = [
  'Inbox',
  'Pull request',
  'Release notes',
  'Design review',
  'Quarterly plan',
  'Weather',
  'Recipe',
  'Documentation',
  'Issue tracker',
  'Dashboard',
  'Settings',
  'Maps',
  'Flights',
  'Meeting notes',
  'Benchmark results',
  'Spreadsheet',
  'Ünïcode café',
  '日本語のページ',
  'Article',
  'Forum thread',
  'Video',
  'Shopping cart',
  'Invoice',
  'Calendar',
];

/** A unique, varied title of 20 to 90 characters; no characters that need escaping in HTML or a file name. */
function title(index: number, next: () => number): string {
  const target = 20 + Math.floor(next() * 70);
  let text = `${String(index).padStart(4, '0')} `;
  while (text.length < target) text += `${WORDS[Math.floor(next() * WORDS.length)]} - `;
  return text.slice(0, target).trimEnd();
}

/**
 * Creates `count` tabs in the driver's window, in list order, and arranges them: pinned, ungrouped, groups, discarded.
 * Waits from the test process (`waitUntil`), as the browser tests do. https://developer.chrome.com/docs/extensions/reference/api/tabs
 */
export async function seedMany(s: Session, count: number): Promise<Seeded> {
  const next = random(20261210);
  const tabIds: number[] = [];
  const stride = Math.floor(count / LOADED);
  const loadedIds: number[] = [];
  for (let first = 0; first < count; first += BATCH) {
    const indexes = Array.from({ length: Math.min(BATCH, count - first) }, (_, i) => first + i);
    const urls = await Promise.all(
      indexes.map((i) => pageUrl(s, title(i, next), `<link rel="icon" href="${FAVICONS[i % FAVICONS.length]}">`)),
    );
    // Explicit positions: the creates run in parallel, and the driver's own tab is at position 0.
    const ids = await s.run(
      async (urls, firstPosition) =>
        Promise.all(
          urls.map(async (url, i) => {
            const tab = await chrome.tabs.create({ url, active: false, index: firstPosition + i });
            return tab.id as number;
          }),
        ),
      urls,
      first + 1,
    );
    await waitUntil(
      s.driver,
      async (ids: number[]) => {
        const tabs = await Promise.all(ids.map((id) => chrome.tabs.get(id)));
        return tabs.every((t) => t.status === 'complete');
      },
      ids,
    );
    const keep = new Set(indexes.filter((i) => i % stride === 0));
    ids.forEach((id, i) => {
      if (keep.has(first + i)) loadedIds.push(id);
      tabIds.push(id);
    });
    const discard = ids.filter((id) => !loadedIds.includes(id));
    await s.run(async (ids) => {
      await Promise.all(ids.map((id) => chrome.tabs.discard(id)));
    }, discard);
  }

  let grouped = 0;
  let groups = 0;
  for (let at = UNGROUPED_UNTIL; grouped < count * 0.3; groups++) {
    const size = GROUP_SIZES[groups % GROUP_SIZES.length] as number;
    if (at + size > count) break;
    await seedGroup(
      s,
      tabIds.slice(at, at + size),
      `Group ${groups + 1}`,
      GROUP_COLORS[groups % GROUP_COLORS.length],
      groups === 1 || groups === 3,
    );
    grouped += size;
    at += size + GAP;
  }
  await s.run(
    async (ids) => {
      for (const id of ids) await chrome.tabs.update(id, { pinned: true });
    },
    tabIds.slice(0, PINNED),
  );
  return { tabIds, loadedIds, grouped, groups };
}
