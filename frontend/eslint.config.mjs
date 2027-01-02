import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import tseslint from 'typescript-eslint';
import reactHooks from 'eslint-plugin-react-hooks';

// Michi's block renderers that started as a copy of Agent Desk's (see its README.md).
const VENDOR_BLOCKS = 'src/components/terminal/content/page/vendor-blocks';

// Inline SVG belongs in the icon library, status marks, brand logos, data drawings, art and vendored blocks.
const INLINE_SVG_FILES = [
  'src/components/terminal/icons.tsx',
  'src/components/terminal/bots/work/BotFace.tsx',
  'src/components/terminal/companion/CompanionGlyph.tsx',
  'src/components/terminal/content/ThreadStateDot.tsx',
  'src/components/terminal/content/db/TaskStatusGlyph.tsx',
  'src/components/terminal/backgroundWork/WorkflowWorkCard.tsx',
  'src/components/terminal/ContextRing.tsx',
  'src/components/terminal/pages/Map.tsx',
  'src/components/terminal/bots/work/TaskRoom.tsx',
  'src/components/terminal/content/page/blocks/chart.tsx',
  'src/components/terminal/content/page/blocks/data.tsx',
  'src/components/MarkdownMermaidBlock.tsx',
  // Answer UI's Svg draws the diagram an answer's program describes, not an icon.
  'src/components/answerUi/AnswerUiView.tsx',
  'src/components/terminal/pages/settings/MobileAccessPanel.tsx',
  'src/components/LandingPage.tsx',
  'src/components/terminal/pages/Profile.tsx',
  `${VENDOR_BLOCKS}/**`,
];

const noInlineSvg = {
  meta: {
    type: 'problem',
    schema: [],
    messages: { inlineSvg: 'Import the icon from components/terminal/icons.tsx. Add its drawing there if needed.' },
  },
  create(context) {
    return {
      'JSXOpeningElement[name.type="JSXIdentifier"][name.name="svg"]'(node) {
        context.report({ node, messageId: 'inlineSvg' });
      },
    };
  },
};

// A no-restricted-syntax rule under its own name. ESLint keeps one severity and
// one option list per rule and file, so these errors cannot share
// no-restricted-syntax with the token warnings below.
const restrict = (message, ...selectors) => ({
  meta: { type: 'problem', schema: [], messages: { restricted: message } },
  create(context) {
    const report = (node) => context.report({ node, messageId: 'restricted' });
    return Object.fromEntries(selectors.map((selector) => [selector, report]));
  },
});

// A whole string that is a hex colour, or a Tailwind arbitrary value such as bg-[#1a2b3c].
const HEX_COLOUR = /^#[0-9a-fA-F]{3,8}$|-\[#[0-9a-fA-F]{3,8}\]/;

// Files whose hex colours are not theme colours. One exception inside a themed
// file takes a disable comment on its line instead: a comment that stops
// firing is an error (reportUnusedDisableDirectives).
const HEX_COLOUR_FILES = [
  'src/components/LandingPage.tsx', // landing art and Google's logo
  'src/components/terminal/content/page/mantine/MichiMantine.tsx', // the placeholder tuple Mantine requires
  `${VENDOR_BLOCKS}/**`,
];

const CHAT_IDS = ":matches([object.name='chatIds'], [object.property.name='chatIds'], [object.expression.name='chatIds'], [object.expression.property.name='chatIds'])";
// window.<name>, also through a cast such as (window as any).<name>.
const onGlobalObject = (name) => {
  const globalObject = '/^(window|globalThis|self)$/';
  return `MemberExpression[property.name='${name}']:matches([object.name=${globalObject}], [object.expression.name=${globalObject}])`;
};
const EVENT_SOURCE = 'Open the feed with openSseFeed (services/api/sseFeed.ts) or a subscribe helper in services/api/stream.ts: they use fetchStream.';

