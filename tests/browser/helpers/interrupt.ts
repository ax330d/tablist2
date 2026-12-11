/**
 * What happens to a run's Chrome when the run is interrupted (Ctrl-C, `kill`). Each session registers the browser it
 * launched, by its process id and its exact profile folder (a small file in a folder of this run); the clean-up reads only
 * those files. For each registered browser it asks the process to end (SIGTERM), waits, escalates only to that process and
 * its own process group (Puppeteer starts Chrome as the leader of a group of its own), waits for it to be gone, and only
 * then removes that exact profile folder. It never looks for processes by a name or a prefix, and never removes a folder
 * it was not given.
 * Installed by `globalSetup.ts`, which runs in Jest's own process: a handler registered inside a test file would be
 * registered on the test sandbox's copy of `process`, not on the real one, and would never be called by the signal.
 * Does not close browsers in a normal run (see `Session.close`).
 * https://pptr.dev/api/puppeteer.browser.process  https://nodejs.org/api/process.html#signal-events
 * https://jestjs.io/docs/configuration#globalsetup-string
 */
import { execFile } from 'node:child_process';
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { profilePrefix, RUN_ID_VARIABLE } from './profiles';

const run = promisify(execFile);

/** A launched browser: its profile folder, and its process id (null between the start of the launch and its return). */
export interface RegisteredBrowser {
  profile: string;
  pid: number | null;
}

/** The folder of this run's registrations. Not under `profilePrefix()`: the teardown removes profile folders by that prefix. */
function registryDir(): string {
  const id = process.env[RUN_ID_VARIABLE];
  if (!id) throw new Error(`${RUN_ID_VARIABLE} is not set: the browser tests must start through globalSetup.ts`);
  return join(tmpdir(), `tablist-browser-registry-${id}`);
}

const entryFile = (profile: string): string => join(registryDir(), `${basename(profile)}.json`);

/** Records (or updates) the browser that uses `profile`. */
export async function registerBrowser(entry: RegisteredBrowser): Promise<void> {
  await mkdir(registryDir(), { recursive: true });
  await writeFile(entryFile(entry.profile), JSON.stringify(entry));
}

/** Forgets the browser of `profile`: it ended and the folder was removed. */
export async function unregisterBrowser(profile: string): Promise<void> {
  await rm(entryFile(profile), { force: true });
}

/** This run's registrations that are left (the teardown removes the folder). */
export async function removeRegistry(): Promise<void> {
  await rm(registryDir(), { recursive: true, force: true });
}

/**
 * The ids of the processes of `psOutput` (lines of `pid args`, as `ps -axo pid=,args=` prints them) that were started with
 * exactly `--user-data-dir=<profile>` as one argument. A line that only mentions the folder (a viewer quoting a command,
 * a path inside the argument of another program) is not selected. Used for a browser whose process id is not known yet.
 */
function ownedByProfile(psOutput: string, profile: string): number[] {
  return psOutput
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.split(/\s+/).slice(1).includes(`--user-data-dir=${profile}`))
    .map((line) => Number(line.split(/\s+/)[0]));
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

async function gone(pid: number, within: number): Promise<boolean> {
  for (let waited = 0; waited < within; waited += 50) {
    if (!alive(pid)) return true;
    await sleep(50);
  }
  return !alive(pid);
}

/** The command line of `pid`, or null when there is no such process. */
async function commandOf(pid: number): Promise<string | null> {
  try {
    return (await run('ps', ['-p', String(pid), '-o', 'args='])).stdout.trim();
  } catch {
    return null;
  }
}

/** Ends the process `pid` (it was registered with `profile`) and waits until it is gone; true when it is. */
async function end(pid: number, profile: string): Promise<boolean> {
  const command = await commandOf(pid);
  // A process id that is free or now belongs to another program is not ours to signal.
  if (command === null || !command.split(/\s+/).includes(`--user-data-dir=${profile}`)) return true;
  process.kill(pid, 'SIGTERM');
  if (await gone(pid, 3000)) return true;
  try {
    process.kill(-pid, 'SIGKILL'); // the group of Chrome's own processes, led by `pid`
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ESRCH') throw err;
  }
  try {
    process.kill(pid, 'SIGKILL');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ESRCH') throw err;
  }
  return gone(pid, 3000);
}

/** The registered browsers of this run and their ids; for a null id the processes started with exactly that folder. */
async function registered(): Promise<RegisteredBrowser[]> {
  const names = await readdir(registryDir()).catch(() => [] as string[]);
  return Promise.all(
    names.map(async (name) => JSON.parse(await readFile(join(registryDir(), name), 'utf8')) as RegisteredBrowser),
  );
}

/** Ends every registered browser, then removes the profile folders of the ones that ended. Errors are reported, not thrown. */
async function cleanUp(): Promise<void> {
  try {
    for (const entry of await registered()) {
      try {
        const pids =
          entry.pid !== null
            ? [entry.pid]
            : ownedByProfile(
                (await run('ps', ['-axo', 'pid=,args='], { maxBuffer: 64 * 1024 * 1024 })).stdout,
                entry.profile,
              );
        const ended = (await Promise.all(pids.map((pid) => end(pid, entry.profile)))).every(Boolean);
        // Only a folder this run made, exactly as registered, and only after its browser is gone.
        const ours = dirname(entry.profile) === tmpdir() && basename(entry.profile).startsWith(profilePrefix());
        if (ended && ours) await rm(entry.profile, { recursive: true, force: true });
        else if (!ended)
          console.error(`interrupt: ${entry.profile} is still in use by a browser that did not end; left in place`);
        if (ended) await unregisterBrowser(entry.profile);
      } catch (err) {
        console.error(`interrupt: cleaning up ${entry.profile} failed`, err);
      }
    }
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
