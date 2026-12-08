/**
 * The temporary Chrome profile folders of the browser tests: their name and where to find the ones that exist.
 * Does not create or remove them (see session.ts and globalTeardown.ts).
 */
import { readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';

/** Every session's `--user-data-dir` is `<os.tmpdir()>/<PROFILE_PREFIX><random>`. */
export const PROFILE_PREFIX = 'tablist-browser-test-';

/** The profile folders in `os.tmpdir()` now. */
export async function listProfiles(): Promise<string[]> {
  return (await readdir(tmpdir())).filter((name) => name.startsWith(PROFILE_PREFIX));
}