const michi = {
  // ESLint's cache knows a plugin by name and version, not by its rules' code: without this, an edited rule
  // would keep the results of the old one.
  meta: { name: 'michi', version: createHash('sha256').update(readFileSync(import.meta.filename)).digest('hex') },
  rules: {
    'no-inline-svg': noInlineSvg,
    'no-hex-colour': restrict(
      "A hex colour does not follow the theme. Use a token: 'var(--term-fg)' in a style, or a theme class such as bg-surface, text-fg, border-line (index.css @theme).",
      `Literal[value=${HEX_COLOUR}]`,
      `TemplateElement[value.raw=${HEX_COLOUR}]`,
    ),
    'no-first-chat-id': restrict(
      "chatIds[0] is not a thread's root: a workspace is a forest. Use activeTreeRootNodeId(project), or findTreeIdForNode(nodeId, project) for a node's tree (state/tree.ts).",
      `MemberExpression[computed=true][property.value=0]${CHAT_IDS}`,
      `CallExpression[arguments.0.value=0] > MemberExpression.callee[property.name='at']${CHAT_IDS}`,
    ),
    'no-window-electron': restrict(
      'The preload bridge is absent in a browser. Call getElectron() from lib/electronBridge and feature-detect the method you need.',
      onGlobalObject('electron'),
    ),
    'no-window-event-source': restrict(`Unexpected use of 'EventSource'. ${EVENT_SOURCE}`, onGlobalObject('EventSource')),
    'no-mention-label-search': restrict(
      'Searching text for `@${label}` also hits @Planned for Plan and merges two chats with one title. Use restoreMentionTokens from lib/mentions.',
      "CallExpression[callee.property.name=/^(split|includes|indexOf|lastIndexOf|replace|replaceAll|startsWith)$/][arguments.0.type='TemplateLiteral'][arguments.0.quasis.0.value.raw='@']",
    ),
    // A surface placed once at its anchor closes when the anchor moves under
    // it. A listener that closes on any scroll also closes when a pane beside
    // it follows a streaming reply.
    'no-scroll-dismiss': restrict(
      'Use useDismissWhenAnchorMoves (components/ui/useAnchoredPosition): a scroll that does not move the anchor leaves the surface open.',
      "CallExpression[callee.property.name='addEventListener'][arguments.0.value='scroll'][arguments.1.type='Identifier'][arguments.1.name=/^(dismiss|close|hide|onClose|onDismiss)/]",
    ),
  },
};

