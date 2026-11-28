import { describe, expect, it } from 'vitest';
import { CONTENT_LANG_HEAD, contentLang } from './contentLang';

describe('contentLang', () => {
  it.each([
    ['直接写入骨架，角色次序不变；误差在 1% 以内。', 'zh'],
    ['写个说明', 'zh'],
    ['詹姆斯・邦德', 'zh'],
    ['我昨天买了一个ポケモン的玩具，很好玩。', 'zh'],
    ['韩语里“사랑”的意思是爱。', 'zh'],
    ['使用 React 和 TypeScript 写一个组件', 'zh'],
    ['これは説明です。', 'ja'],
    ['東京都庁の設計', 'ja'],
    ['データベース設計', 'ja'],
    ['대한민국 헌법 제1조', 'ko'],
    ['大韓民國 헌법은 국민의 권리를 보장한다', 'ko'],
    ['@张伟请帮我看一下这个改动是否正确，谢谢', 'zh'],
    ['設計書@田中さんに送ってください', 'ja'],
    ['@田中さん、この設計書を確認してください', 'ja'],
    ['仕様書https://example.com/specを確認してください', 'ja'],
  ])('reads %s as %s', (text, lang) => {
    expect(contentLang(text)).toBe(lang);
  });

  it.each([
    ['', 'empty text'],
    ['Plain English with no CJK at all.', 'English'],
    ['Ask 张伟 about the deploy plan', 'a Chinese name in English'],
    ['Run this:\n\n```ts\n// 中文注释，说明这段代码\nconst a = 1;\n```\n\nThen check it.', 'Chinese in a fence'],
    ['Call `获取用户列表接口` from the client.', 'Chinese in inline code'],
    ['Here is the start:\n\n```\n// 还没写完的代码块里有中文', 'Chinese in an open fence'],
  ])('leaves %j untagged (%s)', (text) => {
    expect(contentLang(text)).toBeUndefined();
  });

  it('counts the prose of a Chinese reply, not its code and links', () => {
    const code = Array.from({ length: 40 }, (_, i) => `export function handler${i}(request, response) { return response.send(request.body); }`).join('\n');
    const text = `见 https://example.com/some/long/path/with/many/english/words 和 [文档](https://docs.example.com/guide/getting/started)。\n\n\`\`\`ts\n${code}\n\`\`\``;
    expect(contentLang(text)).toBe('zh');
  });

  it('decides on a sample that English prose fills within a streaming reply\'s head', () => {
    const english = 'Read the file first, then change the test that covers it.\n'.repeat(100);
    expect(english.length).toBeLessThan(CONTENT_LANG_HEAD);
    expect(contentLang(`${english}${'我们先读一下这个文件的结构。\n'.repeat(300)}`)).toBeUndefined();
  });

  it('skips @mentions, the spaces in their labels included, and markup, which would add Latin words', () => {
    expect(contentLang('看看 @Fix flaky e2e test for chat stream', ['Fix flaky e2e test for chat stream'])).toBe('zh');
    expect(contentLang('对比 @Login redirect fix for SSO users 和 @Session refresh token handling', ['Login redirect fix for SSO users', 'Session refresh token handling'])).toBe('zh');
    const chip = (label: string, id: string) =>
      `<span class="mention-chip" data-mention="${label}" data-mention-kind="node" data-node-id="${id}">@${label}</span>`;
    expect(contentLang(`对比 ${chip('Login redirect fix', 'node-login-redirect')} 和 ${chip('Session refresh', 'node-session')}`)).toBe('zh');
    expect(contentLang('对比 @login-redirect-fix-v2-notes 和 @session-refresh-notes')).toBe('zh');
  });
});
