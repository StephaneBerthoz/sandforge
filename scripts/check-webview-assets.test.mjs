/**
 * The asset gate reads the providers with a regular expression, and that is its
 * single point of failure: a shape it does not match is an asset it does not
 * check, and the gate passes. `check-webview-assets.mjs` guards the worst case
 * with a floor on how many paths it found — four, two bundles and two
 * stylesheets — but the floor cannot tell a shape it misreads from one it
 * misses.
 *
 * So the extractor is tested against the shapes the providers really use, and
 * against the ones it must not accept.
 *
 * Run: node --test scripts/check-webview-assets.test.mjs
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
  PAGES_THAT_VALIDATE,
  PAGE_FIRST_PAINT_BUDGET,
  PAGE_FIRST_PAINT_FILES,
  PAGE_FIRST_PAINT_FILES_BY_ROUTE,
  bundleEnglishLoaders,
  bundleFiles,
  chunkImports,
  collectRequested,
  englishLoaders,
  fileCountGaps,
  localeCodes,
  localeGaps,
  namespaceSentinels,
  namespacesHeld,
  panelRoutes,
  panelShellNamespaces,
  pieceGaps,
  preloadGaps,
  requestedAssets,
  routeFirstPaint,
  sectionMarks,
  shellEnglishOutsideBase,
  staticBundleFiles,
  zodGaps,
  zodJitlessVerdict,
} from './check-webview-assets.mjs';
import {
  packCatalogue,
  unpackCatalogue,
} from '../packages/extension/src/core/i18n/packedCatalogue.ts';
import { ENGLISH_PIECES } from '../packages/webview/src/i18n/englishPieces.ts';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const WEBVIEW_I18N = join(repoRoot, 'packages', 'webview', 'src', 'i18n');
const PROVIDERS = join(repoRoot, 'packages', 'extension', 'src', 'providers');

test('it reads the shape the panel manager uses', () => {
  const source = `
    const scriptUri = webview.asWebviewUri(
      joinPath(this.extensionUri, 'webview-dist', 'assets', 'index.js') as vscode.Uri,
    );
  `;
  assert.deepEqual(requestedAssets(source), ['assets/index.js']);
});

test('it reads the shape Oxfmt leaves when the call wraps', () => {
  const source = `
    const styleUri = webview.asWebviewUri(
      joinPath(
        this.extensionUri,
        'webview-dist',
        'assets',
        'sidepanel.css',
      ),
    );
  `;
  assert.deepEqual(requestedAssets(source), ['assets/sidepanel.css']);
});

test('it reads several paths from one file, in order', () => {
  const source = `
    joinPath(base, 'webview-dist', 'assets', 'index.js');
    joinPath(base, 'webview-dist', 'assets', 'style.css');
    joinPath(base, 'webview-dist', 'locales', 'fr.json');
  `;
  assert.deepEqual(requestedAssets(source), [
    'assets/index.js',
    'assets/style.css',
    'locales/fr.json',
  ]);
});

test('it ignores a join that is not under webview-dist', () => {
  const source = `
    joinPath(this.extensionUri, 'dist', 'extension.js');
    joinPath(this.extensionUri, 'resources', 'icon.png');
  `;
  assert.deepEqual(requestedAssets(source), []);
});

test('it does not invent a path from a computed segment', () => {
  // A name built at runtime cannot be checked against the file system, and
  // reporting it as a literal would fail the gate on a file that is fine. The
  // `requested.size < 4` floor is what catches a provider that moved to this
  // shape wholesale.
  const source = "joinPath(this.extensionUri, 'webview-dist', 'assets', `${name}.css`);";
  assert.deepEqual(requestedAssets(source), []);
});

test('it attributes each path to every file that asks for it', () => {
  const byPath = collectRequested([
    { file: 'a.ts', source: "joinPath(u, 'webview-dist', 'assets', 'style.css')" },
    { file: 'b.ts', source: "joinPath(u, 'webview-dist', 'assets', 'style.css')" },
    { file: 'c.ts', source: "joinPath(u, 'webview-dist', 'assets', 'index.js')" },
  ]);
  assert.deepEqual(byPath.get('assets/style.css'), ['a.ts', 'b.ts']);
  assert.deepEqual(byPath.get('assets/index.js'), ['c.ts']);
});

test('the providers on disk still use a shape it reads', () => {
  // The gate is worthless the day the providers resolve their assets some other
  // way, and it would go green rather than red. This is the tripwire: it names
  // the files that hold the calls today and the count they yield.
  const found = new Map();
  for (const name of readdirSync(PROVIDERS)) {
    if (!name.endsWith('.ts') || name.endsWith('.test.ts')) continue;
    const paths = requestedAssets(readFileSync(join(PROVIDERS, name), 'utf8'));
    if (paths.length > 0) found.set(name, paths.sort());
  }
  assert.deepEqual(
    [...found.keys()].sort(),
    ['SidebarViewProvider.ts', 'WebviewPanelManager.ts'],
    'the webview-dist paths moved out of the two providers the gate reads',
  );
  assert.deepEqual(found.get('WebviewPanelManager.ts'), [
    'assets/index.js',
    'assets/preload.json',
    'assets/style.css',
  ]);
  assert.deepEqual(found.get('SidebarViewProvider.ts'), [
    'assets/sidepanel.css',
    'assets/sidepanel.js',
  ]);
});

test('importing the gate judges no build, and running it does', () => {
  // This file imports the reader, and the check used to run on import: it
  // judged whatever build was on disk, from a test `validate` runs before
  // `pnpm build`. A tree never built failed there, a tree built earlier
  // passed on its old build, and neither said anything of this tree.
  const gate = join(repoRoot, 'scripts', 'check-webview-assets.mjs');
  const imported = spawnSync(
    process.execPath,
    ['--input-type=module', '-e', `await import(${JSON.stringify(pathToFileURL(gate).href)});`],
    { cwd: repoRoot, encoding: 'utf8' },
  );
  assert.equal(imported.status, 0, imported.stderr);
  assert.equal(`${imported.stdout}${imported.stderr}`, '');

  const run = spawnSync(process.execPath, [gate], { cwd: repoRoot, encoding: 'utf8' });
  assert.match(`${run.stdout}${run.stderr}`, /^(PASS|FAIL): /m);
});

test('it reads the imports a minified ES chunk writes, and no package name', () => {
  const source =
    'import{r as e,t}from"./chunks/rolldown-runtime-a1.js";import"./chunks/side-b2.js";' +
    'export{x as y}from"../shared-c3.js";import{createRoot as k}from"react-dom";' +
    'const p=()=>import(`./chunks/SeedPage-d4.js`),q=()=>import("./chunks/Forge-e5.js");';
  assert.deepEqual(chunkImports(source), [
    './chunks/rolldown-runtime-a1.js',
    './chunks/side-b2.js',
    '../shared-c3.js',
    './chunks/SeedPage-d4.js',
    './chunks/Forge-e5.js',
  ]);
});

test('it follows a bundle into the chunks its chunks import, and names a missing one with its importer', () => {
  const built = new Map([
    ['assets/index.js', 'import"./chunks/a.js";const p=()=>import(`./chunks/page.js`);'],
    ['assets/chunks/a.js', 'export const a=1;'],
    ['assets/chunks/page.js', 'import{a}from"./a.js";import"./lost.js";'],
  ]);
  const { files, missing } = bundleFiles('assets/index.js', (path) => built.get(path));
  assert.deepEqual(files.sort(), [
    'assets/chunks/a.js',
    'assets/chunks/lost.js',
    'assets/chunks/page.js',
    'assets/index.js',
  ]);
  assert.deepEqual([...missing], [['assets/chunks/lost.js', 'assets/chunks/page.js']]);
});

test('it requires the file holding zod to turn its compiler off', () => {
  const zod = 'var t=e(`$ZodType`,(n,r)=>{});';
  assert.deepEqual(
    zodJitlessVerdict(new Map([['assets/chunks/zod.js', `${zod}S({jitless:!0});`]])),
    { path: 'assets/chunks/zod.js', jitless: true },
  );
  // The call left in another file, which runs after the chunks it imports.
  assert.deepEqual(
    zodJitlessVerdict(
      new Map([
        ['assets/index.js', 'import"./chunks/zod.js";S({jitless:!0});'],
        ['assets/chunks/zod.js', zod],
      ]),
    ),
    { path: 'assets/chunks/zod.js', jitless: false },
  );
  assert.equal(zodJitlessVerdict(new Map([['assets/sidepanel.js', 'no schema here']])), undefined);
});

test('it reads what a panel parses up front: the static imports, not the chunks loaded on demand', () => {
  const built = new Map([
    [
      'assets/index.js',
      'import{a}from"./chunks/a.js";const l={forge:()=>import(`./chunks/forge.js`)};',
    ],
    ['assets/chunks/a.js', 'import"./b.js";export const a=1;'],
    ['assets/chunks/b.js', 'export const b=2;'],
    ['assets/chunks/forge.js', 'import"./b.js";export default {title:`Forge`};'],
  ]);
  assert.deepEqual(staticBundleFiles('assets/index.js', (path) => built.get(path)).sort(), [
    'assets/chunks/a.js',
    'assets/chunks/b.js',
    'assets/index.js',
  ]);
});

test('it finds a namespace by a plain sentence of its own, and the namespaces a build holds', () => {
  const catalogue = {
    common: { cancel: 'Cancel', shared: 'Something both namespaces say' },
    forge: {
      title: 'Forge',
      hint: 'Copy a real record and everything around it',
      quoted: 'A "quoted" sentence longer than the plain one is',
      shared: 'Something both namespaces say',
    },
    nav: { home: 'Home' },
  };
  const sentinels = namespaceSentinels(catalogue);
  // A sentence two namespaces share tells neither apart; a quoted one may be
  // escaped by the minifier; a namespace of short labels has none.
  assert.deepEqual([...sentinels], [['forge', 'Copy a real record and everything around it']]);
  assert.deepEqual(namespacesHeld(['x=`Copy a real record and everything around it`'], sentinels), [
    'forge',
  ]);
  assert.deepEqual(namespacesHeld(['x=`Cancel`'], sentinels), []);
  // A value of its own, under any quote the build writes it with; never the
  // same words inside a longer sentence of another namespace's chunk.
  assert.deepEqual(namespacesHeld(["x='Copy a real record and everything around it'"], sentinels), [
    'forge',
  ]);
  assert.deepEqual(namespacesHeld(['x="Copy a real record and everything around it"'], sentinels), [
    'forge',
  ]);
  assert.deepEqual(
    namespacesHeld(
      ['x=`Open Copy a real record and everything around it, then read on`'],
      sentinels,
    ),
    [],
  );
  assert.deepEqual(
    namespacesHeld(['x=`Copy a real record and everything around it · {{count}}`'], sentinels),
    [],
  );
});

test('it reads the namespaces the panel catalogue starts with', () => {
  const source = [
    "import { a11y, common, nav } from '../i18n/locales/en.json';",
    '',
    'export default { a11y, common, nav };',
  ].join('\n');
  assert.deepEqual(panelShellNamespaces(source), ['a11y', 'common', 'nav']);
  const onDisk = readFileSync(
    join(repoRoot, 'packages', 'webview', 'src', 'i18n', 'panelCatalogue.ts'),
    'utf8',
  );
  assert.ok(panelShellNamespaces(onDisk).includes('common'), 'the catalogue on disk is not read');
});

test('it reads the routes of the panel bundle as the minifier leaves them, a namespace object read too', () => {
  const source =
    'var Ao={home:L(()=>import(`./chunks/HomePage-a1.js`),`HomePage`,[`errors`,`status`]),' +
    'seed:L(()=>import(`./chunks/SeedPage-b2.js`).then(e=>e.t),`SeedPage`,[`seed`]),' +
    'ai:L(()=>import("./chunks/AIPage-c3.js"),"AIPage",["ai","errors"])};' +
    'var Wo=(0,A.lazy)(Ht(()=>import(`./chunks/WelcomePage-d4.js`).then(e=>({default:e.WelcomePage})),[`onboarding`]));';
  assert.deepEqual(panelRoutes(source), [
    {
      route: 'home',
      chunk: './chunks/HomePage-a1.js',
      page: 'HomePage',
      english: ['errors', 'status'],
    },
    { route: 'seed', chunk: './chunks/SeedPage-b2.js', page: 'SeedPage', english: ['seed'] },
    { route: 'ai', chunk: './chunks/AIPage-c3.js', page: 'AIPage', english: ['ai', 'errors'] },
  ]);
});

test('it reads the loaders of the English namespaces, and no route for one', () => {
  const source =
    'zt={forge:()=>import(`./chunks/forge-a1.js`),"a11y":()=>import("./chunks/a11y-b2.js")},' +
    'Ao={home:L(()=>import(`./chunks/HomePage-c3.js`),`HomePage`,[`errors`])};';
  assert.deepEqual(
    [...englishLoaders(source)],
    [
      ['forge', './chunks/forge-a1.js'],
      ['a11y', './chunks/a11y-b2.js'],
    ],
  );
});

test('it reads the pieces of a namespace a page names, their loaders, and weighs them with the page', () => {
  const source =
    'zt={sync:()=>import(`./chunks/sync-a1.js`),"sync-results":()=>import(`./chunks/sync-results-b2.js`)},' +
    'Ao={sync:L(()=>import(`./chunks/SyncPage-c3.js`),`SyncPage`,[`sync`,`sync-results`])};';
  const built = new Map([
    ['assets/index.js', source],
    ['assets/chunks/SyncPage-c3.js', 'p'.repeat(20)],
    ['assets/chunks/sync-a1.js', 's'.repeat(300)],
    ['assets/chunks/sync-results-b2.js', 'r'.repeat(5000)],
  ]);
  const read = (path) => built.get(path);
  const loaders = bundleEnglishLoaders('assets/index.js', read);
  assert.equal(loaders.get('sync-results'), './chunks/sync-results-b2.js');
  const [route] = panelRoutes(source);
  assert.deepEqual(route.english, ['sync', 'sync-results']);
  const paint = routeFirstPaint('assets/index.js', route, loaders, read);
  assert.equal(paint.sizes.get('assets/chunks/sync-results-b2.js'), 5000);
  assert.deepEqual(paint.unloaded, []);
  // Named by its namespace alone, the page parses none of the piece.
  const alone = routeFirstPaint('assets/index.js', { ...route, english: ['sync'] }, loaders, read);
  assert.equal(paint.bytes - alone.bytes, 5000);
});

test('it finds a section of a piece in a chunk other than its own, and one its own does not hold', () => {
  const catalogue = {
    sync: {
      title: 'Copy records from one org to another',
      written: { left: 'Records the target org refused' },
      related: { linked: 'Records linked to those written' },
    },
  };
  const pieces = { 'sync-results': ['written', 'related'] };
  const chunkOf = (name) => (name === 'sync-results' ? 'assets/chunks/results.js' : undefined);
  const gapsOf = (built, listed = pieces) =>
    pieceGaps(Object.keys(built), (path) => built[path], listed, catalogue, chunkOf);
  const written = 'w=`Records the target org refused`;';
  const related = 'r=`Records linked to those written`;';
  const title = 't=`Copy records from one org to another`;';
  assert.deepEqual(
    gapsOf({ 'assets/chunks/sync.js': title, 'assets/chunks/results.js': written + related }),
    [],
  );
  // Its namespace's chunk holds it too: the page parses it before it paints.
  const twice = gapsOf({
    'assets/chunks/sync.js': title + written,
    'assets/chunks/results.js': written + related,
  });
  assert.equal(twice.length, 1);
  assert.match(
    twice[0],
    /"sync\.written" is in assets\/chunks\/sync\.js, assets\/chunks\/results\.js/,
  );
  const lost = gapsOf({ 'assets/chunks/sync.js': title, 'assets/chunks/results.js': written });
  assert.equal(lost.length, 1);
  assert.match(lost[0], /"sync\.related" is in no file/);
  assert.match(
    gapsOf({ 'assets/chunks/sync.js': title }, { 'sync-other': ['written'] })[0],
    /no loader fetches "sync-other"/,
  );
});

test('a chunk that spells one sentence of a section does not hold the section', () => {
  // The extension's words of a certificate, read back to be said in another
  // language, are those of the page's: the sentence alone, never the section.
  const listed = { 'errors-told': ['certificate'] };
  const catalogue = {
    errors: {
      certificate: {
        named: 'The certificate of the org is not trusted',
        action: 'Add its authority to those Node reads',
      },
      locked: { action: 'Send the record again in a moment' },
    },
  };
  const named = 'n=`The certificate of the org is not trusted`;';
  const action = 'a=`Add its authority to those Node reads`;';
  const gapsOf = (built) =>
    pieceGaps(
      Object.keys(built),
      (path) => built[path],
      listed,
      catalogue,
      () => 'assets/chunks/told.js',
    );
  assert.deepEqual(
    gapsOf({ 'assets/chunks/told.js': named + action, 'assets/chunks/notes.js': named }),
    [],
  );
  assert.equal(
    gapsOf({ 'assets/chunks/told.js': named + action, 'assets/chunks/notes.js': named + action })
      .length,
    1,
  );
});

test('it tells each section of a piece by a stretch of its own, but those of single words', () => {
  assert.deepEqual(
    [
      ...sectionMarks({
        sync: {
          title: 'Copy records from one org to another',
          written: { line: '{{count}} records refused “for good” by the target org, one by one' },
          status: { done: 'Done' },
        },
        // The same words in a sentence of another section tell neither apart.
        seed: { refused: { line: 'Rows refused, one by one: by the target org, one by one' } },
      }),
    ],
    [
      ['sync.title', ['Copy records from one org to another']],
      ['seed.refused', ['Rows refused, one by one']],
    ],
  );
  const marks = sectionMarks(
    JSON.parse(readFileSync(join(WEBVIEW_I18N, 'locales', 'en.json'), 'utf8')),
  );
  const listed = Object.entries(ENGLISH_PIECES).flatMap(([piece, sections]) =>
    sections.map((section) => `${piece.split('-')[0]}.${section}`),
  );
  assert.deepEqual(
    listed.filter((section) => !marks.has(section)),
    ['dataops.backupStatus', 'dataops.frameworks', 'dataops.ruleTypes'],
  );
});

test('it reads the loaders where the bundler put them, a chunk the bundle imports up front included', () => {
  // Imported by a step Forge loads on demand too, the loaders left the bundle
  // for a chunk of their own: read from the bundle alone, no page had English.
  const built = new Map([
    ['assets/index.js', 'import{t as e}from"./chunks/englishNamespaces-a1.js";'],
    [
      'assets/chunks/englishNamespaces-a1.js',
      'const n={forge:()=>import("./forge-b2.js"),forgeRun:()=>import("./forgeRun-c3.js")};',
    ],
    ['assets/chunks/StepLoadedLater.js', 'x={sync:()=>import("./sync-d4.js")};'],
  ]);
  assert.deepEqual(
    [...bundleEnglishLoaders('assets/index.js', (path) => built.get(path))],
    [
      ['forge', './chunks/forge-b2.js'],
      ['forgeRun', './chunks/forgeRun-c3.js'],
    ],
  );
});

test('it weighs what a page parses before it paints: the base, its chunk, its English, once each', () => {
  const built = new Map([
    ['assets/index.js', 'import"./chunks/react.js";'],
    ['assets/chunks/react.js', 'x'.repeat(100)],
    ['assets/chunks/Page.js', 'import"./react.js";import"./chart.js";' + 'p'.repeat(20)],
    ['assets/chunks/chart.js', 'c'.repeat(300)],
    // A chunk the page loads on demand weighs nothing on its first paint.
    ['assets/chunks/Lazy.js', 'l'.repeat(5000)],
    ['assets/chunks/forge.js', 'export default{}'],
  ]);
  const read = (path) => built.get(path);
  const loaders = new Map([['forge', './chunks/forge.js']]);
  const paint = routeFirstPaint(
    'assets/index.js',
    { route: 'forge', chunk: './chunks/Page.js', page: 'Page', english: ['forge', 'nowhere'] },
    loaders,
    read,
  );
  assert.deepEqual(paint.files.sort(), [
    'assets/chunks/Page.js',
    'assets/chunks/chart.js',
    'assets/chunks/forge.js',
    'assets/chunks/react.js',
    'assets/index.js',
  ]);
  const expected = paint.files.reduce((total, path) => total + Buffer.byteLength(read(path)), 0);
  assert.equal(paint.bytes, expected);
  assert.deepEqual(paint.unloaded, ['nowhere']);
});

test('it finds a namespace every panel starts with in a chunk outside the base, and only there', () => {
  const sentinels = new Map([
    ['common', 'Type the name of the org to confirm'],
    ['forge', 'Copy a real record and everything around it'],
  ]);
  const built = new Map([
    ['assets/index.js', 'x=`Type the name of the org to confirm`'],
    ['assets/chunks/common-a1.js', 'export default{t:`Type the name of the org to confirm`}'],
    [
      'assets/chunks/forge-b2.js',
      'export default{t:`Copy a real record and everything around it`}',
    ],
  ]);
  assert.deepEqual(
    shellEnglishOutsideBase(
      ['assets/index.js', 'assets/chunks/common-a1.js', 'assets/chunks/forge-b2.js'],
      ['assets/index.js'],
      (path) => built.get(path),
      sentinels,
      ['common'],
    ),
    [{ namespace: 'common', path: 'assets/chunks/common-a1.js' }],
  );
});

/*
 * One limit for every page, set by Sync at 85 files, let Home climb back from
 * 40 to 89, 49 of the 64 files it no longer fetches, and the check passed.
 */
