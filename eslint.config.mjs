import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import prettier from 'eslint-config-prettier';
import reactHooks from 'eslint-plugin-react-hooks';
import jsxA11y from 'eslint-plugin-jsx-a11y';

/*
 * `pnpm lint` runs Oxlint (oxlint.config.mts). This configuration is the net
 * under it for one release: `pnpm lint:eslint`, in `validate` and in CI, reads
 * the same files with the same rules, so a finding of ESLint's that Oxlint
 * misses still fails.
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

/**
 * The globals Node gives a module, which the repository's own scripts and
 * gates use: without them every `process` and `console` was an undefined name,
 * and the scripts were linted by nothing. Written out, as the `globals`
 * package is no dependency of the workspace.
 */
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
  ].map((name) => [name, 'readonly']),
);

export default tseslint.config(
  {
    ignores: [
      '**/dist/**',
      '**/out/**',
      '**/node_modules/**',
      '**/webview-dist/**',
      '**/coverage/**',
      '**/*.js',
      'reports/**',
      '.stryker-tmp/**',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  prettier,
  {
    // The repository's scripts and gates, run by `node` and `node --test`
    // outside any package: the root `lint` script reads them.
    files: ['scripts/**/*.mjs', 'docs/**/*.mjs', '*.mjs'],
    languageOptions: { globals: NODE_GLOBALS },
  },
  {
    files: [
      'packages/*/src/**/*.{ts,tsx}',
      'packages/extension/cli/**/*.ts',
      'packages/extension/tools/**/*.ts',
    ],
    rules: {
      'no-console': 'warn',
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_' }],
      'prefer-const': 'error',
    },
  },
  {
    // Typed linting for the extension host: catches floating promises (the
    // 1.3.0 panel-leak class of bugs). Every file under packages/extension/src
    // is covered by tsconfig.test.json (include: src/**/*), and the command-line
    // scripts beside it by tsconfig.scripts.json (cli/**, tools/**).
    files: [
      'packages/extension/src/**/*.ts',
      'packages/extension/cli/**/*.ts',
      'packages/extension/tools/**/*.ts',
    ],
    languageOptions: {
      parserOptions: {
        project: [
          './packages/extension/tsconfig.test.json',
          './packages/extension/tsconfig.scripts.json',
          // The smoke suite runs under mocha, so it is typed by a project of
          // its own; without it here, type-aware rules cannot read those files.
          './packages/extension/tsconfig.smoke.json',
        ],
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      '@typescript-eslint/no-floating-promises': 'error',
    },
  },
  {
    // Webview: react-hooks (same two rules as the legacy config).
    files: ['packages/webview/src/**/*.{ts,tsx}'],
    plugins: { 'react-hooks': reactHooks },
    rules: {
      'react-hooks/rules-of-hooks': 'error',
      'react-hooks/exhaustive-deps': 'warn',
    },
  },
  {
    /* Accessibility of the markup itself: a label that names nothing, a click
       handler on a div no keyboard reaches, an image with no alternative.
       Errors now, which is what the count reaching zero was for. Every
       exception left in the panel is written out where it sits, and names the
       keyboard path that makes it one. */
    files: ['packages/webview/src/**/*.tsx'],
    // Not test files: what they render is a stand-in for a real component —
    // a bare div standing where a chart goes — and nobody navigates it.
    ignores: ['packages/webview/src/**/*.test.tsx'],
    // Named as Oxlint names it, where `jsx-a11y` is reserved: one comment turns
    // a rule off for both.
    plugins: { a11y: jsxA11y },
    rules: {
      ...Object.fromEntries(
        Object.keys(jsxA11y.flatConfigs.recommended.rules).map((rule) => [
          rule.replace('jsx-a11y/', 'a11y/'),
          'error',
        ]),
      ),
      // Deprecated by the plugin itself, and still in its recommended set.
      // label-has-associated-control, which is on above, is what replaced it.
      'a11y/label-has-for': 'off',
      // Off because it cannot see the thing the panel actually does. The
      // pattern throughout is `<label><span>{t(key)}</span><input/></label>`,
      // where the control's accessible name comes from the label that wraps
      // it — valid HTML, and what a screen reader reads. This rule only
      // inspects the control's own children, so it reported 58 of them, and
      // taking its advice would mean an `aria-label` on each: a second name
      // that overrides the visible one and drifts away from it at the next
      // translation. What it claims to check is checked for real by
      // `e2e/axe-accessibility.spec.ts`, which runs the WCAG 2.1 AA rule set
      // over every page in four VS Code themes.
      'a11y/control-has-associated-label': 'off',
      // Same blind spot, smaller: the rule looks two elements deep for the
      // label's text, and a label that wraps a radio plus an icon, a title
      // and a description puts its text three or four deep. The control and
      // the text are both there; only the nesting is beyond the default.
      'a11y/label-has-associated-control': ['error', { depth: 5 }],
    },
  },
  {
    // Token gate — hardcoded `var(--vscode-*)` in string literals / template
    // literals is forbidden in src/**. Consume the design system instead:
    // Tailwind token classes (bg-surface-*, text-text-*, border-subtle...) or
    // var(--sf-*) arbitrary values (see src/styles/design-system.css).
    // Scoped via files so e2e/ and config files stay out of scope.
    files: ['packages/webview/src/**/*.ts', 'packages/webview/src/**/*.tsx'],
    rules: {
      'no-restricted-syntax': [
        'error',
        {
          selector: 'Literal[value=/var\\(--vscode-/]',
          message: VSCODE_VAR_MSG,
        },
        {
          selector: 'TemplateElement[value.raw=/var\\(--vscode-/]',
          message: VSCODE_VAR_MSG,
        },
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
    rules: { 'no-restricted-syntax': ['error', ...PALETTE_SELECTORS] },
  },
);
