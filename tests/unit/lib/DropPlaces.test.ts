import {
  dropVerdict,
  layoutTop,
  listPlaces,
  placeAt,
  placeOf,
  samePlace,
  type Place,
  type PlaceContext,
} from '../../../src/js/lib/DropPlaces';
import { glide, installFakeLayout } from '../../helpers/fakeLayout';

// Layout (fake, see tests/helpers/fakeLayout.ts): every row is 30 px, a group header 30 px, the placeholder 59 px.
let uninstall: () => void;
let container: HTMLElement;
beforeEach(() => {
  uninstall = installFakeLayout();
  document.body.innerHTML = '<div id="tabs-container"></div>';
  container = document.getElementById('tabs-container') as HTMLElement;
});
afterEach(() => {
  window.scrollY = 0;
  uninstall();
});

const row = (id: string, cls = ''): HTMLElement => {
  const e = document.createElement('div');
  e.id = id;
  e.className = `tab ${cls}`.trim();
  if (cls.includes('pinned')) e.dataset['pinned'] = 'true';
  return e;
};
const group = (id: string, kids: string[], cls = ''): HTMLElement => {
  const g = document.createElement('div');
  g.id = id;
  g.className = `tab-group-container ${cls}`.trim();
  g.innerHTML = '<div class="tab-group-header"></div><div class="tab-group-content"></div>';
  const content = g.querySelector('.tab-group-content')!;
  for (const k of kids) content.append(row(k));
  return g;
};
const marker = (): HTMLElement => {
  const m = document.createElement('div');
  m.className = 'drop-placeholder';
  return m;
};
const $ = (id: string): HTMLElement => document.getElementById(id)!;
const content = (id: string): HTMLElement => $(id).querySelector<HTMLElement>('.tab-group-content')!;
const ctx = (over: Partial<PlaceContext> = {}): PlaceContext => ({
  container,
  marker: null,
  isGroupDrag: false,
  source: null,
  ...over,
});
/** A place as text: `list>b` is "in the list, before b", `list>end` the end of the list, `G>c` before c inside group G. */
const name = (p: Place | null): string | null =>
  p === null
    ? null
    : `${p.parent === container ? 'list' : (p.parent.parentElement as HTMLElement).id}>${p.before ? p.before.id : 'end'}`;

// a 0-30, b 30-60, G header 60-90, c 90-120, d 120-150, e 150-180
function plainList(): void {
  container.append(row('a'), row('b'), group('G', ['c', 'd']), row('e'));
}

describe('placeAt: the nearer half of a row, the list ends', () => {
  beforeEach(plainList);
  test.each([
    [1, 'list>a'],
    [14, 'list>a'],
    [15, 'list>b'], // the exact middle is after the row
    [29, 'list>b'],
    [44, 'list>b'],
    [45, 'list>G'], // after b
    [92, 'G>c'], // upper half of c
    [105, 'G>d'], // exact middle of c: after c
    [135, 'G>end'], // lower half of d: the end of the group
    [152, 'list>e'], // upper half of e
    [170, 'list>end'], // lower half of the last row
    [-50, 'list>a'], // above the list
    [999, 'list>end'], // below the list
  ])('y=%d', (y, expected) => {
    expect(name(placeAt(ctx(), y))).toBe(expected);
  });
});

describe('placeAt: a group header', () => {
  beforeEach(plainList);
  test.each([
    [61, 'list>G'], // upper half: before the group
    [74, 'list>G'],
    [75, 'G>c'], // lower half: first in the group
    [89, 'G>c'],
  ])('y=%d', (y, expected) => {
    expect(name(placeAt(ctx(), y))).toBe(expected);
  });

  test('the lower half of the header of an empty group is the end of its content', () => {
    content('G').replaceChildren();
    expect(name(placeAt(ctx(), 80))).toBe('G>end');
  });

  test('a group drag has top-level places only, also over the header and the rows of a group', () => {
    const c = ctx({ isGroupDrag: true, source: $('a') });
    expect(name(placeAt(c, 61))).toBe('list>G');
    expect(name(placeAt(c, 80))).toBe('list>G'); // the group is one box 60-150: its upper half is before it
    expect(name(placeAt(c, 100))).toBe('list>G'); // over c
    expect(name(placeAt(c, 110))).toBe('list>e'); // lower half, over c
    expect(name(placeAt(c, 140))).toBe('list>e'); // over d
  });
});

