/**
 * Jest global teardown of the browser tests: the run fails if it left a temporary Chrome profile in `os.tmpdir()`
 * (`Session.close` removes each one). The leftovers are removed so that they do not pile up. Looks only at folders with
 * this run's id (see profiles.ts), so it never touches a folder of another run, running now or left from before. It also
 * removes the run's folder of browser registrations (see interrupt.ts).
 */
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { removeRegistry } from './interrupt';
import { listProfiles } from './profiles';

export default async function globalTeardown(): Promise<void> {
  await removeRegistry();
  const left = await listProfiles();
  await Promise.all(left.map((name) => rm(join(tmpdir(), name), { recursive: true, force: true })));
  if (left.length > 0) {
    throw new Error(
      `The run left ${left.length} temporary Chrome profile(s) in ${tmpdir()} (now removed): ${left.join(', ')}`,
    );
  }
}
