/**
 * The look of a drag (M6 step 5, decisions 1 and 8): rows glide when the placeholder moves, the dropped row slides from
 * where it was drawn, nothing moves under `prefers-reduced-motion`, a running animation never leaks into the next drag.
 * jsdom has no animations and no layout: `Element.animate` is a spy and a stacked layout is faked
 * (tests/helpers/fakeLayout.ts: rows are 30 px, the placeholder 59 px, a group is its header above its content). What
 * Chrome draws is in tests/browser/dragMotion.test.ts.
 */
import { DragMotion } from '../../../src/js/lib/DragMotion';
import type { DragState } from '../../../src/js/lib/DragDropManager';
import { installFakeLayout, glide } from '../../helpers/fakeLayout';
import { setReducedMotion } from '../../helpers/fakeMatchMedia';

interface Fake {
  id: string;
  cancel: jest.Mock;
}
let uninstall: () => void;
let animate: jest.Mock;
let container: HTMLElement;
let state: DragState;

beforeEach(() => {
  uninstall = installFakeLayout();
  animate = jest.fn((_keys: unknown, options: { id: string }): Fake => ({ id: options.id, cancel: jest.fn() }));
  (Element.prototype as unknown as { animate: unknown }).animate = animate;
  document.body.innerHTML = '<div id="tabs-container"></div>';
  container = document.getElementById('tabs-container')!;
  state = { draggedElement: null, isGroupDrag: false };
});
afterEach(() => {
  uninstall();
  delete (Element.prototype as unknown as { animate?: unknown }).animate;
  jest.restoreAllMocks();
});

const row = (id: string, cls = 'data-container'): HTMLElement => {
  const e = document.createElement('div');
  e.className = cls;
  e.dataset['tabId'] = id;
  return e;
};
const marker = (): HTMLElement => row('', 'drop-placeholder');
function rows(n: number): HTMLElement[] {
  const list = Array.from({ length: n }, (_, i) => row(String(i)));
  container.append(...list);
  return list;
}
const keyframes = (call: number): string[] =>
  (animate.mock.calls[call]![0] as Array<{ transform: string }>).map((k) => k.transform);
const options = (call: number): { duration: number; easing: string; id: string } => animate.mock.calls[call]![1];
const targets = (): HTMLElement[] => animate.mock.contexts as HTMLElement[];
const reduced = (): void => setReducedMotion(true);

describe('the glide when the placeholder moves', () => {
  it('rows pushed down by the placeholder start where they were drawn and glide to the layout place', () => {
    const [a, b, c, d] = rows(4) as [HTMLElement, HTMLElement, HTMLElement, HTMLElement];
    const m = marker();
    new DragMotion(container, state).moving(() => container.insertBefore(m, c));
    expect(targets()).toEqual([c, d]); // a and b did not move; the placeholder is not a row
    expect(keyframes(0)).toEqual(['translateY(-59px)', 'translateY(0)']);
    expect(options(0)).toEqual({ duration: 170, easing: 'ease-out', id: 'glide' });
    expect([a, b].some((r) => targets().includes(r))).toBe(false);
  });

  it('a row that already glides starts from where it is drawn, and its old glide is cancelled', () => {
    const [a, b] = rows(2) as [HTMLElement, HTMLElement];
    const motion = new DragMotion(container, state);
    const m = marker();
    motion.moving(() => container.insertBefore(m, b));
    const first = animate.mock.results[0]!.value as Fake;
    glide(b, 20); // the glide is running: b is drawn 20 px lower than its place
    const drawn = 30 + 59 + 20; // b's layout top is 89 (a, then the placeholder), drawn 109
    motion.moving(() => container.insertBefore(m, a)); // the placeholder goes to the top: b's layout top is 89 again
    expect(first.cancel).toHaveBeenCalledTimes(1);
    const last = animate.mock.calls.length - 1;
    expect(targets()[last]).toBe(b);
    // the new glide starts from the drawn place (109) and goes to the layout place (89), not from the layout place it had
    expect(keyframes(last)).toEqual([`translateY(${drawn - 89}px)`, 'translateY(0)']);
  });

  it('only the rows near the viewport glide, however long the list is', () => {
    const list = rows(300);
    new DragMotion(container, state).moving(() => container.insertBefore(marker(), list[0]!));
    // innerHeight (768 in jsdom) plus 200 px each side is about 40 rows of 30 px, not 300
    expect(animate.mock.calls.length).toBeGreaterThan(10);
    expect(animate.mock.calls.length).toBeLessThan(60);
  });

  it('only the rows near the viewport of a long open group are read and glide', () => {
    const [first] = rows(1) as [HTMLElement];
    const open = group(Array.from({ length: 300 }, (_, i) => `g${i}`));
    container.append(open);
    const reads = jest.spyOn(Element.prototype, 'getBoundingClientRect');
    new DragMotion(container, state).moving(() => container.insertBefore(marker(), first));
    // about 40 rows of 30 px are within the viewport (768 px) and 200 px each side; the 300 rows are not all looked at
    expect(animate.mock.calls.length).toBeGreaterThan(10);
    expect(animate.mock.calls.length).toBeLessThan(60);
    expect(reads.mock.calls.length).toBeLessThan(250); // two reads per row near the viewport plus the searches
  });

  it('a group header and the rows of an open group glide, a folded group only its header, never the group itself', () => {
    const [a] = rows(1) as [HTMLElement];
    const open = group(['x', 'y']);
    const folded = group(['z']);
    folded.classList.add('collapsed');
    container.append(open, folded);
    new DragMotion(container, state).moving(() => container.insertBefore(marker(), a));
    const names = targets().map((t) => t.dataset['tabId'] ?? t.className);
    expect(names).toEqual(expect.arrayContaining(['x', 'y', 'tab-group-header']));
    expect(targets()).not.toContain(open);
    expect(targets()).not.toContain(folded);
    expect(targets().map((t) => t.dataset['tabId'])).not.toContain('z');
  });

  it('nothing glides under prefers-reduced-motion, and the placeholder still moves', () => {
    reduced();
    const [, b] = rows(2) as [HTMLElement, HTMLElement];
    const m = marker();
    new DragMotion(container, state).moving(() => container.insertBefore(m, b));
    expect(animate).not.toHaveBeenCalled();
    expect(m.nextElementSibling).toBe(b);
  });
});

