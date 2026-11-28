import { describe, expect, it } from 'vitest';
import { modelMarkFor } from './modelMark';

describe('modelMarkFor', () => {
  it("gives Kiro and Kiro Crew Kiro's mark whatever model they run", () => {
    expect(modelMarkFor('kiro', undefined, 'claude-opus-5-5', 'Opus 5.5')).toBe('kiro');
    expect(modelMarkFor('crew', undefined, 'auto')).toBe('kiro');
    expect(modelMarkFor('kiro', undefined, undefined)).toBe('kiro');
  });

  it('reads the family from the model id or label before the provider and runtime', () => {
    expect(modelMarkFor('claude', undefined, 'us.anthropic.claude-sonnet-5-5-v1:0')).toBe('claude');
    expect(modelMarkFor('claude', undefined, 'opus')).toBe('claude');
    expect(modelMarkFor('codex', undefined, 'gpt-6.1-sol')).toBe('openai');
    expect(modelMarkFor('antigravity', undefined, 'claude-sonnet-5-5')).toBe('claude');
    expect(modelMarkFor('pi', 'openrouter', 'openai/gpt-oss-120b')).toBe('openai');
    expect(modelMarkFor('pi', 'groq', 'o3-mini')).toBe('openai');
    expect(modelMarkFor('pi', 'openrouter', 'google/gemini-4-argon')).toBe('gemini');
    expect(modelMarkFor('custom', undefined, 'default', 'Claude Opus 5.5')).toBe('claude');
  });

  it("falls back to the provider, then the runtime's own models, then the chip", () => {
    expect(modelMarkFor('pi', 'anthropic', 'some-new-model')).toBe('claude');
    expect(modelMarkFor('pi', 'google', undefined)).toBe('gemini');
    expect(modelMarkFor('codex', undefined, undefined)).toBe('openai');
    expect(modelMarkFor('antigravity', undefined, 'default')).toBe('gemini');
    expect(modelMarkFor('pi', 'deepseek', 'deepseek-coder')).toBe('chip');
    expect(modelMarkFor('pi', 'mistral', 'mistral-large')).toBe('chip');
    expect(modelMarkFor('custom', undefined, 'Default model')).toBe('chip');
    expect(modelMarkFor('someday', undefined, undefined)).toBe('chip');
  });
});
