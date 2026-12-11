/**
 * What happens to a run's Chrome when the run is interrupted (Ctrl-C, `kill`): the Chrome processes started with this
 * run's profile folders are killed and the folders removed, so that an interrupt in the middle of a long run leaves
 * neither a browser running nor a profile in `os.tmpdir()`. Installed by `globalSetup.ts`, which runs in Jest's own
 * process: a handler registered inside a test file would be registered on the test sandbox's copy of `process`, not on
 * the real one (Jest builds that copy per test file), and would never be called by the signal.
 * https://jestjs.io/docs/configuration#globalsetup-string  https://nodejs.org/api/process.html#signal-events
 */
import { execFile } from 'node:child_process';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { listProfiles, profilePrefix } from './profiles';

const run = promisify(execFile);

/** Ids of the processes whose command line names one of this run's profile folders (`--user-data-dir=<folder>`). */
async function chromeProcessesOfThisRun(): Promise<number[]> {
  const prefix = join(tmpdir(), profilePrefix());
  const { stdout } = await run('ps', ['-axo', 'pid=,args='], { maxBuffer: 64 * 1024 * 1024 });
  return stdout
    .split('\n')
    .filter((line) => line.includes(`--user-data-dir=${prefix}`))
    .map((line) => Number(line.trim().split(/\s+/)[0]));
}

/** Kills this run's Chrome processes and removes its profile folders. Errors are reported, not thrown: the exit goes on. */
async function cleanUp(): Promise<void> {
  try {
    for (const pid of await chromeProcessesOfThisRun()) {
      try {
        process.kill(pid, 'SIGKILL');
      } catch (err) {
        // A process that is already gone is what was wanted.
        if ((err as NodeJS.ErrnoException).code !== 'ESRCH') console.error(`interrupt: could not kill ${pid}`, err);
      }
    }
    await Promise.all((await listProfiles()).map((name) => rm(join(tmpdir(), name), { recursive: true, force: true })));
  } catch (err) {
    console.error('interrupt: cleaning up Chrome after an interrupt failed', err);
  }
}

/** On SIGINT and SIGTERM: clean up, then end the process with the usual code (128 + the signal number). */
export function cleanUpOnInterrupt(): void {
  for (const [signal, code] of [
    ['SIGINT', 130],
    ['SIGTERM', 143],
  ] as const) {
    process.once(signal, () => {
      void cleanUp().finally(() => process.exit(code));
    });
  }
}
