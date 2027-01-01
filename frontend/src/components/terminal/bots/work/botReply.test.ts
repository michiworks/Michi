import { describe, expect, it } from 'vitest';
import type { AssistantBlock, ChatMessage, ChatNodeState, ToolCallState } from '../../../../state/chatTypes';
import { botCards, withoutProcess } from './botReply';

const answer = (id: string, rawText: string, streaming = false): AssistantBlock => ({ id, kind: 'answer', rawText, streaming });
const thinking: AssistantBlock = { id: 'think', kind: 'thinking', rawText: 'Hm' };
const call = (id: string, rawOffset = 0): AssistantBlock => ({ id: `b-${id}`, kind: 'tool', toolCallId: id, section: 'answer', rawOffset });
const ask = (rawOffset: number): AssistantBlock => ({ id: 'ask', kind: 'user-input', requestId: 1, section: 'answer', rawOffset });
const tool = (id: string, name: string, output: unknown, over: Partial<ToolCallState> = {}): ToolCallState => ({
  id, title: `mcp__michi_internal__${name}`, status: 'completed', output: JSON.stringify({ content: [{ type: 'text', text: JSON.stringify(output) }] }), ...over,
});
const home = { taskId: 'home', title: 'Home for New Year' };

const reply = (blocks: AssistantBlock[], over: Partial<ChatMessage> = {}): ChatMessage => ({ id: 'a', role: 'assistant', text: '', toolCalls: [], blocks, ...over });
const node = (messages: ChatMessage[]): ChatNodeState => ({
  nodeId: 'n', chatId: null, projectId: 'p', kind: 'chat', title: '', messages, followUps: [], status: 'idle',
}) as ChatNodeState;
const shown = (message: ChatMessage) => withoutProcess(node([message])).messages[0];
const kinds = (message: ChatMessage) => shown(message).blocks!.map((block) => (block.kind === 'answer' ? block.rawText : block.kind));

describe('botCards', () => {
  it('gives a task one card however many calls name it, and a routine its own', () => {
    const cards = botCards([
      tool('1', 'open_task', home), tool('2', 'say_to_task', home), tool('3', 'task_steps', { taskId: 'norway', title: 'Norway' }),
      tool('4', 'create_routine', { jobId: 'j1', name: 'Morning fares', schedule: { kind: 'cron', expression: '0 8 * * *' } }),
    ], 'n');
    expect(cards.map((card) => (card.kind === 'task' ? card.task.taskId : card.jobId))).toEqual(['home', 'norway', 'j1']);
  });

  it('shows the task it stopped and the routine it changed, and nothing for a change the person declined', () => {
    const cards = botCards([
      tool('1', 'stop_task', home), tool('2', 'change_routine', { jobId: 'j1', name: 'Morning fares', state: 'paused' }),
      tool('3', 'change_routine', { status: 'declined', next: 'Nothing was changed.' }),
    ], 'n');
    expect(cards.map((card) => (card.kind === 'task' ? card.task.taskId : card.jobId))).toEqual(['home', 'j1']);
  });

  it('draws nothing for a call that runs, failed or is another tool', () => {
    expect(botCards([
      tool('1', 'open_task', home, { status: 'running' }), tool('2', 'open_task', home, { status: 'failed' }),
      tool('3', 'open_task', home, { output: 'No such workspace' }), tool('4', 'task_finish', home),
    ], 'n')).toEqual([]);
  });

  it('names a task as this window does when the conversation is another machine’s: its tools only know their own ids', () => {
    const cards = botCards([tool('1', 'open_task', home)], 'remote:dev:n1');
    expect(cards.map((card) => (card.kind === 'task' ? card.task.taskId : null))).toEqual(['remote:dev:home']);
  });
});

describe('withoutProcess', () => {
  it('leaves the words of a reply, each stretch still on its own', () => {
    expect(kinds(reply([thinking, answer('1', 'Let me look.'), call('t', 12), answer('2', '\n\n'), call('u', 14), answer('3', 'Done.')])))
      .toEqual(['Let me look.', 'thinking', 'Done.']);
  });

  it('keeps a question where it stood after the text before it moved to a run of its own', () => {
    const blocks = shown(reply([answer('1', 'One.'), call('t', 4), answer('2', 'Two?'), ask(8)])).blocks!;
    expect(blocks.at(-1)).toMatchObject({ kind: 'user-input', rawOffset: 4 });
  });

  it('keeps pictures and shown blocks', () => {
    const picture = { id: 'i', kind: 'image', workspaceId: 'w', path: 'a.png', mimeType: 'image/png', size: 1 } as AssistantBlock;
    const cards = { id: 'c', kind: 'blocks', blocks: [], fallbackText: '' } as AssistantBlock;
    expect(kinds(reply([call('t'), picture, call('u'), cards]))).toEqual(['image', 'blocks']);
  });

  it('leaves a reply with nothing to say empty, for its dots, until a card says it is there', () => {
    const running = tool('t', 'open_task', home, { status: 'running' });
    expect(kinds(reply([thinking, call('t')], { streaming: true, toolCalls: [running] }))).toEqual([]);
    expect(kinds(reply([thinking, call('t')], { streaming: true, toolCalls: [tool('t', 'open_task', home)] }))).toEqual(['thinking']);
  });

  it('drops the plan, the thought and the helpers, and leaves the other messages alone', () => {
    const user: ChatMessage = { id: 'u', role: 'user', text: 'Hi', toolCalls: [] };
    const from = node([user, reply([answer('1', 'Hi')], { thought: 'x', plan: [], subagents: [] })]);
    const { messages } = withoutProcess(from);
    expect(messages[0]).toBe(user);
    expect(messages[1]).toMatchObject({ thought: undefined, plan: undefined, subagents: undefined });
    // A chunk that lands in one reply leaves the others the same objects.
    expect(withoutProcess(node([...from.messages])).messages[1]).toBe(messages[1]);
  });
});
