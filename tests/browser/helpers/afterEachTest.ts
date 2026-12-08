/**
 * Runs after every browser test (`setupFilesAfterEnv` in jest.browser.config.js): the pages the test opened must have
 * logged nothing a clean page does not (see `Session.assertPagesClean`). A test file cannot forget it, and the last test
 * of a file is checked like the others. Does not start or stop a session.
 */
import { activeSession } from './session';

afterEach(() => {
  activeSession()?.assertPagesClean();
});
