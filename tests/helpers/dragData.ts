/**
 * A stand-in for `DataTransfer` in unit tests of mouse drags: it remembers the types the page set in `dragstart`, so
 * the later events of that drag (`dragenter`, `drop`) can carry them as Chrome does (`types` is readable in every
 * drag event). https://developer.mozilla.org/en-US/docs/Web/API/DataTransfer/types
 */
export class FakeDataTransfer {
  readonly types: string[] = [];
  setData = jest.fn((type: string) => {
    if (!this.types.includes(type)) this.types.push(type);
  });
  setDragImage = jest.fn();
}

/**
 * Fires drag events on elements. One `FakeDataTransfer` is shared by the events from a `dragstart` up to the next
 * `dragend`; an event outside such a drag (a drop from elsewhere) gets an empty one.
 */
export function dragFirer(clientY = 10) {
  let current: FakeDataTransfer | null = null;
  return (target: Node, type: string, extra: object = {}) => {
    if (type === 'dragstart') current = new FakeDataTransfer();
    const e = new Event(type, { bubbles: true, cancelable: true });
    Object.assign(e, { dataTransfer: current ?? new FakeDataTransfer(), clientY, pageY: clientY }, extra);
    target.dispatchEvent(e);
    if (type === 'dragend') current = null;
    return e;
  };
}
