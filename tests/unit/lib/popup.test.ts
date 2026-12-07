/**
 * The Help, About and Shortcuts popups are native modal dialogs (M3 review finding 2) with an exit animation, and
 * every opening owns its callbacks (finding 12). The markup is the real popup partials. jsdom has no real modal
 * behaviour (see tests/helpers/dialogPolyfill.ts), so what only Chrome shows is listed in the M3 smoke test: the
 * background is inert, Tab stays inside the popup, `Esc` fires `cancel`, the backdrop and the blur look right,
 * and focus lands on the close button when the popup opens.
 */
import { showPopup } from '../../../src/js/lib/popup';
import { loadPageDom } from '../../helpers/dom';
import { deliverQueuedCloseEvents, installDialogPolyfill } from '../../helpers/dialogPolyfill';

jest.mock('../../../src/js/lib/logging', () => jest.requireActual('../../helpers/loggingMock').loggingMock());

beforeAll(installDialogPolyfill);

/** The page with its popups, and an opener link whose `focus` is spied on. */
function setup() {
  loadPageDom('<a id="footer-help" tabindex="0">Help</a><a id="footer-about" tabindex="0">About</a>');
  const opener = document.getElementById('footer-help') as HTMLElement;
  const focus = jest.spyOn(opener, 'focus');
  const help = document.getElementById('menu-help') as HTMLDialogElement;
  return { opener, focus, help, about: document.getElementById('menu-about') as HTMLDialogElement };
}
const closeButton = (d: HTMLElement) => d.querySelector('.popup-close span') as HTMLElement;
const settle = () => jest.advanceTimersByTimeAsync(400);

beforeEach(() => {
  jest.useFakeTimers();
});
afterEach(() => {
  jest.useRealTimers();
  document.body.innerHTML = '';
});

describe('opening', () => {
  it('opens a <dialog> as a modal and animates it in', async () => {
    const { opener, help } = setup();
    expect(help).toBeInstanceOf(HTMLDialogElement);

    showPopup('menu-help', opener);
    await settle();

    expect(help.showModal).toHaveBeenCalledTimes(1);
    expect(help.open).toBe(true);
    expect(help.classList.contains('active')).toBe(true);
  });

  it('logs and does nothing for an id that is not a dialog', () => {
    const { opener } = setup();
    expect(() => showPopup('footer-about', opener)).not.toThrow();
    expect(document.querySelector('dialog[open]')).toBeNull();
  });

  it('does not throw when the browser refuses showModal', async () => {
    const { opener, help } = setup();
    (help.showModal as jest.Mock).mockImplementationOnce(() => {
      throw new DOMException('not connected', 'InvalidStateError');
    });
    expect(() => showPopup('menu-help', opener)).not.toThrow();
    await settle();
    expect(help.open).toBe(false);
    expect(help.classList.contains('active')).toBe(false);
  });
});

describe('closing: focus returns to the opener, once', () => {
  it.each([
    ['the close button is clicked', (d: HTMLDialogElement) => closeButton(d).click()],
    [
      'Enter is released on the close button',
      (d: HTMLDialogElement) =>
        closeButton(d).dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', bubbles: true, cancelable: true })),
    ],
    [
      'Esc fires cancel (Chrome sends it before closing)',
      (d: HTMLDialogElement) => d.dispatchEvent(new Event('cancel', { cancelable: true })),
    ],
    [
      'the backdrop is clicked',
      (d: HTMLDialogElement) => d.dispatchEvent(new MouseEvent('click', { clientX: -5, clientY: -5, bubbles: true })),
    ],
  ])('when %s', async (_name, close) => {
    const { opener, focus, help } = setup();
    showPopup('menu-help', opener);
    await settle();
    focus.mockClear();

    close(help);
    expect(help.classList.contains('active')).toBe(false); // the exit animation starts
    expect(help.open).toBe(true); // and the dialog stays until it is over
    await settle();

    expect(help.open).toBe(false);
    expect(focus).toHaveBeenCalledTimes(1);
  });

  it('keeps Esc from closing the dialog before the animation (cancel is prevented)', async () => {
    const { opener, help } = setup();
    showPopup('menu-help', opener);
    await settle();
    const cancel = new Event('cancel', { cancelable: true });
    help.dispatchEvent(cancel);
    expect(cancel.defaultPrevented).toBe(true);
  });

  it('does not close on a click inside the popup', async () => {
    const { opener, help } = setup();
    showPopup('menu-help', opener);
    await settle();
    help.querySelector('h1')!.dispatchEvent(new MouseEvent('click', { clientX: -5, clientY: -5, bubbles: true }));
    await settle();
    expect(help.open).toBe(true);
  });

  it('restores focus also when the browser closes the dialog by itself (a second Esc)', async () => {
    const { opener, focus, help } = setup();
    showPopup('menu-help', opener);
    await settle();
    focus.mockClear();
    help.close();
    expect(focus).toHaveBeenCalledTimes(1);
    expect(help.classList.contains('active')).toBe(false);
  });
});