test('Home may fetch no more than 45 files before it paints, where Sync, whose first screen draws more, may fetch 90', () => {
  assert.equal(PAGE_FIRST_PAINT_FILES, 45);
  assert.deepEqual(Object.fromEntries(PAGE_FIRST_PAINT_FILES_BY_ROUTE), {
    sync: 90,
    autopilot: 68,
    dataops: 54,
  });
  /** A page's files before it paints: `count` of them, the first `small` under 1 kB. */
  const page = (route, count, small) => ({
    route,
    sizes: new Map(
      Array.from({ length: count }, (_, i) => [`assets/chunks/f${i}.js`, i < small ? 300 : 4000]),
    ),
  });
  const others = [page('help', 45, 5), page('autopilot', 63, 27), page('dataops', 49, 17)];

  const gaps = fileCountGaps([page('home', 50, 20), page('sync', 85, 37), ...others]);
  assert.equal(gaps.length, 1, gaps.join('\n'));
  assert.match(gaps[0], /"home" page fetches 50 files before it paints, past the 45 it may/);
  assert.match(gaps[0], /20 of them under 1 kB/);
  // What cures it, and not a group of what a few pages share, which made the others heavier.
  assert.match(gaps[0], /Load what its first screen does not draw once it is asked for/);
  assert.match(gaps[0], /No chunk group for what a few pages share/);

  const later = fileCountGaps([page('home', 45, 5), page('sync', 91, 37), ...others]);
  assert.equal(later.length, 1, later.join('\n'));
  assert.match(later[0], /"sync" page fetches 91 files before it paints, past the 90 it may/);

  // A page no route of which has a limit of its own is held to the one given.
  assert.equal(fileCountGaps([page('home', 4, 1)], 3, new Map()).length, 1);
  assert.equal(fileCountGaps([page('home', 4, 1)], 3, new Map([['home', 4]])).length, 0);
});

