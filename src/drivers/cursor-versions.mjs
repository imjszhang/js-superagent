import { isCalverAtLeast } from './version-utils.mjs';

// Minimum inspected CLI release; newer CalVer builds remain forward-compatible under strict stream/report checks.
export const MIN_CURSOR_AGENT_VERSION = '2026.11.05-86047df';
export const CURSOR_AGENT_VERSIONS = Object.freeze([MIN_CURSOR_AGENT_VERSION]);
export const isSupportedCursorVersion = version => isCalverAtLeast(version, MIN_CURSOR_AGENT_VERSION);
