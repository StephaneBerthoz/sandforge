import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'path';
import { readFileSync } from 'fs';
import { ZOD_WITHOUT_EVAL, englishCatalogue } from './vite.config.ts';

/** The version the build stamps the panel with, as the main config reads it. */
const { version } = JSON.parse(
  readFileSync(path.resolve(import.meta.dirname, 'package.json'), 'utf-8'),
) as { version: string };

/** The webview package, which every path below is relative to. */
const ROOT = import.meta.dirname;

/** A module's path under this package, `/`-separated, or null outside it. */
function packagePath(module: string): string | null {
  if (!path.isAbsolute(module)) return null;
  const relative = path.relative(ROOT, module);
  if (relative.startsWith('..') || relative.split(path.sep).includes('node_modules')) return null;
  return relative.split(path.sep).join('/');
}

/**
 * A chunk named after the module it is loaded for, under that module's own
 * path: `src/pages/Forge/ForgePage.tsx.js`.
 *
 * Specs hold a page's chunk back, fail it, or wait for it, by the module's
 * path (`**\/src/pages/Forge/ForgePage.tsx*`, `/components/ui/OrgRibbon`),
 * which is the URL the dev server serves the module at. A hashed name in
 * `assets/` matched none of them: a spec that failed a chunk on purpose saw
 * it load, and one that waited for a chunk waited out its timeout.
 *
 * The module is the chunk's facade, the one a lazy import opens. A chunk that
 * several pages share has none, and is named after the module Rolldown took
 * its name from (OrgRibbon, imported by three pages and loaded lazily by a
 * fourth). Any other chunk, and a module outside this package, keeps Vite's
 * name.
 *
 * @param chunk - The chunk Rolldown is naming.
 */
function chunkAtItsModule(chunk: {
  name: string;
  facadeModuleId: string | null;
  moduleIds: readonly string[];
}): string {
  const named =
    chunk.facadeModuleId ??
    chunk.moduleIds.find(
      (module) => path.basename(module).replace(/\.[cm]?[jt]sx?$/, '') === chunk.name,
    );
  const at = named ? packagePath(named) : null;
  return at ? `${at}.js` : 'assets/[name]-[hash].js';
}

/**
 * Vite config for E2E testing.
 *
 * Unlike the main config (which builds an ES library for the VSCode webview),
 * this config serves the panel as a standard SPA for Playwright: built once
 * and served by `vite preview`, or from the dev server when `E2E_DEV_SERVER=1`
 * (playwright.config.ts).
 *
 * Framer Motion's LazyMotion `strict` mode throws in development when `motion`
 * components are used instead of `m` (a pre-existing issue in the codebase).
 * We exclude framer-motion from dep optimization and patch it via a transform
 * plugin so the invariant becomes a warning instead of a throw.
 */
export default defineConfig({
  plugins: [
    {
      name: 'patch-framer-motion-strict',
      enforce: 'pre',
      transform(code: string, id: string) {
        if (!id.includes('framer-motion')) {
          return null;
        }
        if (code.includes('break tree shaking')) {
          const patched = code.replace(
            /configAndProps\.ignoreStrict\s*\?\s*warning\(false,\s*strictMessage\)\s*:\s*invariant\(false,\s*strictMessage\)/g,
            'warning(false, strictMessage)',
          );
          if (patched !== code) {
            return { code: patched, map: null };
          }
        }
        return null;
      },
    },
    react(),
    englishCatalogue(),
  ],
  resolve: {
    alias: [
      { find: '@', replacement: path.resolve(import.meta.dirname, './src') },
      // Map @sandforge/shared to its SOURCE (not its CommonJS dist) so Vite
      // serves ESM modules end-to-end and named exports like PROTOCOL_VERSION
      // resolve correctly at runtime. The dist/ build is CJS (tsc default +
      // no "type": "module"), which Vite cannot reliably re-export via
      // `export * from './bridge/protocolVersion.js'` at runtime.
      {
        find: '@sandforge/shared',
        replacement: path.resolve(import.meta.dirname, '../shared/src/index.ts'),
      },
      // zod and the English catalogue as the panel build serves them: each
      // page's namespaces come with the page, so a page that renders a key
      // its loader does not name shows the key here too.
      ZOD_WITHOUT_EVAL,
      {
        find: /^\.\/locales\/en\.json$/,
        replacement: path.resolve(import.meta.dirname, 'src/i18n/panelCatalogue.ts'),
      },
    ],
  },
  define: {
    'process.env.NODE_ENV': JSON.stringify('development'),
    // The bundle is the dev server's panel, built: the development branches
    // stay in, among them the store autopilot.spec.ts drives the graph
    // through. A build would otherwise drop them as production code.
    'import.meta.env.DEV': JSON.stringify(true),
    'import.meta.env.PROD': JSON.stringify(false),
    // Help's Show What's New opens the highlights of this version.
    __APP_VERSION__: JSON.stringify(version),
  },
  optimizeDeps: {
    // Exclude framer-motion from pre-bundling so our transform plugin can patch it
    exclude: ['framer-motion'],
  },
  build: {
    // Never `dist`: the webview's own build writes there, and the extension
    // ships whatever it holds. Under node_modules, no gate reads it, git
    // ignores it, and a worktree with its own node_modules has its own.
    outDir: path.resolve(ROOT, 'node_modules/.e2e-bundle'),
    emptyOutDir: true,
    // Read as the sources read, in a failure's stack and in the trace viewer.
    minify: false,
    rolldownOptions: {
      // The panel, and the page that mounts what a scan of the panel cannot
      // reach (axe-accessibility.spec.ts browses to it by this path).
      input: {
        panel: path.resolve(ROOT, 'index.html'),
        unwiredReports: path.resolve(ROOT, 'e2e/harness/unwired-reports.html'),
      },
      output: { chunkFileNames: chunkAtItsModule },
    },
  },
  // No `server.port` here: Playwright passes the port it is going to browse
  // on `--port`, and a second value in this file is a source of truth that can
  // drift from the one the tests browse.
});