describe('placeAt: collapsed group, hidden rows, empty list', () => {
  test('a collapsed group is one place, before or after', () => {
    container.append(row('a'), group('G', ['c', 'd'], 'collapsed'), row('e'));
    expect(name(placeAt(ctx(), 40))).toBe('list>G');
    expect(name(placeAt(ctx(), 50))).toBe('list>e');
    expect(name(placeAt(ctx(), 59))).toBe('list>e');
  });

  test('a hidden row is never a place and takes no height', () => {
    container.append(row('a'), row('h', 'hidden'), row('b'));
    expect(name(placeAt(ctx(), 10))).toBe('list>a');
    expect(name(placeAt(ctx(), 20))).toBe('list>b');
    expect(name(placeAt(ctx(), 59))).toBe('list>end');
    expect(listPlaces(ctx()).map(name)).toEqual(['list>a', 'list>b', 'list>end']);
  });

  test('a hidden last row: the end of the list is after the last shown row', () => {
    container.append(row('a'), row('h', 'hidden'));
    expect(name(placeAt(ctx(), 25))).toBe('list>end');
  });

  test('no row, or only hidden rows: no place (keep)', () => {
    expect(placeAt(ctx(), 10)).toBeNull();
    container.append(row('h', 'hidden'));
    expect(placeAt(ctx(), 10)).toBeNull();
  });
});

describe('the placeholder in the list', () => {
  // a 0-30, marker 30-89, b 89-119, G header 119-149, c 149-179, d 179-209
  let m: HTMLElement;
  beforeEach(() => {
    m = marker();
    container.append(row('a'), m, row('b'), group('G', ['c', 'd']));
  });

  test.each([[31], [60], [88]])('over the placeholder (y=%d): keep the place', (y) => {
    expect(placeAt(ctx({ marker: m }), y)).toBeNull();
  });

  test('rows after the marker are searched where they are drawn, and a place is named without the marker', () => {
    expect(name(placeAt(ctx({ marker: m }), 95))).toBe('list>b');
    expect(name(placeAt(ctx({ marker: m }), 112))).toBe('list>G');
    expect(name(placeOf(m))).toBe('list>b');
  });

  test('a gap against the placeholder keeps the place', () => {
    expect(placeAt(ctx({ marker: m }), 30)).toBeNull();
  });

  test('the end of the list and of a group: the placeholder there, and before the box first appears (null neighbours)', () => {
    const last = marker();
    container.append(last);
    expect(name(placeOf(last))).toBe('list>end');
    const inner = marker();
    content('G').append(inner);
    expect(name(placeOf(inner))).toBe('G>end');
    $('c').after(marker());
    expect(name(placeOf(content('G').children[1] as HTMLElement))).toBe('G>d');
    last.remove();
    inner.remove();
    content('G').querySelector('.drop-placeholder')?.remove();
    m.remove();
    expect(name(placeAt(ctx(), 999))).toBe('list>end');
    expect(name(placeAt(ctx(), 140))).toBe('G>end');
  });

  test('placeOf names the gap as placeAt does when the row after the placeholder is hidden', () => {
    // a 0-30, marker 30-89, h (hidden), b 89-119. The same gap, named once: otherwise samePlace is false every frame.
    const marker2 = marker();
    container.replaceChildren(row('a'), marker2, row('h', 'hidden'), row('b'));
    const pointer = 100; // over b's upper half: the place before b, which is where the placeholder is
    expect(name(placeOf(marker2))).toBe('list>b');
    expect(samePlace(placeAt(ctx({ marker: marker2 }), pointer), placeOf(marker2))).toBe(true);
    // and the other side of the placeholder: a hidden row after `a` and before the placeholder
    const marker3 = marker();
    container.replaceChildren(row('a'), row('h', 'hidden'), marker3, row('b'));
    expect(name(placeOf(marker3))).toBe('list>b');
    expect(samePlace(placeAt(ctx({ marker: marker3 }), 100), placeOf(marker3))).toBe(true);
  });

  test('placeOf is null for a placeholder that is not in the page', () => {
    expect(placeOf(marker())).toBeNull();
  });
});

