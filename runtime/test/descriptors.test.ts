import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { slot } from 'michi-shared';
import type { RuntimeDescriptor } from '../src';
import { descriptorOf, UNKNOWN_HARNESS, UNKNOWN_RUNTIME_DESCRIPTOR } from '../src/core/descriptors';

describe('runtime descriptors', () => {
  it('returns the instance descriptor', () => {
    const descriptor: RuntimeDescriptor = { ...UNKNOWN_RUNTIME_DESCRIPTOR, harness: { ...UNKNOWN_HARNESS, steer: slot('native', 'native') } };
    assert.equal(descriptorOf({ descriptor }), descriptor);
  });

  it('falls back to the unknown descriptor for an untyped runtime without one', () => {
    assert.equal(descriptorOf({}), UNKNOWN_RUNTIME_DESCRIPTOR);
    assert.equal(descriptorOf({ descriptor: null }), UNKNOWN_RUNTIME_DESCRIPTOR);
  });
});
