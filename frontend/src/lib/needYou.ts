/**
 * The words after a count of what waits on the person: "1 needs you",
 * "2 need you", "1 more needs you". One place for the verb, so no label says
 * "1 need you".
 */
export function needYou(count: number): string {
  return count === 1 ? 'needs you' : 'need you';
}