describe('the pinned range, read live', () => {
  // p1 0-30, p2 30-60, a 60-90, b 90-120
  beforeEach(() => {
    container.append(row('p1', 'pinned'), row('p2', 'pinned'), row('a'), row('b'));
  });

  test('a loose tab over the pinned rows goes before the first loose row', () => {
    expect(name(placeAt(ctx({ source: $('b') }), 5))).toBe('list>a');
    expect(name(placeAt(ctx({ source: $('b') }), 40))).toBe('list>a');
    expect(name(placeAt(ctx({ source: $('b') }), 100))).toBe('list>b');
  });

  test('a group is legalized the same way', () => {
    const g = group('G', ['x']);
    container.append(g);
    expect(name(placeAt(ctx({ isGroupDrag: true, source: g }), 5))).toBe('list>a');
  });

  test('a pinned tab keeps the places among the pinned rows and the one before the first loose row', () => {
    const c = ctx({ source: $('p1') });
    expect(name(placeAt(c, 5))).toBe('list>p1');
    expect(name(placeAt(c, 50))).toBe('list>a'); // after p2
    expect(name(placeAt(c, 85))).toBe('list>a'); // lower half of a: clamped to the boundary
    expect(name(placeAt(c, 500))).toBe('list>a');
  });

  test('a tab pinned between two reads moves the boundary', () => {
    expect(name(placeAt(ctx({ source: $('b') }), 70))).toBe('list>a');
    $('a').dataset['pinned'] = 'true';
    expect(name(placeAt(ctx({ source: $('b') }), 70))).toBe('list>b');
  });

  test('every row pinned: any tab may go to the end', () => {
    $('a').dataset['pinned'] = 'true';
    $('b').dataset['pinned'] = 'true';
    expect(name(placeAt(ctx({ source: $('p1') }), 500))).toBe('list>end');
    expect(name(placeAt(ctx({ source: row('x') }), 500))).toBe('list>end');
  });

  test('a loose tab keeps its places inside a group', () => {
    container.append(group('G', ['c']));
    expect(name(placeAt(ctx({ source: $('b') }), 170))).toBe('G>end');
  });

  test('hidden pinned rows and the placeholder do not break the boundary', () => {
    const m = marker();
    $('p2').after(row('hp', 'pinned hidden'), m);
    expect(name(placeAt(ctx({ source: $('b'), marker: m }), 5))).toBe('list>a');
  });

  test('no pinned rows: nothing is moved', () => {
    $('p1').dataset['pinned'] = 'false';
    $('p2').dataset['pinned'] = 'false';
    expect(name(placeAt(ctx({ source: $('b') }), 5))).toBe('list>p1');
  });

  test('a pinned row that is not at the front yet (onMoved is late) does not throw', () => {
    $('b').dataset['pinned'] = 'true';
    expect(() => placeAt(ctx({ source: $('a') }), 5)).not.toThrow();
    expect(() => listPlaces(ctx({ source: $('a') }))).not.toThrow();
  });
});

