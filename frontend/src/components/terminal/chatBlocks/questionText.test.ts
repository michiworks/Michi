import { areShortOptions, askOf, optionParts, optionView, recommendedOf, sentencesOf } from './questionText';

describe('recommendedOf', () => {
  it('takes the mark off in any case and parenthesis width', () => {
    expect(recommendedOf('Rebase first (Recommended)')).toEqual({ label: 'Rebase first', recommended: true });
    expect(recommendedOf('Rebase first (recommended)')).toEqual({ label: 'Rebase first', recommended: true });
    expect(recommendedOf('先 rebase（推荐）')).toEqual({ label: '先 rebase', recommended: true });
  });

  it('never leaves a label empty, and leaves a mark mid-label alone', () => {
    expect(recommendedOf('(Recommended)')).toEqual({ label: '(Recommended)', recommended: false });
    expect(recommendedOf('The (recommended) one first')).toEqual({ label: 'The (recommended) one first', recommended: false });
  });
});

describe('sentencesOf', () => {
  it('keeps every character', () => {
    const text = 'Use `timeout ?? 30` here. Really?! 好吗？';
    expect(sentencesOf(text).join('')).toBe(text);
  });

  it('does not end a sentence inside code, a URL, quotes or brackets', () => {
    expect(sentencesOf('See https://x.dev/r?tab=diff. Merge it?')).toEqual(['See https://x.dev/r?tab=diff.', ' Merge it?']);
    expect(sentencesOf('Change `a?.b` first. OK?')).toEqual(['Change `a?.b` first.', ' OK?']);
    expect(sentencesOf('他问「能不能等他们先合？」我觉得可以。要等吗？')).toEqual(['他问「能不能等他们先合？」我觉得可以。', '要等吗？']);
  });
});

describe('askOf', () => {
  it('takes the last question as the ask, wherever it sits', () => {
    expect(askOf('合并前发现 dev 上多了 3 个提交，直接 cherry-pick 会冲突。也可以直接合并、手动解决冲突，之后只跑 typecheck。要先 rebase 还是直接合并？'))
      .toEqual({ ask: '要先 rebase 还是直接合并？', context: '合并前发现 dev 上多了 3 个提交，直接 cherry-pick 会冲突。也可以直接合并、手动解决冲突，之后只跑 typecheck。' });
    expect(askOf('这次 Hackathon 想做哪些方向？我把 Slack 频道里讨论最多的几个整理出来了，可以多选，选完我按你选的写提案。'))
      ?.toMatchObject({ ask: '这次 Hackathon 想做哪些方向？' });
  });

  it('splits English on periods and keeps a URL whole', () => {
    expect(askOf('The e2e test fails one run in twenty. The log is at https://ci.example/run?id=42&tab=log. Which should I do?'))
      ?.toMatchObject({ ask: 'Which should I do?', context: 'The e2e test fails one run in twenty. The log is at https://ci.example/run?id=42&tab=log.' });
  });

  it('declines a short question, one sentence, or no question at all', () => {
    expect(askOf('哪天出发？')).toBeNull();
    expect(askOf('Settings 的项目太多了，按哪种方式压缩页面比较好呢，你来挑一个我照着做就行，可以吗？')).toBeNull();
    expect(askOf('The chat-blocks e2e test fails about one run in twenty. Rerunning it in CI hides the failure. Fixing the race takes longer.')).toBeNull();
  });
});

describe('optionParts', () => {
  it('splits a name from its description', () => {
    expect(optionParts('分组折叠：每组默认只显示 3 项')).toEqual({ label: '分组折叠', description: '每组默认只显示 3 项' });
    expect(optionParts('Two columns: groups on the left')).toEqual({ label: 'Two columns', description: 'groups on the left' });
  });

  it('never splits a time, a ratio, a URL, a path or code', () => {
    for (const text of ['10:30 出发', '09:00–09:30', '16:9 宽屏', 'https://reviews.example.org/x', 'C:\\Users\\me', '`foo:bar` 配置', 'src/a.ts: the file']) {
      expect(optionParts(text)).toEqual({ label: text });
    }
  });
});

describe('optionView', () => {
  it('takes the Recommended mark off the whole option, then splits what is left', () => {
    expect(optionView('两栏布局：左侧分组导航固定（推荐）')).toEqual({ label: '两栏布局', description: '左侧分组导航固定', recommended: true });
    expect(optionView('Fix the race (recommended)')).toEqual({ label: 'Fix the race', recommended: true });
    expect(optionView('10:30–11:00')).toEqual({ label: '10:30–11:00', recommended: false });
  });
});

describe('areShortOptions', () => {
  it('holds for short labels with no description', () => {
    expect(areShortOptions([{ label: '周五' }, { label: '周六' }, { label: '09:00–09:30' }])).toBe(true);
    expect(areShortOptions([{ label: '周五', description: '人少' }])).toBe(false);
    expect(areShortOptions([{ label: '把 Slack 频道里的讨论按话题归档成 Pages' }])).toBe(false);
  });
});
