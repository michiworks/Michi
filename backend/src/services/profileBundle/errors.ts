import type { ProfileBundleErrorCode } from 'michi-shared';

export class ProfileBundleError extends Error {
  constructor(readonly code: ProfileBundleErrorCode, message: string) {
    super(message);
    this.name = 'ProfileBundleError';
  }
}
