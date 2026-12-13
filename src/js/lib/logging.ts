/**
 * The one place that writes to the console: `logError` and `logInfo` (`no-console` is on everywhere else).
 * `DEBUG` is `false` in every commit.
 */
export const DEBUG = false;

/** Logs an error to the console with a consistent prefix. */
export const logError = (type: string, message: string, error?: unknown): void => {
  console.error(`[${type}] ${message}`, error);
};

/** Logs an informational message to the console with a consistent prefix. */
export const logInfo = (type: string, message: string, info?: unknown): void => {
  console.log(`[${type}] ${message}`, info);
};