function group(ids: string[]): HTMLElement {
  const g = document.createElement('div');
  g.className = 'tab-group-container';
  const header = document.createElement('div');
  header.className = 'tab-group-header';
  const content = document.createElement('div');
  content.className = 'tab-group-content';
  content.append(...ids.map((id) => row(id)));
  g.append(header, content);
  return g;
}

describe('the slide of a dropped row', () => {
  it('a tab starts where the drag image was drawn and slides over 240 ms; the rows around it close the gap at the same pace', () => {
    const [a, b, c, d] = rows(4) as [HTMLElement, HTMLElement, HTMLElement, HTMLElement];
    const m = marker();
    container.insertBefore(m, b);
    state.draggedElement = d; // d goes before b: layout top 30, the image was drawn at y 200 (x 5)
    new DragMotion(container, state).drop(m, d, { x: 5, y: 200 }, () => {
      m.remove();
      container.insertBefore(d, b);
    });
    const slide = targets().indexOf(d);
    expect(keyframes(slide)).toEqual([`translate(5px, ${200 - 30}px)`, 'translate(0, 0)']);
    expect(options(slide)).toEqual({ duration: 240, easing: 'cubic-bezier(0.2, 0, 0, 1)', id: 'glide' });
    expect(targets()).toEqual(expect.arrayContaining([b, c]));
    expect(targets()).not.toContain(a);
    for (let i = 0; i < animate.mock.calls.length; i++) expect(options(i).duration).toBe(240);
  });

  it('a keyboard drop (no pointer) slides from where the placeholder was drawn', () => {
    const [, b, , d] = rows(4) as [HTMLElement, HTMLElement, HTMLElement, HTMLElement];
    const m = marker();
    container.insertBefore(m, d); // the placeholder is at 90 (before d)
    new DragMotion(container, state).drop(m, b, null, () => {
      m.remove();
      container.insertBefore(b, d); // b ends at 60
    });
    expect(keyframes(targets().indexOf(b))).toEqual([`translate(0px, ${90 - 60}px)`, 'translate(0, 0)']);
  });

  it('a row that lands where it was drawn does not slide', () => {
    const [, b] = rows(2) as [HTMLElement, HTMLElement];
    const m = marker();
    container.append(m);
    new DragMotion(container, state).drop(m, b, { x: 0, y: 30 }, () => undefined);
    expect(targets()).not.toContain(b);
  });

  it('a group slides from its header: `isGroupDrag` is read before the move resets it', () => {
    const [a] = rows(1) as [HTMLElement];
    const g = group(['x', 'y']);
    container.append(g);
    const header = g.querySelector<HTMLElement>('.tab-group-header')!;
    const real = header.getBoundingClientRect.bind(header);
    jest.spyOn(header, 'getBoundingClientRect').mockImplementation(() => ({ ...real(), top: real().top + 7 }));
    const m = marker();
    container.insertBefore(m, a);
    state.isGroupDrag = true;
    state.draggedElement = g;
    new DragMotion(container, state).drop(m, g, { x: 0, y: 100 }, () => {
      state.isGroupDrag = false; // what `finalizeDrop` does
      m.remove();
      container.insertBefore(g, a);
    });
    // the group is at layout 0 and its header is drawn at 7 (spied): the image was at 100, 93 px below the header
    expect(keyframes(targets().indexOf(g))).toEqual(['translate(0px, 93px)', 'translate(0, 0)']);
  });

  it('a glide still running on the dropped row is cancelled before its place is measured', () => {
    const [a, b] = rows(2) as [HTMLElement, HTMLElement];
    const m = marker();
    container.insertBefore(m, b);
    glide(a, 40); // a still glides: drawn 40 px lower than its place
    const running = { id: 'glide', cancel: jest.fn(() => (a.style.transform = '')) };
    jest.spyOn(a, 'getAnimations').mockReturnValue([running] as unknown as Animation[]);
    new DragMotion(container, state).drop(m, a, { x: 0, y: 100 }, () => {
      m.remove();
      container.append(a);
    });
    expect(running.cancel).toHaveBeenCalled();
    // a is at layout 30 after the move; measured with the glide gone, the slide starts 70 px below it
    expect(keyframes(targets().indexOf(a))).toEqual(['translate(0px, 70px)', 'translate(0, 0)']);
  });

  it('no slide, no glide and the drop still done under prefers-reduced-motion', () => {
    reduced();
    const [, b] = rows(2) as [HTMLElement, HTMLElement];
    const m = marker();
    container.append(m);
    const move = jest.fn();
    new DragMotion(container, state).drop(m, b, { x: 0, y: 100 }, move);
    expect(move).toHaveBeenCalledTimes(1);
    expect(animate).not.toHaveBeenCalled();
  });

  it('a drop with no placeholder in the list still runs the move', () => {
    const move = jest.fn();
    new DragMotion(container, state).drop(null, row('1'), null, move);
    expect(move).toHaveBeenCalledTimes(1);
    expect(animate).not.toHaveBeenCalled();
  });
});

