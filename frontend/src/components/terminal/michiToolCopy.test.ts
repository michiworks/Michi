import { describe, expect, it } from 'vitest';
import { WORK_TOOL } from 'michi-shared';
import { michiToolName, michiToolPhrase } from './michiToolCopy';

describe('Bot tool copy', () => {
  it.each(Object.values(WORK_TOOL))('%s has a human verb and object in every runtime spelling', name => {
    expect(michiToolName(name)).toBe(name);
    expect(michiToolName(`mcp____michi_internal____${name}`)).toBe(name);
    expect(michiToolPhrase(name, null)).toMatchObject({
      verb: expect.any(String), object: expect.any(String),
    });
    expect(michiToolPhrase(name, null)?.object).not.toContain('_');
  });

  it('names tasks and steps without displaying row identifiers', () => {
    expect(michiToolPhrase('open_task', { title: 'Keyboard', task_id: 'row-id' }))
      .toMatchObject({ verb: 'open', object: 'task “Keyboard”' });
    expect(michiToolPhrase('task_step', { id: 's-row-id' })?.object).not.toContain('row-id');
    expect(michiToolPhrase('say_to_task', { task: 'w-row-id' })?.object).not.toContain('row-id');
  });
});
