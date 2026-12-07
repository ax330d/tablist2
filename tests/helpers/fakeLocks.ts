/**
 * A stand-in for `navigator.locks` (Web Locks API), which jsdom does not have. It models what the code under test
 * relies on: a lock name is held by one callback at a time, requests for a name are granted in the order they were
 * made, the lock is released when the callback settles (also when it throws), and `request` settles with the
 * callback's result. https://developer.mozilla.org/en-US/docs/Web/API/LockManager/request and
 * https://w3c.github.io/web-locks/#algorithm-request-lock
 * It does NOT model: shared mode, `ifAvailable`, `steal`, `signal`, or locks across real pages. Several "pages" of a
 * test (managers in one jsdom) share the one fake, which is what makes them contend as pages of one origin do.
 */

/** Installs the fake on `navigator.locks`; each call starts with no lock held. Returns the names granted, in order. */
export function installFakeLocks(): string[] {
  const tails = new Map<string, Promise<unknown>>();
  const granted: string[] = [];
  const request = (name: string, callback: (lock: unknown) => unknown): Promise<unknown> => {
    const previous = tails.get(name) ?? Promise.resolve();
    const result = previous.then(() => {
      granted.push(name);
      return callback({ name, mode: 'exclusive' });
    });
    // The next request waits for this one to settle, whether it resolved or rejected.
    tails.set(
      name,
      result.then(
        () => undefined,
        () => undefined,
      ),
    );
    return result;
  };
  Object.defineProperty(navigator, 'locks', { value: { request }, configurable: true, writable: true });
  return granted;
}