describe('every opening owns its callbacks (finding 12)', () => {
  it('a reopen during the exit animation cancels the stale close', async () => {
    const { opener, focus, help } = setup();
    showPopup('menu-help', opener);
    await settle();
    closeButton(help).click();
    await jest.advanceTimersByTimeAsync(100); // inside the 300 ms exit
    focus.mockClear();
    (help.close as jest.Mock).mockClear();

    showPopup('menu-help', opener);
    await jest.advanceTimersByTimeAsync(1000);

    expect(help.close).not.toHaveBeenCalled(); // kept open, not closed and opened again
    expect(help.open).toBe(true);
    expect(help.classList.contains('active')).toBe(true);
    expect(focus).not.toHaveBeenCalled();
  });

  it('is closed by the new opening alone: one close, one focus', async () => {
    const { opener, focus, help } = setup();
    showPopup('menu-help', opener);
    await settle();
    closeButton(help).click();
    await jest.advanceTimersByTimeAsync(100);
    showPopup('menu-help', opener);
    await settle();
    focus.mockClear();

    closeButton(help).click();
    await settle();

    expect(help.open).toBe(false);
    expect(focus).toHaveBeenCalledTimes(1);
  });

  it('does not steal focus on Esc after the popup was opened and closed three times', async () => {
    const { opener, focus, help } = setup();
    for (let i = 0; i < 3; i++) {
      showPopup('menu-help', opener);
      await settle();
      closeButton(help).click();
      await settle();
    }
    focus.mockClear();

    help.dispatchEvent(new Event('cancel', { cancelable: true }));
    await settle();

    expect(focus).not.toHaveBeenCalled();
  });

  it('opening another popup closes the first one without moving focus to its opener', async () => {
    const { opener, focus, help, about } = setup();
    showPopup('menu-help', opener);
    await settle();
    focus.mockClear();

    showPopup('menu-about', document.getElementById('footer-about') as HTMLElement);
    await settle();

    expect(help.open).toBe(false);
    expect(about.open).toBe(true);
    expect(focus).not.toHaveBeenCalled();
  });
});

describe('a `close` event that is queued, as in Chrome (M3 re-check item 9)', () => {
  beforeAll(() => installDialogPolyfill({ queuedClose: true }));
  afterAll(() => installDialogPolyfill());

  it("a popup opened again before the first opening's `close` arrives still closes with its button", async () => {
    const { opener, help } = setup();
    showPopup('menu-help', opener);
    await settle();
    help.close(); // the browser closes it (a second Esc); its `close` event is queued
    showPopup('menu-help', opener); // reopened in the same task
    deliverQueuedCloseEvents(); // the stale event arrives now
    await settle();
    expect(help.open).toBe(true);

    closeButton(help).click();
    await settle();
    expect(help.open).toBe(false);
  });

  it('a `close` of the current opening is still handled: focus goes back to the opener', async () => {
    const { opener, focus, help } = setup();
    showPopup('menu-help', opener);
    await settle();
    focus.mockClear();
    help.close();
    deliverQueuedCloseEvents();
    expect(focus).toHaveBeenCalledTimes(1);
  });
});
