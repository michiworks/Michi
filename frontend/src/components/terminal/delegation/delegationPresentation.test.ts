import { describe, expect, it } from 'vitest';
import { ACCESS_LABEL, modelIdLabel } from './delegationPresentation';

describe('modelIdLabel', () => {
  it('drops the provider and keeps GPT joined to its version', () => {
    expect(modelIdLabel('openai.gpt-6.2-astra')).toBe('GPT-6.2 Astra');
    expect(modelIdLabel('claude-sonnet-5-5')).toBe('Claude Sonnet 5 5');
  });
});

it('labels the three delegation access tiers', () => {
  expect(ACCESS_LABEL).toEqual({ read: 'Read-only', scoped_write: 'Selected folders', write: 'Whole workspace' });
});
