import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { normalizeAgentStatus, RUNTIME_OPTION_FIELDS } from '../src/index';

type FieldKind = (typeof RUNTIME_OPTION_FIELDS)[keyof typeof RUNTIME_OPTION_FIELDS];

// Keyed by the table's kinds: a kind the table starts using does not compile until it has values here.
const values: Record<FieldKind, { kept: unknown[]; dropped: unknown[] }> = {
  string: { kept: ['login required', ''], dropped: [1, true, null, ['x'], {}] },
  boolean: { kept: [true, false], dropped: ['true', 0, null] },
  true: { kept: [true], dropped: [false, 'true', 1, null] },
  false: { kept: [false], dropped: [true, 'false', 0, null] },
  reasoning: { kept: ['high', 'xhigh'], dropped: ['extreme', '', 1, null] },
};

function parsedOption(key: string, value: unknown): Record<string, unknown> {
  const status = normalizeAgentStatus({
    runtime: 'r', label: 'R', capabilities: { models: true }, hasRequiredKey: true,
    availableRuntimes: [{ id: 'r', label: 'R', available: true, [key]: value }],
  });
  assert.equal(status.availableRuntimes.length, 1);
  return { ...status.availableRuntimes[0] };
}

describe('runtime option fields on the wire', () => {
  for (const [key, kind] of Object.entries(RUNTIME_OPTION_FIELDS)) {
    test(`${key} keeps a ${kind} value and drops a value of another kind`, () => {
      for (const value of values[kind].kept) {
        assert.equal(parsedOption(key, value)[key], value, `${key}: ${JSON.stringify(value)} is kept`);
      }
      for (const value of [...values[kind].dropped, undefined]) {
        assert.equal(key in parsedOption(key, value), false, `${key}: ${JSON.stringify(value)} is dropped`);
      }
    });
  }
});
