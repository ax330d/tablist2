/**
 * Jest global setup of the browser tests: gives the run an id, which is part of the name of every temporary Chrome
 * profile it makes, so that `globalTeardown.ts` can tell this run's leftovers from another run's live profiles, and
 * installs the clean-up for an interrupt (see interrupt.ts). Does nothing else.
 */
import { randomUUID } from 'node:crypto';
import { cleanUpOnInterrupt } from './interrupt';
import { RUN_ID_VARIABLE } from './profiles';

export default function globalSetup(): void {
  // The test processes Jest starts after this inherit the environment, and global teardown runs in this process.
  // https://jestjs.io/docs/configuration#globalsetup-string
  process.env[RUN_ID_VARIABLE] = randomUUID().slice(0, 8);
  cleanUpOnInterrupt();
}
