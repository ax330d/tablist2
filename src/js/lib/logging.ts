/**
 * The one place that writes to the console: `logError` and `logInfo` (`no-console` is on everywhere else).
 * `DEBUG` is `false` in every commit.
 */
export const DEBUG = false;

/** Logs an error to the console with a consistent prefix. */
export const logError = (type: string, message: string, error?: unknown): void => {
  console.error(`[${type}] ${message}`, error);
};

export const logInfo = (type: string, message: string, info?: unknown): void => {
  console.log(`[${type}] ${message}`, info);
};

export function assertElement<T>(value: T | null | undefined, message: string): asserts value is T {
  if (!value) {
    throw new Error(`[DragDropManager] ${message}`);
  }
}
