export type ReviewLogLevel = 'debug' | 'info' | 'warn';

/** One log line: a scope such as `mcp` or `scheduler`, a message and fields, never tool output or content. */
export type ReviewLog = (level: ReviewLogLevel, scope: string, message: string, fields?: Record<string, unknown>) => void;

export const silentReviewLog: ReviewLog = () => {};
