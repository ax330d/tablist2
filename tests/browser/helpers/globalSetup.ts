/**
 * Jest global setup of the browser tests: remembers which temporary Chrome profiles exist before the run, so that
 * `globalTeardown.ts` can tell the ones this run left behind. Does nothing else.
 */
import { listProfiles } from './profiles';

export default async function globalSetup(): Promise<void> {
  // Global setup and teardown run in the same process; this is how Jest documents handing a value from one to the other.
  // https://jestjs.io/docs/configuration#globalsetup-string
  (globalThis as { __profilesBeforeRun?: string[] }).__profilesBeforeRun = await listProfiles();
}
