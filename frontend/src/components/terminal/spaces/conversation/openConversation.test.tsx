import { render } from '@testing-library/react';
import { vi } from 'vitest';
import UserInputBanner from '../../UserInputBanner';
import { focusPendingRequest } from './openConversation';

vi.mock('../../../../state/prefs', () => ({
  usePrefs: () => ({ prefs: { reduceMotion: false } }),
}));

describe('focusPendingRequest', () => {
  it('puts the cursor on a question\'s first option, not on its context\'s Show all', () => {
    // A long context folds under the ask, so its Show all comes before the options.
    const question = '合并前发现 dev 上多了 3 个提交，其中 `8f9d4bd95` 也改了 `icons.tsx` 和 `UserInputBanner.css`，直接 cherry-pick 会在样式上冲突。我倾向先 rebase 到最新 dev，再跑一次 frontend typecheck，但这会多花大约 4 分钟。要先 rebase 还是直接合并？';
    const { getByRole } = render(
      <div data-node-id="n1">
        <UserInputBanner
          userInput={{ requestId: 1, answers: [], questions: [{ question, header: '合并方式', options: [{ label: '先 rebase' }, { label: '直接合并' }], multiSelect: false }] }}
          onSubmit={() => {}}
          onSkip={() => {}}
        />
      </div>,
    );
    expect(getByRole('button', { name: 'Show all' })).toBeTruthy();
    const stop = focusPendingRequest('n1', 'question');
    stop();
    expect(document.activeElement).toBe(getByRole('radio', { name: '先 rebase' }));
  });

  it('puts it in Other when a question has no options', () => {
    const { getByPlaceholderText } = render(
      <div data-node-id="n2">
        <UserInputBanner
          userInput={{ requestId: 2, answers: [], questions: [{ question: 'Inspect:\n```text\nheight: 320\n```', options: [], multiSelect: false }] }}
          onSubmit={() => {}}
          onSkip={() => {}}
        />
      </div>,
    );
    focusPendingRequest('n2', 'question')();
    expect(document.activeElement).toBe(getByPlaceholderText('Other — type your own…'));
  });
});
