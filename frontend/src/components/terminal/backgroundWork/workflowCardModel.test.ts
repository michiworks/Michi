import { describe, expect, it } from 'vitest';
import type { WorkflowNodeDto } from 'michi-shared';
import {
  cardLeafState,
  leafLabel,
  sharedModel,
  splitToolLine,
  waitingNodeIds,
  workflowDisplayName,
} from './workflowCardModel';

const node = (id: string, patch: Partial<WorkflowNodeDto> = {}): WorkflowNodeDto => ({ id, kind: 'agent', title: id, status: 'queued', ...patch });

describe('workflow card labels', () => {
  it('drops the phase prefix the section already states', () => {
    const phase = node('phase:0', { kind: 'phase', title: 'Investigate' });
    expect(leafLabel(node('agent:0', { title: 'investigate:sdk-cli' }), phase)).toBe('sdk-cli');
    expect(leafLabel(node('agent:1', { title: 'verify:sdk-cli' }), phase)).toBe('verify:sdk-cli');
    expect(leafLabel(node('agent:2', { title: 'investigate:' }), phase)).toBe('investigate:');
    expect(leafLabel(node('agent:3', { title: 'investigate:x' }))).toBe('investigate:x');
  });

  it('humanizes slugs and leaves written names alone', () => {
    expect(workflowDisplayName('claude-runtime-ultracode-feasibility')).toBe('Claude runtime ultracode feasibility');
    expect(workflowDisplayName('read_probe')).toBe('Read probe');
    expect(workflowDisplayName('probe')).toBe('Probe');
    expect(workflowDisplayName('Audit the sidebar')).toBe('Audit the sidebar');
  });

  it('shortens Bedrock model ids and names the model every agent shares', () => {
    expect(sharedModel([node('a', { model: 'm' }), node('b', { model: 'm' }), node('c')])).toBe('m');
    expect(sharedModel([node('a', { model: 'm' }), node('b', { model: 'n' })])).toBeUndefined();
    expect(sharedModel([node('a')])).toBeUndefined();
  });

  it('splits a now line into its tool and argument', () => {
    expect(splitToolLine('Bash cd /tmp && ls -la')).toEqual({ tool: 'Bash', arg: 'cd /tmp && ls -la' });
    expect(splitToolLine('mcp__michi__read_node abc')).toEqual({ tool: 'mcp__michi__read_node', arg: 'abc' });
    expect(splitToolLine('Grep')).toEqual({ tool: 'Grep', arg: '' });
    expect(splitToolLine('running the suite')).toEqual({ arg: 'running the suite' });
  });
});

describe('workflow card states', () => {
  it('marks an open leaf an approval names as waiting', () => {
    const waiting = waitingNodeIds({ approvals: [{ id: 'a', nodeId: 'beta', title: 'Read', options: [], requestedAt: 1 }, { id: 'b', title: 'Session', options: [], requestedAt: 1 }] });
    expect([...waiting]).toEqual(['beta']);
    expect(cardLeafState(node('beta', { status: 'running' }), waiting)).toBe('waiting');
    expect(cardLeafState(node('beta', { status: 'completed' }), waiting)).toBe('completed');
    expect(cardLeafState(node('gamma', { status: 'running' }), waiting)).toBe('running');
  });
});
