/** Jest setup file: every test starts with a light system colour scheme and a fake `window.matchMedia`. */
import { installFakeMatchMedia } from './fakeMatchMedia';

installFakeMatchMedia();
beforeEach(() => installFakeMatchMedia());
