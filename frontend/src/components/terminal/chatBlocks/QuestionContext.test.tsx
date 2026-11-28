import { fireEvent, render, screen } from '@testing-library/react';
import { QuestionContext } from './QuestionContext';

describe('QuestionContext', () => {
  it('reads a short context as one quiet line, with nothing to open', () => {
    const { container } = render(<QuestionContext text="我把讨论最多的几个整理出来了，可以多选。" />);
    expect(container.querySelector('.t-q-context')?.getAttribute('data-kind')).toBe('line');
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('folds a long context until it is opened, and tells its card it resized', () => {
    const onResize = vi.fn();
    const text = '合并前发现 dev 上多了 3 个提交，其中 `8f9d4bd95` 也改了 `icons.tsx` 和 `UserInputBanner.css`，直接 cherry-pick 会在样式上冲突。我倾向先 rebase 到最新 dev，再跑一次 frontend typecheck，但这会多花大约 4 分钟。';
    const { container } = render(<QuestionContext text={text} onResize={onResize} />);
    const toggle = screen.getByRole('button', { name: 'Show all' });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(container.querySelector('[data-folded]')).not.toBeNull();
    expect(container.querySelector('code')?.textContent).toBe('8f9d4bd95');
    fireEvent.click(toggle);
    expect(screen.getByRole('button', { name: 'Show less' }).getAttribute('aria-expanded')).toBe('true');
    expect(container.querySelector('[data-folded]')).toBeNull();
    expect(onResize).toHaveBeenCalled();
  });
});
