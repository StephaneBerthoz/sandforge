import { defineConfig } from 'oxlint';

/**
 * The lint `pnpm lint` runs. Oxlint reads the types through `tsrs-lint`,
 * which comes with `tsrs`, the Rust port of TypeScript 7, and takes the nearest
 * `tsconfig.json` that includes a file: packages/tsconfig.json for the
 * extension's tests and scripts.
 *
 * Two plugins run ESLint's own code inside it:
 * - `eslint-js`: the rules of ESLint itself that Oxlint has no native twin for
 *   (`no-restricted-syntax`), or whose native twin reports what ESLint lets
 *   through (`no-unsafe-optional-chaining` behind a type assertion).
 * - `a11y`: eslint-plugin-jsx-a11y. The native twins miss an `autoFocus` with no
 *   value, a scrollable panel's `tabIndex={0}` and a wrapper that listens to the
 *   mouse alone. The name `jsx-a11y` is reserved for them, so a comment that
 *   turns one of these rules off names `a11y/…`.
 *
 * scripts/oxlint-rules.test.mjs plants one defect per rule family and expects
 * each to be refused.
 */

/** Message shared by both token-gate selectors (webview design-system rule). */
const VSCODE_VAR_MSG =
  'Hardcoded var(--vscode-*) is forbidden outside the design system. Use token classes (bg-surface-*, text-text-*, border-subtle) or var(--sf-*) — see src/styles/design-system.css.';

/**
 * A fixed palette shade, `-50` to `-950`, is picked for one background: a
 * `-400` reads on a dark editor and fails AA on a light one, a `-700` fill does
 * the reverse. Severity goes through `*-status-*`, identity colours through
 * `*-hue-*`, neutrals through `text-text-*`, `bg-surface-*` and `border-subtle`
 * (packages/webview/src/styles/theme.css). src/styles/design-system.test.ts holds the same line
 * over the product's sources.
 */
const PALETTE =
  '(^|[^\\w-])(text|bg|border(-[xytrblse])?|ring(-offset)?|fill|stroke|from|via|to|outline|divide|decoration|placeholder|caret|accent|shadow)-(slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-(50|100|200|300|400|500|600|700|800|900|950)($|[^\\w-])';
const PALETTE_MSG =
  'Fixed palette shades (-50 to -950) fail contrast on the themes they were not picked for. Use *-status-* for severity, *-hue-* for identity colours, text-text-*, bg-surface-* or border-subtle for neutrals; a tint keeps its modifier (bg-status-error/10) — see packages/webview/src/styles/theme.css.';
const PALETTE_SELECTORS = [
  { selector: `Literal[value=/${PALETTE}/]`, message: PALETTE_MSG },
  { selector: `TemplateElement[value.raw=/${PALETTE}/]`, message: PALETTE_MSG },
];

/** Every rule of a list, as an error. */
const errors = (rules: readonly string[]): Record<string, 'error'> =>
  Object.fromEntries(rules.map((rule) => [rule, 'error' as const]));

/** The rules TypeScript's own errors cover, which a `.ts` file does without. */
const COVERED_BY_TYPES = [
  'constructor-super',
  'getter-return',
  'no-class-assign',
  'no-const-assign',
  'no-dupe-class-members',
  'no-dupe-keys',
  'no-func-assign',
  'no-import-assign',
  'no-new-native-nonconstructor',
  'no-obj-calls',
  'no-redeclare',
  'no-setter-return',
  'no-this-before-super',
  'no-unreachable',
  'no-unsafe-negation',
  'no-with',
] as const;

