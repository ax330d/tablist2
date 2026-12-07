/** Jest setup file: every test file starts with the fake `navigator.locks` (see fakeLocks.ts). */
import { installFakeLocks } from './fakeLocks';

installFakeLocks();
