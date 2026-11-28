/**
 * Profile bundle (.michi-profile): one person's settings, memory, skills,
 * delegation, scheduled jobs and Companion settings, encrypted with a
 * passphrase, to carry a setup to another Michi. Conversations, credentials,
 * permission grants and machine state (connections, paths, sessions) are not
 * in it. backend/src/services/profileBundle/ writes and reads it.
 */

export const PROFILE_BUNDLE_FORMAT = 'michi-profile';
export const PROFILE_BUNDLE_VERSION = 1;
export const PROFILE_BUNDLE_EXTENSION = '.michi-profile';
export const PROFILE_PASSPHRASE_MIN_LENGTH = 8;
/** The largest bundle file a Michi reads, beside the JSON body limit. */
export const PROFILE_BUNDLE_MAX_BYTES = 40 * 1024 * 1024;

/** In the order the import preview lists them. */
export const PROFILE_SECTION_IDS = [
  'prefs', 'agent', 'memory', 'skills', 'delegation', 'instructions', 'scheduledJobs', 'companion',
] as const;
export type ProfileSectionId = (typeof PROFILE_SECTION_IDS)[number];

export function isProfileSectionId(value: unknown): value is ProfileSectionId {
  return typeof value === 'string' && (PROFILE_SECTION_IDS as readonly string[]).includes(value);
}

/**
 * The file. Only `data` is secret: it is AES-256-GCM over the gzipped JSON
 * payload, under a key scrypt derives from the passphrase; every other field
 * is authenticated with it (additional data), so none can be changed.
 */
export interface ProfileBundleEnvelope {
  format: typeof PROFILE_BUNDLE_FORMAT;
  version: typeof PROFILE_BUNDLE_VERSION;
  createdAt: number;
  kdf: { name: 'scrypt'; logN: number; r: number; p: number; salt: string };
  cipher: { name: 'aes-256-gcm'; iv: string; tag: string };
  data: string;
}

/** Why a section skips some of its items, or what the import does to them. */
export type ProfileNoteCode =
  /** Scheduled jobs arrive paused. */
  | 'jobs_paused'
  /** Workspaces created to hold what belongs to them (empty, no conversations). */
  | 'workspaces_created'
  /** Library skills with the same name and other content here: this Michi's are kept. */
  | 'skills_kept'
  /** Items whose workspace is not in the bundle. */
  | 'workspace_missing'
  /** This Michi keeps no such setting (cloud mode, no skill library). */
  | 'unavailable'
  /** Items this Michi cannot read (an invalid policy, a bad skill file). */
  | 'invalid';

export interface ProfileNote {
  code: ProfileNoteCode;
  count: number;
  /** A few names to show, when the items have names. */
  names?: string[];
}

export interface ProfileSectionPlan {
  id: ProfileSectionId;
  /** Items in the bundle. */
  total: number;
  add: number;
  update: number;
  same: number;
  skip: number;
  notes: ProfileNote[];
}

export interface ProfileBundlePreview {
  exportedAt: number;
  sourceVersion: string | null;
  /** Sections the bundle carries. */
  sections: ProfileSectionPlan[];
}

export interface ProfileImportResult {
  sections: ProfileSectionPlan[];
  /** Sections that failed after others were written, with why. */
  failed: Array<{ id: ProfileSectionId; error: string }>;
  /** Whether a reload shows the change (prefs, workspaces, memory). */
  reload: boolean;
}

export type ProfileBundleErrorCode =
  | 'invalid_file'
  | 'unsupported_version'
  | 'wrong_passphrase'
  | 'weak_passphrase'
  /** The export is larger than a Michi reads (PROFILE_BUNDLE_MAX_BYTES). */
  | 'too_large';

export interface ProfileBundleErrorResponse {
  error: ProfileBundleErrorCode;
  message: string;
}
