import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ToolCallState } from '../../../state/chatTypes';
import { PARSED_DETAIL_BUDGET, parseDetailObject, toolCommand, toolPath, toolRowDetail } from './toolInput';
import { toolKind } from './toolKind';

// The parse cache is module state: every test uses text no other test does.
let unique = 0;
const tag = () => `t${++unique}-${Math.random()}`;

describe('parseDetailObject', () => {
  afterEach(() => { vi.restoreAllMocks(); });

  it('reads a JSON object and nothing else', () => {
    const id = tag();
    expect(parseDetailObject(`{"id":"${id}","n":1}`)).toEqual({ id, n: 1 });
    expect(parseDetailObject(` \n {"id":"${id}"}`)).toEqual({ id });
    expect(parseDetailObject(`[{"id":"${id}"}]`)).toBeNull();
    expect(parseDetailObject(`{"id":"${id}"`)).toBeNull();
    expect(parseDetailObject(`Read ${id}`)).toBeNull();
    expect(parseDetailObject('')).toBeNull();
    expect(parseDetailObject(undefined)).toBeNull();
  });

  it('parses a text once however many times it is read', () => {
    const text = JSON.stringify({ command: `npm test ${tag()}` });
    const parse = vi.spyOn(JSON, 'parse');
    const first = parseDetailObject(text);
    for (let i = 0; i < 20; i++) expect(parseDetailObject(text)).toBe(first);
    // Also when the text is not JSON: a failed parse is remembered too.
    const broken = `{"command": "${tag()}`;
    for (let i = 0; i < 5; i++) expect(parseDetailObject(broken)).toBeNull();
    expect(parse).toHaveBeenCalledTimes(2);
  });

  it('parses each of a tool row\'s texts once across its helpers', () => {
    const tool: ToolCallState = {
      id: tag(), title: 'Bash', kind: 'execute', status: 'completed',
      inputJson: JSON.stringify({ command: `cd /repo && npm test -- ${tag()}`, description: 'Run the tests' }),
      detail: JSON.stringify({ command: `npm test ${tag()}` }),
    };
    const parse = vi.spyOn(JSON, 'parse');
    for (let i = 0; i < 3; i++) {
      toolKind(tool);
      toolRowDetail(tool);
      toolCommand(tool);
      toolPath(tool);
    }
    expect(parse.mock.calls.filter(([text]) => text === tool.inputJson || text === tool.detail)).toHaveLength(2);
  });

  it('keeps at most its budget of text, the least recently read going first', () => {
    const big = (id: string) => JSON.stringify({ id, pad: 'x'.repeat(Math.floor(PARSED_DETAIL_BUDGET * 0.4)) });
    const [a, b, c] = [big(tag()), big(tag()), big(tag())];
    parseDetailObject(a);
    parseDetailObject(b);
    parseDetailObject(a); // a is now the most recent; b goes first
    parseDetailObject(c);
    const parse = vi.spyOn(JSON, 'parse');
    parseDetailObject(a);
    parseDetailObject(c);
    expect(parse).not.toHaveBeenCalled();
    parseDetailObject(b);
    expect(parse).toHaveBeenCalledTimes(1);
  });

  it('reads text past the budget without keeping it', () => {
    const huge = JSON.stringify({ id: tag(), pad: 'x'.repeat(PARSED_DETAIL_BUDGET) });
    const parse = vi.spyOn(JSON, 'parse');
    expect(parseDetailObject(huge)).toMatchObject({ pad: expect.any(String) });
    parseDetailObject(huge);
    expect(parse).toHaveBeenCalledTimes(2);
  });
});