test('a page may parse no more than 960 kB before it paints, and only Migration may parse zod', () => {
  assert.equal(PAGE_FIRST_PAINT_BUDGET, 960_000);
  assert.deepEqual([...PAGES_THAT_VALIDATE.keys()].sort(), ['migration']);
  assert.ok(
    !PAGES_THAT_VALIDATE.has('automation'),
    'Automation fetches the rules of pipeline steps, zod and their schemas with them, once it has painted, and before only for a step whose verdict reads them',
  );
  assert.ok(!PAGES_THAT_VALIDATE.has('home'), 'Home reads a record id, and validates nothing');
  assert.ok(
    !PAGES_THAT_VALIDATE.has('forge'),
    "Forge reads its filter, a run's progress and its stop without zod, and a template file with the reader a dropped file brings",
  );
  assert.ok(
    !PAGES_THAT_VALIDATE.has('dataops'),
    'DataOps opens on Masking, a chunk of its own beside whose constants the template schema is built, fetched once the page has painted',
  );
});

/*
 * DataOps was on the list from its first day (1.64.0), and parsed zod's 97 kB
 * before it painted though nothing it ran there checked a value against a
 * schema: a list held to nothing in the build let it through.
 */
test('it lets a page parse zod only where it is listed and checks a value against a schema before it paints', () => {
  const built = new Map([
    // zod's own chunk defines the checks, and calls them inside itself.
    ['assets/chunks/zod.js', 'var t=e(`$ZodType`,()=>{});o.safeParse=(n)=>i.safeParse(o,n);'],
    ['assets/chunks/Form.js', 'import"./zod.js";const r=s.safeParse(v);'],
    ['assets/chunks/Plain.js', 'const r=JSON.parse(v);'],
  ]);
  const read = (path) => built.get(path);
  const validating = new Map([
    ['forge', 'a filter typed in'],
    ['dataops', 'a masking template'],
    ['migration', 'the configuration edited'],
    ['ghost', 'nothing'],
  ]);
  const gaps = zodGaps(
    [
      { route: 'forge', files: ['assets/chunks/zod.js', 'assets/chunks/Form.js'] },
      { route: 'home', files: ['assets/chunks/zod.js', 'assets/chunks/Plain.js'] },
      { route: 'dataops', files: ['assets/chunks/zod.js', 'assets/chunks/Plain.js'] },
      { route: 'migration', files: ['assets/chunks/Plain.js'] },
      { route: 'help', files: ['assets/chunks/Plain.js'] },
    ],
    read,
    validating,
  );
  assert.equal(gaps.length, 4, gaps.join('\n'));
  assert.match(gaps[0], /^the "home" page parses zod \(assets\/chunks\/zod\.js\) before it paints/);
  // Listed, zod parsed, and only zod's own chunk and a JSON.parse call a check.
  assert.match(
    gaps[1],
    /PAGES_THAT_VALIDATE lets the "dataops" page parse zod for a masking template, and nothing it parses before it paints checks a value against a schema/,
  );
  // Listed, and neither zod nor a check is left: the entry is stale.
  assert.match(
    gaps[2],
    /lets the "migration" page parse zod for the configuration edited, and nothing/,
  );
  assert.match(gaps[3], /PAGES_THAT_VALIDATE names "ghost", which is no route of the panel/);
});