describe('the end of a running animation at the start of a drag', () => {
  it('cancels the glides and slides of the list and leaves other animations alone', () => {
    rows(1);
    const mine = { id: 'glide', cancel: jest.fn() };
    const other = { id: 'fade', cancel: jest.fn() };
    Element.prototype.getAnimations = jest.fn(() => [mine, other]) as unknown as typeof Element.prototype.getAnimations;
    new DragMotion(container, state).finishAll();
    expect(mine.cancel).toHaveBeenCalledTimes(1);
    expect(other.cancel).not.toHaveBeenCalled();
  });
});

describe('rows that are hidden are not where the search looks (finding 9)', () => {
  const original = Object.getOwnPropertyDescriptor(window, 'scrollY')!;
  const scrollTo = (y: number): void => {
    Object.defineProperty(window, 'scrollY', { value: y, configurable: true });
  };
  afterEach(() => Object.defineProperty(window, 'scrollY', original));

  it('a hidden row at the midpoint of 300 rows does not pull the search above the viewport: only rows near it glide', () => {
    const list = rows(300);
    list[150]!.classList.add('hidden'); // the first midpoint of the search; its rect is all zero, as Chrome gives it
    scrollTo(8000); // the viewport shows rows 266 to 295; the search must not start at the hidden midpoint, row 150
    const reads = jest.spyOn(Element.prototype, 'getBoundingClientRect');
    new DragMotion(container, state).moving(() => container.insertBefore(marker(), list[0]!));
    // about 40 rows are within the viewport and 200 px each side; the 150 rows above them are not looked at or animated
    expect(animate.mock.calls.length).toBeLessThan(60);
    expect(animate.mock.calls.length).toBeGreaterThan(10);
    expect(targets().every((t) => Number(t.dataset['tabId']) > 250)).toBe(true);
    expect(reads.mock.calls.length).toBeLessThan(300); // not the 150 rows between the pulled start and the viewport
  });
});

describe('prefers-reduced-motion turned on while a glide runs (finding 12)', () => {
  const running = (): { id: string; cancel: jest.Mock } => {
    const glideAnimation = { id: 'glide', cancel: jest.fn() };
    Element.prototype.getAnimations = jest.fn(() => [
      glideAnimation,
    ]) as unknown as typeof Element.prototype.getAnimations;
    return glideAnimation;
  };

  it('ends the running glides at once, rows at their layout place', () => {
    rows(2);
    new DragMotion(container, state);
    const glideAnimation = running();
    setReducedMotion(true);
    expect(glideAnimation.cancel).toHaveBeenCalledTimes(1);
  });

  it('a change back to motion on ends nothing', () => {
    rows(2);
    setReducedMotion(true);
    new DragMotion(container, state);
    const glideAnimation = running();
    setReducedMotion(false);
    expect(glideAnimation.cancel).not.toHaveBeenCalled();
  });
});
