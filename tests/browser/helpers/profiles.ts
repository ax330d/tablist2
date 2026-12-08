/**
 * The temporary Chrome profile folders of the browser tests: their name, which belong to this run, and where to find
 * them. Does not create or remove them (see session.ts and globalTeardown.ts).
 */
import { readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';

/** The environment variable that holds this run's id; `globalSetup.ts` sets it before any test file starts. */
export const RUN_ID_VARIABLE = 'TABLIST_RUN';

/**
 * Every session's `--user-data-dir` is `<os.tmpdir()>/<profilePrefix()><random>`. The run id is part of the prefix, so
 * a run only ever sees (and removes) its own folders, not those of another run on the same machine.
 */
export function profilePrefix(): string {
  const run = process.env[RUN_ID_VARIABLE];
  if (!run) throw new Error(`${RUN_ID_VARIABLE} is not set: the browser tests must start through globalSetup.ts`);
  return `tablist-browser-test-${run}-`;
}

/** This run's profile folders in `os.tmpdir()` now. */
export async function listProfiles(): Promise<string[]> {
  const prefix = profilePrefix();
  return (await readdir(tmpdir())).filter((name) => name.startsWith(prefix));
}