test('the English catalogue gives most of its namespaces a sentence to be found by', () => {
  const en = JSON.parse(
    readFileSync(
      join(repoRoot, 'packages', 'webview', 'src', 'i18n', 'locales', 'en.json'),
      'utf8',
    ),
  );
  const sentinels = namespaceSentinels(en);
  assert.ok(
    sentinels.size >= 25,
    `only ${sentinels.size} of ${Object.keys(en).length} namespaces can be found in a build`,
  );
  // The big ones, whose place in the build the check is for.
  for (const namespace of ['forge', 'onboarding', 'errors', 'sync', 'seed', 'dataops']) {
    assert.ok(sentinels.has(namespace), `no sentence finds "${namespace}"`);
  }
});

test("it finds where the build's preload list and its own reading of the build differ", () => {
  const expected = new Map([
    ['forge', ['assets/chunks/ForgePage.js', 'assets/chunks/react.js']],
    ['home', ['assets/chunks/HomePage.js']],
  ]);

  assert.deepEqual(
    preloadGaps(
      {
        forge: ['assets/chunks/ForgePage.js', 'assets/chunks/react.js'],
        home: ['assets/chunks/HomePage.js'],
      },
      expected,
    ),
    [],
  );
  const gaps = preloadGaps(
    { forge: ['assets/chunks/ForgePage.js', 'assets/chunks/Old.js'], ghost: [] },
    expected,
  );
  assert.equal(gaps.length, 4);
  assert.match(gaps[0], /leaves out 1 file\(s\) the "forge" page needs .*react\.js/);
  assert.match(gaps[1], /names 1 file\(s\) the "forge" page does not need .*Old\.js/);
  assert.match(gaps[2], /lists nothing for the "home" page/);
  assert.match(gaps[3], /lists "ghost", no route of the panel/);
  assert.deepEqual(preloadGaps(['assets/index.js'], expected), [
    'assets/preload.json is not a list by route',
  ]);
});

