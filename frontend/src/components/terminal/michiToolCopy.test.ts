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

  it('says what was done to which Bot', () => {
    expect(michiToolPhrase('edit_bot', { action: 'list' })).toMatchObject({ verb: 'list', object: 'Bots' });
    expect(michiToolPhrase('edit_bot', { action: 'update', bot: 'Travel' })).toMatchObject({ verb: 'update', object: 'Bot “Travel”' });
    expect(michiToolPhrase('edit_bot', { action: 'create' })).toMatchObject({ verb: 'create', object: 'a Bot' });
  });

  it('names tasks and steps without displaying row identifiers', () => {
    expect(michiToolPhrase('open_task', { title: 'Keyboard', task_id: 'row-id' }))
      .toMatchObject({ verb: 'open', object: 'task “Keyboard”' });
    expect(michiToolPhrase('task_step', { id: 's-row-id' })?.object).not.toContain('row-id');
    expect(michiToolPhrase('say_to_task', { task: 'w-row-id' })?.object).not.toContain('row-id');
  });
});
