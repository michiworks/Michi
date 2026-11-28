import tseslint from 'typescript-eslint';
import reactHooks from 'eslint-plugin-react-hooks';

// Michi's block renderers that started as a copy of Agent Desk's (see its README.md).
const VENDOR_BLOCKS = 'src/components/terminal/content/page/vendor-blocks';

// Inline SVG belongs in the icon library, status marks, brand logos, data drawings, art and vendored blocks.
const INLINE_SVG_FILES = [
  'src/components/terminal/icons.tsx',
  'src/components/terminal/companion/CompanionGlyph.tsx',
  'src/components/terminal/content/ThreadStateDot.tsx',
  'src/components/terminal/content/db/TaskStatusGlyph.tsx',
  'src/components/terminal/backgroundWork/WorkflowWorkCard.tsx',
  'src/components/terminal/ContextRing.tsx',
  'src/components/terminal/pages/Map.tsx',
  'src/components/terminal/content/page/blocks/chart.tsx',
  'src/components/terminal/content/page/blocks/data.tsx',
  'src/components/MarkdownMermaidBlock.tsx',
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
        {
          selector: "Property > Literal[value=/^#[0-9a-fA-F]{3,8}$/]",
          message: "Use a palette token, e.g. 'var(--term-fg)', not a hex colour.",
        },
      ],
    },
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
    plugins: { michi: { rules: { 'no-inline-svg': noInlineSvg } } },
    rules: { 'michi/no-inline-svg': 'error' },
  },
);
