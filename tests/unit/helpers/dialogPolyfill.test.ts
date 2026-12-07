/**
 * Checks the dialog stand-in's queued `close` (tests/helpers/dialogPolyfill.ts): the popup test of M3 re-check item 9
 * relies on it, and passes on broken code if the queue does not hold.
 */
import { deliverQueuedCloseEvents, installDialogPolyfill } from '../../helpers/dialogPolyfill';

function openDialog(): { dialog: HTMLDialogElement; closed: jest.Mock } {
  const dialog = document.createElement('dialog');
  const closed = jest.fn();
  dialog.addEventListener('close', closed);
  dialog.showModal();
  return { dialog, closed };
}

describe('dialog stand-in with queuedClose', () => {
  beforeAll(() => installDialogPolyfill({ queuedClose: true }));
  afterAll(() => installDialogPolyfill());

  it('close() closes the dialog but dispatches nothing until the events are delivered, then dispatches once', () => {
    const { dialog, closed } = openDialog();
    dialog.close('x');
    expect(dialog.open).toBe(false);
    expect(dialog.returnValue).toBe('x');
    expect(closed).not.toHaveBeenCalled();

    deliverQueuedCloseEvents();
    expect(closed).toHaveBeenCalledTimes(1);
    deliverQueuedCloseEvents();
    expect(closed).toHaveBeenCalledTimes(1);
  });

  it('close() on a closed dialog queues nothing', () => {
    const { dialog, closed } = openDialog();
    dialog.close();
    deliverQueuedCloseEvents();
    dialog.close();
    deliverQueuedCloseEvents();
    expect(closed).toHaveBeenCalledTimes(1);
  });
});

describe('dialog stand-in by default', () => {
  beforeAll(() => installDialogPolyfill());

  it('dispatches `close` inside close()', () => {
    const { dialog, closed } = openDialog();
    dialog.close();
    expect(closed).toHaveBeenCalledTimes(1);
  });
});
