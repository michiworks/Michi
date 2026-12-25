export type BotErrorCode = 'not_found' | 'forbidden' | 'conflict' | 'invalid' | 'layer' | 'unavailable';

/** HTTP: not_found 404, forbidden 403, conflict 409, invalid/layer 400, unavailable 503. Tools return the message. */
export class BotError extends Error {
  constructor(readonly code: BotErrorCode, message: string) {
    super(message);
    this.name = 'BotError';
  }
}
