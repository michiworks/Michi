/**
 * Why a review read failed, with the HTTP status its route answers and a message safe to show (never
 * tool output or file content). What review service, review provider or git could not do is 424 (Failed Dependency),
 * told apart by `code`, not a 5xx: the renderer reads a 502/503 as this backend being unreachable.
 */

export type ReviewErrorCode = 'invalid_request' | 'not_found' | 'auth_expired' | 'unavailable' | 'upstream_error';

const STATUS: Readonly<Record<ReviewErrorCode, number>> = {
  invalid_request: 400,
  not_found: 404,
  auth_expired: 424,
  unavailable: 424,
  upstream_error: 424,
};

export class ReviewError extends Error {
  readonly status: number;

  constructor(readonly code: ReviewErrorCode, message: string) {
    super(message);
    this.name = 'ReviewError';
    this.status = STATUS[code];
  }
}