/** eslint:recommended and typescript-eslint's recommended set, written out. */
const RECOMMENDED = [
  ...COVERED_BY_TYPES,
  'for-direction',
  'no-array-constructor',
  'no-async-promise-executor',
  'no-case-declarations',
  'no-compare-neg-zero',
  'no-cond-assign',
  'no-constant-binary-expression',
  'no-constant-condition',
  'no-control-regex',
  'no-debugger',
  'no-delete-var',
  'no-dupe-else-if',
  'no-duplicate-case',
  'no-empty',
  'no-empty-character-class',
  'no-empty-pattern',
  'no-empty-static-block',
  'no-ex-assign',
  'no-extra-boolean-cast',
  'no-fallthrough',
  'no-global-assign',
  'no-invalid-regexp',
  'no-irregular-whitespace',
  'no-loss-of-precision',
  'no-misleading-character-class',
  'no-nonoctal-decimal-escape',
  'no-prototype-builtins',
  'no-regex-spaces',
  'no-self-assign',
  'no-shadow-restricted-names',
  'no-sparse-arrays',
  'no-unsafe-finally',
  'no-unused-expressions',
  'no-unused-labels',
  'no-unused-private-class-members',
  'no-unused-vars',
  'no-useless-backreference',
  'no-useless-catch',
  'no-useless-escape',
  'require-yield',
  'use-isnan',
  'valid-typeof',
  'eslint-js/no-unsafe-optional-chaining',
  'typescript/ban-ts-comment',
  'typescript/no-duplicate-enum-values',
  'typescript/no-empty-object-type',
  'typescript/no-explicit-any',
  'typescript/no-extra-non-null-assertion',
  'typescript/no-misused-new',
  'typescript/no-namespace',
  'typescript/no-non-null-asserted-optional-chain',
  'typescript/no-require-imports',
  'typescript/no-this-alias',
  'typescript/no-unnecessary-type-constraint',
  'typescript/no-unsafe-declaration-merging',
  'typescript/no-unsafe-function-type',
  'typescript/no-wrapper-object-types',
  'typescript/prefer-as-const',
  'typescript/prefer-namespace-keyword',
  'typescript/triple-slash-reference',
];

/**
 * eslint-plugin-jsx-a11y's recommended rules, less two.
 *
 * `label-has-for` is deprecated by the plugin itself, in favour of
 * label-has-associated-control.
 *
 * `control-has-associated-label` cannot see the thing the panel actually does.
 * The pattern throughout is `<label><span>{t(key)}</span><input/></label>`,
 * where the control's accessible name comes from the label that wraps it: valid
 * HTML, and what a screen reader reads. The rule only inspects the control's
 * own children, so it reported 58 of them, and taking its advice would mean an
 * `aria-label` on each: a second name that overrides the visible one and drifts
 * away from it at the next translation. What it claims to check is checked for
 * real by `e2e/axe-accessibility.spec.ts`, which runs the WCAG 2.1 AA rule set
 * over every page in four VS Code themes.
 */
const ACCESSIBILITY = [
  'alt-text',
  'anchor-ambiguous-text',
  'anchor-has-content',
  'anchor-is-valid',
  'aria-activedescendant-has-tabindex',
  'aria-props',
  'aria-proptypes',
  'aria-role',
  'aria-unsupported-elements',
  'autocomplete-valid',
  'click-events-have-key-events',
  'heading-has-content',
  'html-has-lang',
  'iframe-has-title',
  'img-redundant-alt',
  'interactive-supports-focus',
  'media-has-caption',
  'mouse-events-have-key-events',
  'no-access-key',
  'no-autofocus',
  'no-distracting-elements',
  'no-interactive-element-to-noninteractive-role',
  'no-noninteractive-element-interactions',
  'no-noninteractive-element-to-interactive-role',
  'no-noninteractive-tabindex',
  'no-redundant-roles',
  'no-static-element-interactions',
  'role-has-required-aria-props',
  'role-supports-aria-props',
  'scope',
  'tabindex-no-positive',
].map((rule) => `a11y/${rule}`);

/** The globals Node gives a module, which the repository's scripts and gates use. */
const NODE_GLOBALS = Object.fromEntries(
  [
    'AbortController',
    'AbortSignal',
    'Blob',
    'Buffer',
    'URL',
    'URLSearchParams',
    'TextDecoder',
    'TextEncoder',
    'clearImmediate',
    'clearInterval',
    'clearTimeout',
    'console',
    'fetch',
    'performance',
    'process',
    'queueMicrotask',
    'setImmediate',
    'setInterval',
    'setTimeout',
    'structuredClone',
  ].map((name) => [name, 'readonly' as const]),
);

