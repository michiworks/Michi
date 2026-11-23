import { describe, expect, it } from 'vitest';
import { cachedHighlight, createCodePlugin, highlightInSlices, type CodeHighlighterPlugin } from './shikiCodePlugin';

type Result = NonNullable<ReturnType<CodeHighlighterPlugin['highlight']>>;

function highlighted(plugin: CodeHighlighterPlugin, code: string, language = 'text'): Promise<Result> {
  return new Promise((resolve) => {
    const cached = plugin.highlight({ code, language, themes: ['github-light', 'github-dark'] }, resolve);
    if (cached) resolve(cached);
  });
}
const textOf = (result: Result) => result.tokens.map((line) => line.map((token) => token.content).join('')).join('\n');

describe('createCodePlugin', () => {
  it('gives two blocks that share their length, start and end but differ in between their own tokens', async () => {
    const plugin = createCodePlugin();
    const edge = 'x'.repeat(120);
    const first = await highlighted(plugin, `${edge}\nvalue15 = 10\n${edge}`);
    const second = await highlighted(plugin, `${edge}\nvalue15 = 20\n${edge}`);
    expect(textOf(first)).toContain('value15 = 10');
    expect(textOf(second)).toContain('value15 = 20');
  });
});

describe('highlightInSlices', () => {
  it('colours a file the way one pass does, a comment across slices included, and keeps the result', async () => {
    const lines = Array.from({ length: 60 }, (_, index) => `const value${index} = ${index};`);
    lines.splice(20, 0, '/* opens before a slice ends', ...Array.from({ length: 8 }, () => ' * const notCode = 1;'), ' */');
    const code = lines.join('\n');
    const sliced = await new Promise<Result['tokens']>((resolve) => {
      const all: Result['tokens'] = [];
      highlightInSlices(code, 'ts', ['github-light', 'github-dark'], (run) => {
        all.push(...run);
        if (all.length === lines.length) resolve(all);
      });
    });
    const styles = (tokens: Result['tokens']) => tokens.map(line => line.map(token => [token.content, token.htmlStyle]));
    const whole = await highlighted(createCodePlugin(), code, 'ts');
    expect(styles(sliced)).toEqual(styles(whole.tokens));
    expect(cachedHighlight(code, 'ts', ['github-light', 'github-dark'])?.tokens).toEqual(sliced);
  });
});
