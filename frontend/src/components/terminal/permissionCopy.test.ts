import { describe, expect, it } from 'vitest';
import { labelledPermissionCopy, permissionCopy, tildePath, waitLine } from './permissionCopy';

const request = (title: string, detail?: string) => ({ requestId: 1, title, detail, options: [] });
const tool = (input: Record<string, unknown>) => ({ id: 'tc-1', title: 'Bash', status: 'pending', kind: 'execute', inputJson: JSON.stringify(input) });

describe('permissionCopy', () => {
  it('leads with the purpose, then the command and the folder it runs in', () => {
    const copy = permissionCopy(request('npm install zod -w shared'),
      tool({ command: 'npm install zod -w shared', __tool_use_purpose: 'Install zod in shared/' }), '/local/home/me/src/Michi');
    expect(copy).toEqual({ headline: 'Install zod in shared/', detail: '$ npm install zod -w shared\n  in ~/src/Michi' });
  });

  it('takes a shell tool’s own description when there is no purpose', () => {
    expect(permissionCopy(request('git push origin dev'), tool({ command: 'git push origin dev', description: 'Push the fix' }), undefined))
      .toEqual({ headline: 'Push the fix', detail: '$ git push origin dev' });
  });

  it('keeps the request’s own title and detail when nothing says what the call is for', () => {
    expect(permissionCopy(request('Write src/a.ts', 'src/a.ts'), undefined, '/Users/me/p')).toEqual({ headline: 'Write src/a.ts', detail: 'src/a.ts' });
    expect(permissionCopy(request('shell'), undefined, undefined)).toEqual({ headline: 'shell', detail: undefined });
  });

  it('shows the command once', () => {
    const copy = permissionCopy(request('Run tests', 'npm test'), tool({ command: 'npm test', __tool_use_purpose: 'Run the tests' }), undefined);
    expect(copy).toEqual({ headline: 'Run the tests', detail: '$ npm test' });
  });

  it('shows the command once when the runtime labels it, as every runtime’s request does', () => {
    // permissionRequestEvent's detail on Claude, Codex and Kiro alike, for the call the request names by toolCallId.
    expect(permissionCopy(request('Approve bash?', 'Command: echo hello'), tool({ command: 'echo hello' }), '/home/me/p'))
      .toEqual({ headline: 'Approve bash?', detail: '$ echo hello\n  in ~/p' });
    expect(permissionCopy(request('Approve bash?', 'Description: Run the tests\nCommand: npm test'),
      tool({ command: 'npm test', description: 'Run the tests' }), undefined)).toEqual({ headline: 'Run the tests', detail: '$ npm test' });
    // A forced ask's reason stays.
    expect(permissionCopy(request('Approve bash?', 'Michi asks before a push.\n\nCommand: git push'), tool({ command: 'git push' }), undefined))
      .toEqual({ headline: 'Approve bash?', detail: '$ git push\nMichi asks before a push.' });
  });
});

describe('labelledPermissionCopy', () => {
  it('leads with the purpose the detail names, and keeps every line of the command', () => {
    expect(labelledPermissionCopy({ title: 'Approve bash?', detail: 'Description: Run the tests\nCommand: npm test && \\\nnpm run lint' }))
      .toEqual({ headline: 'Run the tests', detail: '$ npm test && \\\nnpm run lint' });
  });

  it('keeps the title while the detail does not say what runs', () => {
    expect(labelledPermissionCopy({ title: 'npm test', detail: 'Description: Run the tests' })).toEqual({ headline: 'npm test', detail: 'Description: Run the tests' });
    expect(labelledPermissionCopy({ title: 'Read beta.txt', detail: 'fs_read beta.txt' })).toEqual({ headline: 'Read beta.txt', detail: 'fs_read beta.txt' });
  });
});

describe('waitLine', () => {
  const approval = (text: string, detail?: string) => ({ kind: 'approval' as const, text, detail });

  it('is a question’s first line', () => {
    expect(waitLine({ kind: 'question', text: ' Which copy  wins?\nThe local one is newer.' }, undefined)).toBe('Which copy wins?');
  });

  it('names what an approval is for, never "Approve bash?" while the request says more', () => {
    expect(waitLine(approval('Approve bash?', 'Command: git push'), tool({ command: 'git push', __tool_use_purpose: 'Push the fix' }))).toBe('Push the fix');
    // The request's own detail, with no tool call to read (permissionDetail).
    expect(waitLine(approval('Approve bash?', 'Description: Prune old worktrees\nCommand: git worktree prune'), undefined)).toBe('Prune old worktrees');
    expect(waitLine(approval('Approve bash?', 'Michi asks before a push.\n\nCommand: git push origin dev'), undefined)).toBe('Run git push origin dev');
    expect(waitLine(approval('Approve edit?', 'File: /home/me/src/chat.ts\nEdits: 2'), undefined)).toBe('Change chat.ts');
    expect(waitLine(approval('Approve the plan?', 'Plan: 1. Read it'), undefined)).toBe('Approve the plan?');
  });
});

describe('tildePath', () => {
  it('writes a home folder as ~', () => {
    expect(tildePath('/Users/me/code')).toBe('~/code');
    expect(tildePath('/home/me')).toBe('~');
    expect(tildePath('/opt/app')).toBe('/opt/app');
  });
});