export default defineConfig({
  plugins: ['typescript', 'react'],
  jsPlugins: [
    { name: 'eslint-js', specifier: 'oxlint-plugin-eslint' },
    { name: 'a11y', specifier: 'eslint-plugin-jsx-a11y' },
  ],
  // Off as a whole: what applies is written out below.
  categories: { correctness: 'off' },
  options: { typeAware: true },
  env: { builtin: true },
  ignorePatterns: [
    '**/dist/**',
    '**/out/**',
    '**/node_modules/**',
    '**/webview-dist/**',
    '**/coverage/**',
    '**/*.js',
    'reports/**',
    '.stryker-tmp/**',
  ],
  rules: errors(RECOMMENDED),
  overrides: [
    {
      files: ['**/*.{ts,tsx,mts,cts}'],
      rules: {
        ...Object.fromEntries(COVERED_BY_TYPES.map((rule) => [rule, 'off' as const])),
        ...errors(['no-var', 'prefer-const', 'prefer-rest-params', 'prefer-spread']),
      },
    },
    {
      // The repository's scripts and gates, run by `node` and `node --test`
      // outside any package.
      files: ['scripts/**/*.mjs', 'docs/**/*.mjs', '*.mjs'],
      globals: NODE_GLOBALS,
      rules: { 'eslint-js/no-undef': 'error' },
    },
    {
      // The functions these two hand to Playwright run in the page, not in
      // Node. Oxlint does not read the `/* global */` comment they carry.
      files: ['scripts/check-webview-renders.mjs', 'scripts/check-webview-renders.test.mjs'],
      globals: Object.fromEntries(
        [
          'Event',
          'EventTarget',
          'HTMLLinkElement',
          'MessageEvent',
          'document',
          'getComputedStyle',
          'window',
        ].map((name) => [name, 'readonly' as const]),
      ),
    },
    {
      files: [
        'packages/*/src/**/*.{ts,tsx}',
        'packages/extension/cli/**/*.ts',
        'packages/extension/tools/**/*.ts',
      ],
      rules: {
        'no-console': 'warn',
        'no-unused-vars': ['error', { argsIgnorePattern: '^_' }],
      },
    },
    {
      // Typed linting for the extension host: catches floating promises (the
      // 1.3.0 panel-leak class of bugs).
      files: [
        'packages/extension/src/**/*.ts',
        'packages/extension/cli/**/*.ts',
        'packages/extension/tools/**/*.ts',
      ],
      rules: { 'typescript/no-floating-promises': 'error' },
    },
    {
      files: ['packages/webview/src/**/*.{ts,tsx}'],
      rules: { 'react/rules-of-hooks': 'error', 'react/exhaustive-deps': 'warn' },
    },
    {
      /* Accessibility of the markup itself: a label that names nothing, a click
         handler on a div no keyboard reaches, an image with no alternative.
         Every exception left in the panel is written out where it sits, and
         names the keyboard path that makes it one. */
      files: ['packages/webview/src/**/*.tsx'],
      // Not test files: what they render is a stand-in for a real component —
      // a bare div standing where a chart goes — and nobody navigates it.
      excludeFiles: ['packages/webview/src/**/*.test.tsx'],
      rules: {
        ...errors(ACCESSIBILITY),
        // The rule looks two elements deep for the label's text, and a label
        // that wraps a radio plus an icon, a title and a description puts its
        // text three or four deep.
        'a11y/label-has-associated-control': ['error', { depth: 5 }],
      },
    },
    {
      // Token gate — hardcoded `var(--vscode-*)` in string literals / template
      // literals is forbidden in src/**. Consume the design system instead:
      // Tailwind token classes (bg-surface-*, text-text-*, border-subtle...) or
      // var(--sf-*) arbitrary values (see src/styles/design-system.css).
      files: ['packages/webview/src/**/*.{ts,tsx}'],
      rules: {
        'eslint-js/no-restricted-syntax': [
          'error',
          { selector: 'Literal[value=/var\\(--vscode-/]', message: VSCODE_VAR_MSG },
          { selector: 'TemplateElement[value.raw=/var\\(--vscode-/]', message: VSCODE_VAR_MSG },
          ...PALETTE_SELECTORS,
        ],
      },
    },
    {
      // By design: design-system primitives and token definitions own the raw
      // VSCode variable mapping (single source of truth). The palette gate still
      // applies to them: a primitive is rendered on light themes too.
      files: [
        'packages/webview/src/components/ui/**/*',
        'packages/webview/src/styles/**/*',
        'packages/webview/src/theme/**/*',
      ],
      rules: { 'eslint-js/no-restricted-syntax': ['error', ...PALETTE_SELECTORS] },
    },
  ],
});
