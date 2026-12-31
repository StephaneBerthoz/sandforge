import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  SHARED_BY_PAGES,
  englishModuleId,
  pagePreloadManifest,
  pageRoutes,
  sharedChunkGroups,
} from './pagePreload';
import type { BuiltChunk } from './pagePreload';

const ROUTER = readFileSync(join(__dirname, '..', 'PanelRouter.tsx'), 'utf8');

describe('pageRoutes', () => {
  it('reads every route of the panel router, with the module and the English it names', () => {
    const routes = pageRoutes(ROUTER);

    // One per page() call: a route this reads past is linked nothing.
    expect(routes).toHaveLength((ROUTER.match(/\bpage\(\s*\(\)\s*=>\s*import\(/g) ?? []).length);
    expect(routes.find((route) => route.route === 'forge')).toEqual({
      route: 'forge',
      module: './pages/Forge/ForgePage',
      english: expect.arrayContaining(['forge', 'errors-told']),
    });
    expect(routes.find((route) => route.route === 'ai')?.english).toEqual([
      'ai',
      'errors-told',
      'howTo',
    ]);
  });
});

describe('the piece of a namespace a page names', () => {
  it('is read with the English of its route, and listed with its chunk', () => {
    const routes = pageRoutes(
      "sync: page(() => import('./pages/Sync/SyncPage'), 'SyncPage', ['sync', 'sync-results']),",
    );
    expect(routes).toEqual([
      { route: 'sync', module: './pages/Sync/SyncPage', english: ['sync', 'sync-results'] },
    ]);
    const chunk = (fileName: string, moduleIds: string[]): BuiltChunk => ({
      fileName,
      isEntry: false,
      imports: [],
      moduleIds,
    });
    const { manifest } = pagePreloadManifest(
      routes,
      [
        chunk('assets/chunks/SyncPage.js', ['/src/pages/Sync/SyncPage.tsx']),
        chunk('assets/chunks/sync.js', [englishModuleId('sync')]),
        chunk('assets/chunks/sync-results.js', [englishModuleId('sync-results')]),
      ],
      () => ['/src/pages/Sync/SyncPage.tsx'],
    );
    expect(manifest.sync).toContain('assets/chunks/sync-results.js');
  });
});

describe('pagePreloadManifest', () => {
  const chunk = (fileName: string, imports: string[], moduleIds: string[] = []): BuiltChunk => ({
    fileName,
    isEntry: fileName === 'assets/index.js',
    imports,
    moduleIds,
  });
  const chunks = [
    chunk('assets/index.js', ['assets/chunks/react.js'], ['/src/main.tsx']),
    chunk('assets/chunks/react.js', []),
    chunk(
      'assets/chunks/ForgePage.js',
      ['assets/chunks/react.js', 'assets/chunks/Button.js'],
      ['/src/pages/Forge/ForgePage.tsx'],
    ),
    chunk('assets/chunks/Button.js', ['assets/chunks/icon.js']),
    chunk('assets/chunks/icon.js', []),
    // A step the page loads on demand: not needed before it paints.
    chunk(
      'assets/chunks/ForgeReview.js',
      ['assets/chunks/graph.js'],
      ['/src/pages/Forge/ForgeReview.tsx'],
    ),
    chunk('assets/chunks/forge.js', [], [englishModuleId('forge')]),
  ];
  const ids = (route: { module: string }): string[] => [`/src${route.module.slice(1)}.tsx`];

  it('finds a page whose id the bundler and the path module write with different slashes, as on Windows', () => {
    const windows = [
      chunk('assets/index.js', [], ['D:/a/sandforge/src/main.tsx']),
      chunk('assets/chunks/HomePage.js', [], ['D:/a/sandforge/src/pages/Home/HomePage.tsx']),
    ];

    const { manifest, unplaced } = pagePreloadManifest(
      [{ route: 'home', module: './pages/Home/HomePage', english: [] }],
      windows,
      () => ['D:\\a\\sandforge\\src\\pages\\Home\\HomePage.tsx'],
    );

    expect(unplaced).toEqual([]);
    expect(manifest).toEqual({ home: ['assets/chunks/HomePage.js'] });
  });

  it("lists what the panel bundle imports up front, the page's chunk and its imports, and its English", () => {
    const { manifest, unplaced } = pagePreloadManifest(
      [{ route: 'forge', module: './pages/Forge/ForgePage', english: ['forge', 'common'] }],
      chunks,
      ids,
    );

    expect(unplaced).toEqual([]);
    expect(manifest).toEqual({
      forge: [
        'assets/chunks/Button.js',
        'assets/chunks/ForgePage.js',
        'assets/chunks/forge.js',
        'assets/chunks/icon.js',
        'assets/chunks/react.js',
      ],
    });
  });

  it('says which route no chunk holds the page of', () => {
    const { unplaced } = pagePreloadManifest(
      [{ route: 'ghost', module: './pages/Ghost/GhostPage', english: [] }],
      chunks,
      ids,
    );

    expect(unplaced).toEqual(['the page of route "ghost" (./pages/Ghost/GhostPage)']);
  });
});

describe('what the pages share in one chunk', () => {
  const SRC = join(__dirname, '..');
  const written = (file: string): string => relative(SRC, file).replace(/\\/g, '/');

  /** The modules of `src` a file imports up front, followed through theirs. */
  const upFront = (file: string, seen = new Set<string>()): Set<string> => {
    if (seen.has(file)) return seen;
    seen.add(file);
    const imports = readFileSync(file, 'utf8').matchAll(
      /^(?:import|export)\s+(?!type\b)(?:[^;'"]*?\sfrom\s+)?'(\.[^']+)'/gm,
    );
    for (const [, spec] of imports) {
      const base = join(dirname(file), spec);
      const next = [`${base}.ts`, `${base}.tsx`, join(base, 'index.ts')].find((path) =>
        existsSync(path),
      );
      if (next) upFront(next, seen);
    }
    return seen;
  };
  const pages = pageRoutes(ROUTER).map(({ route, module }) => ({
    route,
    modules: new Set([...upFront(join(SRC, `${module}.tsx`))].map(written)),
  }));

  it('is what a page needs whole, one module of a list aside, or not at all', () => {
    expect(pages).toHaveLength(18);
    for (const [name, modules] of Object.entries(SHARED_BY_PAGES)) {
      const lacking = pages.map((page) => ({
        route: page.route,
        without: modules.filter((module) => !page.modules.has(module)),
      }));
      const none = lacking.filter(({ without }) => without.length === modules.length);
      const parsedForNothing = lacking.filter(
        ({ without }) => without.length > 1 && without.length < modules.length,
      );
      expect(parsedForNothing, name).toEqual([]);
      expect(none.map(({ route }) => route).sort(), name).toEqual(
        name === 'outcomes' ? ['help'] : ['ai', 'help'],
      );
    }
  });

  it('is told by the path of a module, whichever slash the machine writes', () => {
    for (const { src, slash } of [
      { src: '/work/webview/src', slash: '/' },
      { src: 'D:\\work\\webview\\src', slash: '\\' },
    ]) {
      const groups = sharedChunkGroups(src);
      expect(groups.map(({ name }) => name)).toEqual(Object.keys(SHARED_BY_PAGES));
      const requests = groups.find(({ name }) => name === 'requests');
      const at = (...parts: string[]): string => [src, ...parts].join(slash);
      expect(requests?.test(at('hooks', 'useBridgeQuery.ts'))).toBe(true);
      // The bundler writes a module's path with forward slashes on Windows too.
      expect(requests?.test(at('hooks', 'useBridgeQuery.ts').split('\\').join('/'))).toBe(true);
      expect(requests?.test(at('hooks', 'useBridgeQuery.test.ts'))).toBe(false);
      expect(requests?.test(at('utils', 'connectionWords.ts'))).toBe(false);
    }
  });
});
