import { isSemverAtLeast } from './version-utils.mjs';

// Minimum inspected CLI releases; newer SemVer builds remain forward-compatible under strict protocol/history checks.
export const MIN_DSH_VERSION = '0.2.1-rc.5';
export const MIN_DSH_NATIVE_HANDOFF_VERSION = '0.2.2-alpha.2';
export const MIN_DSH_TEAM_OFFICE_BLOCK_VERSION = '0.2.2-rc.5';
export const MIN_DSH_DOCUMENT_RUNTIME_BLOCK_VERSION = '0.3.0-rc.2';
export const DSH_VERSIONS = Object.freeze(['0.2.1-rc.5', '0.2.2-alpha.2', '0.2.2-rc.5', '0.3.0-rc.2']);
export const isSupportedDshVersion = version => isSemverAtLeast(version, MIN_DSH_VERSION);
// Public jobs/collector and preview ownership contracts inspected for releases >= 0.2.2-alpha.2.
export const supportsDshNativeHandoff = version => isSemverAtLeast(version, MIN_DSH_NATIVE_HANDOFF_VERSION);
export const blocksDshTeamAndOfficeTools = version => isSemverAtLeast(version, MIN_DSH_TEAM_OFFICE_BLOCK_VERSION);
export const blocksDshDocumentAndRuntimeTools = version => isSemverAtLeast(version, MIN_DSH_DOCUMENT_RUNTIME_BLOCK_VERSION);