describe('layout, not glide', () => {
  beforeEach(plainList);

  test('layoutTop takes the translation off the drawn box', () => {
    expect(layoutTop($('b'))).toBe(30);
    glide($('b'), 40);
    expect($('b').getBoundingClientRect().top).toBe(70);
    expect(layoutTop($('b'))).toBe(30);
  });

  test('layoutTop adds the scroll and takes a none value as 0', () => {
    window.scrollY = 100;
    expect(layoutTop($('b'))).toBe(30);
    $('b').style.transform = 'none';
    expect(layoutTop($('b'))).toBe(30);
  });

  test('layoutTop reads the vertical part of a matrix3d', () => {
    $('b').style.transform = 'matrix3d(1,0,0,0,0,1,0,0,0,0,1,0,0,25,0,1)';
    expect(layoutTop($('b'))).toBe(30);
  });

  test('a glide in progress does not change the place', () => {
    glide($('a'), 30);
    glide($('b'), -30);
    expect(name(placeAt(ctx(), 10))).toBe('list>a');
    expect(name(placeAt(ctx(), 40))).toBe('list>b');
  });

  test('document coordinates: the scroll is added to the drawn box', () => {
    window.scrollY = 20;
    expect(name(placeAt(ctx(), 10))).toBe('list>a');
    expect(name(placeAt(ctx(), 40))).toBe('list>b');
  });
});

describe('fractional and zero-height boxes', () => {
  test('a fractional row decides by its exact middle', () => {
    container.append(row('a'), row('b'));
    $('a').dataset['h'] = '30.5';
    expect(name(placeAt(ctx(), 15.2))).toBe('list>a');
    expect(name(placeAt(ctx(), 15.25))).toBe('list>b');
    expect(name(placeAt(ctx(), 15.3))).toBe('list>b');
  });

  test('a zero-height row is skipped like a gap', () => {
    container.append(row('a'), row('z'), row('b'));
    $('z').dataset['h'] = '0';
    expect(name(placeAt(ctx(), 30))).toBe('list>b');
    expect(() => listPlaces(ctx())).not.toThrow();
  });
});

describe('a row removed between reads', () => {
  test('the next call sees the list as it is', () => {
    plainList();
    expect(name(placeAt(ctx(), 40))).toBe('list>b');
    $('b').remove();
    expect(name(placeAt(ctx(), 40))).toBe('list>G');
    $('G').remove();
    expect(name(placeAt(ctx(), 40))).toBe('list>e');
    $('a').remove();
    expect(name(placeAt(ctx(), 40))).toBe('list>end');
    $('e').remove();
    expect(placeAt(ctx(), 40)).toBeNull();
    expect(listPlaces(ctx()).map(name)).toEqual(['list>end']);
  });
});

describe('listPlaces', () => {
  test('every place in order, with those in open groups', () => {
    plainList();
    expect(listPlaces(ctx()).map(name)).toEqual([
      'list>a',
      'list>b',
      'list>G',
      'G>c',
      'G>d',
      'G>end',
      'list>e',
      'list>end',
    ]);
  });

  test('collapsed groups, group drags and hidden rows offer fewer places; the placeholder is not a place', () => {
    container.append(row('a'), group('G', ['c'], 'collapsed'), row('h', 'hidden'), marker(), row('e'));
    const m = container.querySelector<HTMLElement>('.drop-placeholder')!;
    const top = ['list>a', 'list>G', 'list>e', 'list>end'];
    expect(listPlaces(ctx({ marker: m })).map(name)).toEqual(top);
    $('G').classList.remove('collapsed');
    expect(listPlaces(ctx({ marker: m, isGroupDrag: true })).map(name)).toEqual(top);
  });

  test('across the pinned boundary only legal places are listed', () => {
    container.append(row('p1', 'pinned'), row('p2', 'pinned'), row('a'));
    expect(listPlaces(ctx({ source: $('a') })).map(name)).toEqual(['list>a', 'list>end']);
    expect(listPlaces(ctx({ source: $('p1') })).map(name)).toEqual(['list>p1', 'list>p2', 'list>a']);
  });

  test('every place placeAt can return is in the list', () => {
    plainList();
    const all = listPlaces(ctx());
    for (let y = -10; y < 200; y += 3) {
      const p = placeAt(ctx(), y);
      expect(all.some((q) => samePlace(p, q))).toBe(true);
    }
  });

  test('empty list', () => {
    expect(listPlaces(ctx()).map(name)).toEqual(['list>end']);
  });
});