export default tseslint.config(
  {
    ignores: ['dist/**', 'node_modules/**', 'coverage/**'],
  },
  {
    // A disable comment whose rule no longer fires is an error, so dead ones
    // cannot pile up again.
    linterOptions: { reportUnusedDisableDirectives: 'error' },
  },
  ...tseslint.configs.recommended,
  {
    files: ['src/**/*.{ts,tsx}'],
    plugins: {
      'react-hooks': reactHooks,
    },
    rules: {
      // The bug we're guarding against: a useEffect referenced `streaming`
      // before its `const streaming = ...` declaration further down the same
      // function. tsc didn't catch it; ESLint does.
      'no-use-before-define': 'off',
      // warn (not error) — chatStore has safe forward references inside
      // async callbacks that the rule can't distinguish from a real TDZ.
      // We still want the warning surfaced so reviewers see it on new code.
      '@typescript-eslint/no-use-before-define': [
        'warn',
        {
          functions: false,
          classes: false,
          variables: true,
          enums: true,
          typedefs: false,
          ignoreTypeReferences: true,
        },
      ],
      'react-hooks/rules-of-hooks': 'error',
      'react-hooks/exhaustive-deps': 'warn',
      // Looser defaults — we just want the safety nets, not a full lint pass.
      '@typescript-eslint/no-unused-vars': [
        'warn',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
      ],
      '@typescript-eslint/no-explicit-any': 'off',
      '@typescript-eslint/no-empty-object-type': 'off',
      '@typescript-eslint/ban-ts-comment': 'off',
    },
  },
  {
    // Design tokens: inline styles must use the scales in index.css :root, not
    // literals, or the type/radius/motion/colour systems drift apart again.
    files: ['src/**/*.tsx'],
    ignores: ['src/**/*.test.tsx'],
    rules: {
      'no-restricted-syntax': [
        'warn',
        {
          selector: "Property[key.name='fontSize'] > Literal[value>0]",
          message: "Use a type-scale token, e.g. fontSize: 'var(--fs-sm)' (index.css :root).",
        },
        {
          selector: "Property[key.name='letterSpacing'] > Literal[value=/em$/]",
          message: "Use a tracking token, e.g. letterSpacing: 'var(--ls-caps-wide)'.",
        },
        {
          selector: "Property[key.name='borderRadius'] > Literal[value>0]",
          message: "Use a radius token: 'var(--ui-radius-sm)', 'var(--ui-radius)', 'var(--ui-radius-lg)' or 'var(--ui-radius-pill)'.",
        },
        {
          // 1–6 order siblings inside one component; anything that layers over
          // a pane or the page takes a rung (index.css :root z ladder).
          selector: "Property[key.name='zIndex'] > Literal[value>=7]",
          message: "Use a z-index rung, e.g. zIndex: 'var(--z-pane-overlay)' or 'var(--z-popover)'.",
        },
        {
          selector: "Property[key.name=/^(transition|animation)$/] Literal[value=/\\d(ms|s)\\b/]",
          message: "Use a motion token: var(--t-quick|soft|brief|dismiss|enter|exit|move|collapse|scrim-exit|decay|slow) or var(--t-loop-fast|loop|loop-slow).",
        },
      ],
    },
  },
  {
    // Colour comes from the theme. Unlike the token warnings above this is an
    // error, and it covers JSX attributes, arrays and class names too.
    files: ['src/**/*.tsx'],
    ignores: ['src/**/*.test.tsx', ...HEX_COLOUR_FILES],
    plugins: { michi },
    rules: { 'michi/no-hex-colour': 'error' },
  },
  {
    // A workspace is a forest: the first chat id is not the root of the thread
    // in view. chatHydration.ts reads it to migrate saved states that predate trees.
    files: ['src/**/*.{ts,tsx}'],
    ignores: ['src/**/*.test.{ts,tsx}', 'src/state/chatHydration.ts'],
    plugins: { michi },
    rules: { 'michi/no-first-chat-id': 'error' },
  },
  {
    // One door to the preload bridge. Tests install a fake bridge on window.
    files: ['src/**/*.{ts,tsx}'],
    ignores: ['src/**/*.test.{ts,tsx}', 'src/lib/electronBridge.ts'],
    plugins: { michi },
    rules: { 'michi/no-window-electron': 'error' },
  },
  {
    // Feeds go through fetchStream, which rides the gateway's WebSocket once it
    // is upgraded. A native EventSource opens its own HTTP connection instead.
    files: ['src/**/*.{ts,tsx}'],
    ignores: ['src/**/*.test.{ts,tsx}'],
    plugins: { michi },
    rules: {
      'no-restricted-globals': ['error', { name: 'EventSource', message: EVENT_SOURCE }],
      // no-restricted-globals reads window.EventSource only where window is a declared global; none are declared here.
      'michi/no-window-event-source': 'error',
    },
  },
  {
    // A sent message's @<label>s go back to tokens in one place, which knows where a label stands whole.
    files: ['src/**/*.{ts,tsx}'],
    ignores: ['src/**/*.test.{ts,tsx}', 'src/lib/mentions.ts'],
    plugins: { michi },
    rules: { 'michi/no-mention-label-search': 'error' },
  },
  {
    // One test for "an input method owns this key": isImeComposing (lib/ime.ts)
    // also catches Safari's keyCode 229, which isComposing alone misses.
    files: ['src/**/*.{ts,tsx}'],
    ignores: ['src/**/*.test.{ts,tsx}', 'src/lib/ime.ts'],
    rules: {
      'no-restricted-properties': [
        'error',
        { property: 'isComposing', message: 'Use isImeComposing(event) from lib/ime.' },
        { property: 'keyCode', message: 'Read event.key; for keyCode 229 use isImeComposing(event) from lib/ime.' },
      ],
    },
  },
  {
    // One icon set: everything takes its icons from components/terminal/icons.tsx,
    // the only file that wraps Lucide (at Michi's sizes and 1.25px stroke).
    // The block renderers that started as Agent Desk's keep their own imports.
    files: ['src/**/*.{ts,tsx}'],
    ignores: ['src/components/terminal/icons.tsx', `${VENDOR_BLOCKS}/**`],
    rules: {
      'no-restricted-imports': ['error', {
        paths: [{ name: 'lucide-react', message: 'Import icons from components/terminal/icons.tsx (add a fromLucide export there if one is missing).' }],
      }],
    },
  },
  {
    files: ['src/**/*.tsx'],
    ignores: ['src/**/*.{test,spec}.tsx', 'src/**/__tests__/**', ...INLINE_SVG_FILES],
    plugins: { michi },
    rules: { 'michi/no-inline-svg': 'error' },
  },
  {
    // One rule for when a menu placed at its anchor closes: useDismissWhenAnchorMoves.
    files: ['src/**/*.{ts,tsx}'],
    ignores: ['src/**/*.test.{ts,tsx}'],
    plugins: { michi },
    rules: { 'michi/no-scroll-dismiss': 'error' },
  },
);
