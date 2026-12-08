/**
 * Jest global teardown of the browser tests: the run fails if it left a temporary Chrome profile in `os.tmpdir()`
 * (`Session.close` removes each one). The leftovers are removed so that they do not pile up. Does not touch folders
 * that existed before the run.
 */
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { listProfiles } from './profiles';

export default async function globalTeardown(): Promise<void> {
  const before = (globalThis as { __profilesBeforeRun?: string[] }).__profilesBeforeRun ?? [];
  const left = (await listProfiles()).filter((name) => !before.includes(name));
  await Promise.all(left.map((name) => rm(join(tmpdir(), name), { recursive: true, force: true })));
  if (left.length > 0) {
    throw new Error(
      `The run left ${left.length} temporary Chrome profile(s) in ${tmpdir()} (now removed): ${left.join(', ')}`,
    );
  }
}
