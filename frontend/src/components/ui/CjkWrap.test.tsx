import { render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CjkWrap, cjkWrapRuns } from './CjkWrap';

afterEach(() => { vi.unstubAllGlobals(); });

describe('cjkWrapRuns', () => {
  it('cuts Chinese between words, never inside one', () => {
    const runs = cjkWrapRuns('把样式冲突合并到开发分支');
    expect(runs?.join('')).toBe('把样式冲突合并到开发分支');
    expect(runs).toContain('开发');
    expect(runs).toContain('分支');
    expect(runs).not.toContain('支');
  });

  it('cuts mixed Chinese and English at the script change, and keeps punctuation and spaces on their word', () => {
    const text = '用React写dev分支的测试，然后 commit (v2)。';
    const runs = cjkWrapRuns(text)!;
    expect(runs.join('')).toBe(text);
    expect(runs).toEqual(expect.arrayContaining(['React', 'dev']));
    // No run starts with closing punctuation or a space, and none ends with opening punctuation.
    for (const run of runs.slice(1)) expect(run).not.toMatch(/^[，。)\s]/);
    for (const run of runs) expect(run).not.toMatch(/\($/);
    // Between two English words the space already breaks: no cut is added there.
    expect(runs.some((run) => run.includes('然后 commit (v2)。'))).toBe(true);
  });

  it('leaves text without CJK alone', () => {
    expect(cjkWrapRuns('Merge the styling conflict into dev')).toBeNull();
    expect(cjkWrapRuns('')).toBeNull();
  });

  it('leaves the text alone where Intl.Segmenter is missing', () => {
    vi.stubGlobal('Intl', { ...Intl, Segmenter: undefined });
    expect(cjkWrapRuns('把样式冲突合并到开发分支')).toBeNull();
  });
});

describe('CjkWrap', () => {
  it('puts a break opportunity between words and adds no character', () => {
    const text = '检查前端界面里的每个应用图标 in React';
    const { container } = render(<p><CjkWrap text={text} /></p>);
    const span = container.querySelector('span.cjk-wrap')!;
    expect(span).toBeTruthy();
    expect(span.querySelectorAll('wbr').length).toBe(cjkWrapRuns(text)!.length - 1);
    expect(span.querySelectorAll('wbr').length).toBeGreaterThan(0);
    expect(container.textContent).toBe(text);
  });

  it('renders English as plain text', () => {
    const { container } = render(<p><CjkWrap text="Check every app icon" /></p>);
    expect(container.innerHTML).toBe('<p>Check every app icon</p>');
  });

  it('renders plain text where Intl.Segmenter is missing', () => {
    vi.stubGlobal('Intl', { ...Intl, Segmenter: undefined });
    const { container } = render(<p><CjkWrap text="把样式冲突合并到开发分支" /></p>);
    expect(container.innerHTML).toBe('<p>把样式冲突合并到开发分支</p>');
  });
});
