/** Latest result lines for the requested conversations; unavailable ids are absent. */
export interface ThreadLinesResponse {
  lines: Record<string, string>;
}