/*
 * The package check counted the locale files and read none: a build left over
 * from another tree shipped a French whose values follow other keys, every
 * panel fell back to English, and the check passed.
 */
test('it reads the languages a package carries, and refuses one that is missing, follows other keys or holds other texts', () => {
  const english = { nav: { seed: 'Seed', forge: 'Forge' }, common: { cancel: 'Cancel' } };
  const french = { nav: { seed: 'Semer', forge: 'Forger' }, common: { cancel: 'Annuler' } };
  const sources = { en: english, fr: french };
  const packageOf = (en, fr) => ({
    'locales/en.json': JSON.stringify(en),
    'locales/fr.json': JSON.stringify(packCatalogue(en, fr)),
  });
  const gapsOf = (files) =>
    localeGaps('the package', ['en', 'fr'], {
      packaged: (path) => files[path],
      source: (code) => sources[code],
      unpack: unpackCatalogue,
    });

  assert.deepEqual(gapsOf(packageOf(english, french)), []);

  // The French of another build beside this one's English: other keys.
  const olderEnglish = { nav: { seed: 'Seed' }, common: { cancel: 'Cancel' } };
  const olderFrench = { nav: { seed: 'Semer' }, common: { cancel: 'Annuler' } };
  const older = packageOf(olderEnglish, olderFrench);
  const stale = gapsOf({
    ...packageOf(english, french),
    'locales/fr.json': older['locales/fr.json'],
  });
  assert.equal(stale.length, 1, stale.join('\n'));
  assert.match(stale[0], /^the package holds a locales\/fr\.json .*does not follow the keys/);

  // Both of another build: they go together, and hold none of the new texts.
  const both = gapsOf(older);
  assert.equal(both.length, 2, both.join('\n'));
  assert.match(both[0], /locales\/en\.json .* first at nav\.forge/);
  assert.match(both[1], /locales\/fr\.json .* first at nav\.forge/);

  // Same keys, another word.
  const reworded = gapsOf(
    packageOf(english, { ...french, nav: { seed: 'Semer', forge: 'La forge' } }),
  );
  assert.deepEqual(reworded.length, 1);
  assert.match(reworded[0], /locales\/fr\.json .* first at nav\.forge/);

  const lost = gapsOf({ 'locales/en.json': JSON.stringify(english) });
  assert.equal(lost.length, 1);
  assert.match(lost[0], /^the package has no locales\/fr\.json/);
  // Without English no other language has its keys: said once, for English.
  assert.equal(gapsOf({}).length, 1);
});

test('it reads the languages of the whitelist the extension serves', () => {
  const codes = localeCodes(
    readFileSync(
      join(repoRoot, 'packages', 'extension', 'src', 'core', 'i18n', 'localeBundles.ts'),
      'utf8',
    ),
  );
  const onDisk = readdirSync(join(repoRoot, 'packages', 'webview', 'src', 'i18n', 'locales'))
    .filter((name) => name.endsWith('.json'))
    .map((name) => name.replace(/\.json$/, ''));
  assert.deepEqual([...codes].sort(), onDisk.sort());
  assert.throws(() => localeCodes('nothing here'), /SUPPORTED_LOCALE_CODES/);
});