describe('samePlace', () => {
  test('compares parent and before; null equals null only', () => {
    plainList();
    expect(samePlace(null, null)).toBe(true);
    expect(samePlace({ parent: container, before: $('a') }, { parent: container, before: $('a') })).toBe(true);
    expect(samePlace({ parent: container, before: $('a') }, { parent: container, before: $('b') })).toBe(false);
    expect(samePlace({ parent: container, before: null }, null)).toBe(false);
  });
});

describe('dropVerdict: what a drop at the box does (decisions 11 and 13)', () => {
  /** The box put right before `before` (or at the end) of `parent`, and the verdict for the dragged `source`. */
  function verdict(source: string, parent: HTMLElement, before: string | null, over: Partial<PlaceContext> = {}) {
    const m = marker();
    parent.insertBefore(m, before ? $(before) : null);
    return dropVerdict(ctx({ marker: m, source: $(source), ...over }));
  }
  // a, b, group G (c, d), e
  beforeEach(plainList);

  test('no box in the list: refused', () => {
    expect(dropVerdict(ctx({ marker: null, source: $('a') }))).toBe('refused');
    expect(dropVerdict(ctx({ marker: marker(), source: $('a') }))).toBe('refused'); // a box that is not in the list
  });

  test.each([
    ['right before the dragged row', 'a', 'a'],
    ['right after the dragged row (before the next row)', 'a', 'b'],
  ])('%s: stays', (_name, source, before) => {
    expect(verdict(source, container, before)).toBe('stays');
  });

  test('the own place is the same gap when a hidden row lies between the dragged row and the next shown one', () => {
    $('b').classList.add('hidden');
    container.insertBefore(row('h', 'hidden'), $('G')); // a, b(hidden), h(hidden), G
    expect(verdict('a', container, 'G')).toBe('stays');
  });

  test.each([
    ['another place in the list', 'a', 'G'],
    ['the end of the list', 'a', null],
  ])('%s: moves', (_name, source, before) => {
    expect(verdict(source, container, before)).toBe('moves');
  });

  test('a place in another parent is not the own gap', () => {
    expect(verdict('b', content('G'), 'c')).toBe('moves');
    expect(verdict('e', content('G'), null)).toBe('moves'); // the end of the group, though `e` is last in the list
  });

  test('inside a group that is folded: refused', () => {
    $('G').classList.add('collapsed');
    expect(verdict('a', content('G'), 'c')).toBe('refused');
  });

  test('a group drag with the box inside a group: refused', () => {
    container.append(group('H', ['x', 'y']));
    expect(verdict('H', content('G'), 'c', { isGroupDrag: true })).toBe('refused');
  });

  test('a tab before a pinned tab: refused; a pinned tab in a group: refused', () => {
    container.insertBefore(row('p', 'pinned'), $('a'));
    expect(verdict('e', container, 'p')).toBe('refused');
    expect(verdict('e', container, 'a')).toBe('moves'); // the first place after the pinned tab
    expect(verdict('p', content('G'), 'c')).toBe('refused');
  });

  test('a tab that became pinned beside a kept box: the verdict follows the page as it is now', () => {
    const m = marker();
    container.insertBefore(m, $('a')); // before the first row, as a place that was allowed
    expect(dropVerdict(ctx({ marker: m, source: $('e') }))).toBe('moves');
    $('a').dataset['pinned'] = 'true';
    expect(dropVerdict(ctx({ marker: m, source: $('e') }))).toBe('refused');
  });
});

describe('a pinned dragged row that is not in the pinned prefix yet (Chrome has not moved it)', () => {
  // [loose a, pinned b (the source), open group G (c)]: Chrome is about to move b to the front.
  beforeEach(() => container.append(row('a'), row('b', 'pinned'), group('G', ['c'])));

  test('listPlaces offers only the places before the first row and before the source itself', () => {
    expect(listPlaces(ctx({ source: $('b') })).map(name)).toEqual(['list>a', 'list>b']);
  });

  test('a place inside the group is refused', () => {
    const m = marker();
    content('G').insertBefore(m, $('c'));
    expect(dropVerdict(ctx({ marker: m, source: $('b') }))).toBe('refused');
  });
});
