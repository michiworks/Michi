import { createHash } from 'node:crypto';

/**
 * Effect keys (plan §3.1 runner/effects.ts): `kind|role|hash|occurrence`.
 * The hash covers everything that changes a result (the prompt, schema and
 * options, not the label or phase), so a replay and an edited script reuse
 * a logged result exactly when they ask the same thing again. The guest
 * counts the occurrence, so the count travels inside a snapshot.
 */

/** JSON with object keys sorted, so equal requests hash equally. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonicalJson((value as Record<string, unknown>)[key])}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

/** A key's first three parts: kind|role|the request's sha256, 24 hex. */
export function effectKeyPrefix(kind: string, role: string, request: unknown): string {
  return `${kind}|${role}|${createHash('sha256').update(canonicalJson(request)).digest('hex').slice(0, 24)}`;
}
