/**
 * Every file the webview shell links to has to be a file the build produced.
 *
 * The HTML shell is assembled in the extension and the assets are emitted by
 * Vite, and nothing used to tie the two together. 1.23.0 shipped with the two
 * `<link rel="stylesheet">` tags pointing at `assets/style.css` and
 * `assets/sidepanel.css` while the build emitted a single `assets/webview.css`
 * — Vite 6 names the lib-mode stylesheet after the package, where Vite 5 named
 * it `style.css`. Both links 404'd, so every panel and the sidebar rendered
 * with no CSS at all: default button borders, the skip link visible, labels
 * with no spacing between them. Every gate passed. The unit tests mock
 * `vscode` and assert the shape of the HTML, the E2E suite loads the Vite
 * build directly rather than through the extension, and the VSIX payload
 * checks looked for the locale bundles and the lazy chunks, not for the
 * stylesheets.
 *
 * So this reads the paths out of the providers and asks the file system:
 *
 *  - every `webview-dist/assets/...` path the extension resolves exists in the
 *    built `webview-dist` and is not empty;
 *  - at least four of them are found (two bundles, two stylesheets), so a
 *    refactor that moves the calls out of reach fails here instead of checking
 *    nothing;
 *  - the panel and the sidebar link different stylesheets. Both Vite passes
 *    write into one `dist`, so one name for both means the second pass
 *    overwrites the first and the panels get the sidebar's CSS;
 *  - every chunk a bundle imports, statically or on demand, and every chunk
 *    those import, is in the build too. The panel bundle is an ES module that
 *    loads each page as a chunk with a hashed name the providers never spell
 *    out: a chunk the build or the VSIX lost is a page that never opens, and
 *    nothing else would say so;
 *  - the file that holds zod also turns its compiler off (`jitless`). zod
 *    probes `new Function` as each schema is built, which the webview CSP
 *    reports as a `script-src eval` violation. A chunk's imports run before
 *    it, so a call left in index.js ran after the schemas its chunks built;
 *  - what every panel parses before its page — the panel bundle and the
 *    chunks it imports up front — holds neither zod nor the English of a
 *    namespace `src/i18n/panelCatalogue.ts` leaves out, and holds the ones it
 *    names; every namespace is in some file the panel loads. Each namespace
 *    is found by its longest plain sentence. The base held both, 380 kB of
 *    the 874 every panel parsed, and every source-level test passed. The
 *    pieces of a namespace that load apart from it
 *    (`src/i18n/englishPieces.ts`) are read as namespaces are;
 *  - each section of those pieces is in the chunk of its piece, and in no
 *    other: one its namespace's chunk held too would be parsed before the page
 *    paints all the same;
 *  - the namespaces every panel starts with have no loader and are in no
 *    chunk outside that base: their chunks were built and shipped, and never
 *    fetched;
 *  - what each page parses before it paints — that base, the page's chunk
 *    and what it imports up front, the English its route names — stays within
 *    PAGE_FIRST_PAINT_BUDGET, and holds zod only on a page that checks
 *    something against a schema before it paints (PAGES_THAT_VALIDATE), which
 *    a page listed proves by calling a schema's check there. Forge parsed
 *    1.4 MB before its first step, Home zod for a record id, DataOps zod for a
 *    tab it does not open on;
 *  - and is fetched in no more than PAGE_FIRST_PAINT_FILES files, or the
 *    limit PAGE_FIRST_PAINT_FILES_BY_ROUTE gives the page. In a VS Code
 *    webview each file is a request the editor relays, and Home fetched 104
 *    files before it painted, 59 of them under 1 kB;
 *  - the list of what each page needs before it paints, which the build
 *    writes (`assets/preload.json`) and the panel's shell links for the
 *    webview to fetch at once, names for each route exactly the files this
 *    reading of the build finds: a file it leaves out is fetched one round
 *    later, and one it names in excess is fetched for nothing;
 *  - each language the extension serves is in the build, its values follow the
 *    keys of the English beside them, and it is the catalogue of this tree. A
 *    `webview-dist` left over from another tree gives a language whose values
 *    follow other keys: every panel falls back to English, and no error shows;
 *  - with `--vsix`, every one of those paths is in `sandforge.vsix` too, and
 *    its languages are read as the build's are. The
 *    VSIX is what a user installs, and `.vscodeignore` can drop a file the
 *    build produced. It is a flag rather than "check it if it is there"
 *    because a VSIX left over from an earlier run says nothing about this
 *    tree: only a caller that just packaged one knows it is current, and a
 *    caller that passes the flag and finds no VSIX fails.
 *
 * Runs after a build — `pnpm check:webview-assets`, wired into `validate`
 * after `pnpm build`, and with `--vsix` at the end of `package` and in
 * `pre-publish-check.sh`, so it always judges a real build instead of skipping
 * when there is none.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { dirname, join, posix, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PROVIDERS_DIR = join('packages', 'extension', 'src', 'providers');
const BUILT_DIR = join('packages', 'extension', 'webview-dist');
const VSIX = 'sandforge.vsix';

/**
 * The `webview-dist` paths a source file resolves, as posix paths relative to
 * `webview-dist`.
 *
 * Matches the one form the providers use: `joinPath(<base>, 'webview-dist',
 * 'assets', 'index.js')`, with any amount of whitespace or newlines between
 * the parts and an optional trailing comma — which is what Oxfmt writes as
 * soon as the call wraps over several lines, and what this missed until its
 * own test tried the wrapped shape.
 */
export function requestedAssets(source) {
  const call = /joinPath\(\s*[^,]+,\s*'webview-dist'\s*,\s*((?:'[^']+'\s*,\s*)*'[^']+')\s*,?\s*\)/g;
  const found = [];
  for (const match of source.matchAll(call)) {
    found.push([...match[1].matchAll(/'([^']+)'/g)].map((part) => part[1]).join('/'));
  }
  return found;
}

function providerSources() {
  const dir = join(repoRoot, PROVIDERS_DIR);
  return readdirSync(dir)
    .filter((name) => name.endsWith('.ts') && !name.endsWith('.test.ts'))
    .map((name) => ({
      file: join(PROVIDERS_DIR, name),
      source: readFileSync(join(dir, name), 'utf8'),
    }));
}

/**
 * The relative modules a built script imports: `import … from "./x.js"`,
 * `import "./x.js"`, `export … from "./x.js"` and `import("./x.js")`, the last
 * with any of the three quotes a minifier writes. Bare specifiers (an npm
 * package) are not files of the build and are left out.
 */
export function chunkImports(source) {
  const found = [];
  const staticForm =
    /(?:^|[;}\s])(?:import|export)\s*(?:[^'"`()]*?\bfrom\s*)?(['"])(\.{1,2}\/[^'"`]+)\1/g;
  const dynamicForm = /\bimport\(\s*(['"`])(\.{1,2}\/[^'"`]+)\1\s*\)/g;
  for (const match of source.matchAll(staticForm)) found.push(match[2]);
  for (const match of source.matchAll(dynamicForm)) found.push(match[2]);
  return found;
}

/**
 * Every file a bundle loads, as posix paths relative to `webview-dist`: the
 * bundle and the chunks it imports, followed through the chunks they import.
 * A file the build does not hold is listed too, for the caller to report.
 *
 * @param entry - The bundle, e.g. `assets/index.js`.
 * @param read - Reads a path relative to `webview-dist`; undefined when absent.
 */
export function bundleFiles(entry, read) {
  const seen = new Set();
  const missing = new Map();
  const queue = [entry];
  while (queue.length > 0) {
    const path = queue.shift();
    if (seen.has(path)) continue;
    seen.add(path);
    const source = read(path);
    if (source === undefined) continue;
    for (const specifier of chunkImports(source)) {
      const target = posix.normalize(posix.join(posix.dirname(path), specifier));
      if (read(target) === undefined && !missing.has(target)) missing.set(target, path);
      queue.push(target);
    }
  }
  return { files: [...seen], missing };
}

/**
 * Whether the file of `files` that defines zod's schema classes also turns
 * zod's compiler off. Undefined when no file holds zod.
 *
 * @param files - Map of path to source.
 */
export function zodJitlessVerdict(files) {
  // The name zod gives its base schema class, a string any minifier keeps.
  const zodFile = [...files].find(([, source]) => /["'`]\$ZodType["'`]/.test(source));
  if (!zodFile) return undefined;
  const [path, source] = zodFile;
  return { path, jitless: /jitless\s*:\s*(?:!0|true)\b/.test(source) };
}

/**
 * What every panel parses before its page can paint: the panel bundle and the
 * chunks it imports statically, followed through theirs. A chunk loaded on
 * demand — a page, a namespace of the English catalogue — is parsed only by
 * the panel that asks for it.
 *
 * @param entry - The bundle, e.g. `assets/index.js`.
 * @param read - Reads a path relative to `webview-dist`; undefined when absent.
 */
export function staticBundleFiles(entry, read) {
  const seen = new Set();
  const queue = [entry];
  while (queue.length > 0) {
    const path = queue.shift();
    if (seen.has(path)) continue;
    const source = read(path);
    if (source === undefined) continue;
    seen.add(path);
    const dynamic = new Set(
      [...source.matchAll(/\bimport\(\s*(['"`])(\.{1,2}\/[^'"`]+)\1\s*\)/g)].map((m) => m[2]),
    );
    for (const specifier of chunkImports(source)) {
      if (dynamic.has(specifier)) continue;
      queue.push(posix.normalize(posix.join(posix.dirname(path), specifier)));
    }
  }
  return [...seen];
}

/**
 * A string of each namespace of a catalogue that a build can be searched
 * for: its longest value written in plain words, which a minifier leaves as
 * it is, and which no other namespace holds. Namespaces with no such value
 * (a few short labels) are left out.
 *
 * @param catalogue - A locale catalogue, keyed by namespace.
 */
export function namespaceSentinels(catalogue) {
  const strings = (node) =>
    typeof node === 'string'
      ? [node]
      : node && typeof node === 'object'
        ? Object.values(node).flatMap(strings)
        : [];
  const byNamespace = new Map(
    Object.entries(catalogue).map(([namespace, node]) => [namespace, strings(node)]),
  );
  const sentinels = new Map();
  for (const [namespace, values] of byNamespace) {
    const elsewhere = new Set(
      [...byNamespace].filter(([other]) => other !== namespace).flatMap(([, own]) => own),
    );
    const plain = values
      .filter((value) => /^[A-Za-z][A-Za-z0-9 ,.()-]{15,}$/.test(value) && !elsewhere.has(value))
      .sort((a, b) => b.length - a.length);
    if (plain.length > 0) sentinels.set(namespace, plain[0]);
  }
  return sentinels;
}

/**
 * The runs of plain characters found in one section of the catalogue and in no
 * other, by section, the longest first: stretches of its sentences, between
 * what fills them in and what a minifier may escape. A section of single words
 * has none.
 *
 * @param catalogue - The English catalogue.
 */
export function sectionMarks(catalogue) {
  const texts = (node) =>
    typeof node === 'string' ? [node] : Object.values(node ?? {}).flatMap(texts);
  const sections = Object.entries(catalogue).flatMap(([namespace, strings]) =>
    Object.entries(strings).map(([section, node]) => [`${namespace}.${section}`, texts(node)]),
  );
  const whole = sections.map(([name, own]) => [name, own.join('\n')]);
  const marks = new Map();
  for (const [name, own] of sections) {
    const runs = own
      .flatMap((text) => text.match(/[A-Za-z0-9 ,.()-]{20,}/g) ?? [])
      .sort((a, b) => b.length - a.length)
      .filter((run) => !whole.some(([other, text]) => other !== name && text.includes(run)));
    if (runs.length > 0) marks.set(name, [...new Set(runs)]);
  }
  return marks;
}

/**
 * The sections of the pieces that a chunk other than their piece's holds, or
 * that their piece's does not. A chunk holds a section when it holds each of
 * its marks ({@link sectionMarks}): one sentence of it may be the extension's
 * too, which a chunk that reads it back spells. A section without a mark of its
 * own is not told.
 *
 * @param paths - The built files.
 * @param read - Reads a path relative to `webview-dist`.
 * @param pieces - Each piece with its sections, as ENGLISH_PIECES.
 * @param catalogue - The English catalogue.
 * @param chunkOf - The chunk a loader fetches for a piece, relative to `webview-dist`.
 * @returns One sentence per section out of its place.
 */
export function pieceGaps(paths, read, pieces, catalogue, chunkOf) {
  const marks = sectionMarks(catalogue);
  return Object.entries(pieces).flatMap(([piece, names]) => {
    const chunk = chunkOf(piece);
    if (chunk === undefined) return [`no loader fetches "${piece}", a piece of the English`];
    return names.flatMap((name) => {
      const section = `${piece.split('-')[0]}.${name}`;
      const own = marks.get(section);
      if (own === undefined) return [];
      const holding = paths.filter((path) => {
        const text = read(path) ?? '';
        return own.every((mark) => text.includes(mark));
      });
      return holding.length === 1 && holding[0] === chunk
        ? []
        : [
            `the English of "${section}" is in ${holding.join(', ') || 'no file'}, and loads with ` +
              `"${piece}", whose chunk is ${chunk}: a section of a piece is in that chunk alone`,
          ];
    });
  });
}

/**
 * The namespaces whose sentinel one of `sources` holds.
 *
 * @param sources - The built files' sources.
 * @param sentinels - From {@link namespaceSentinels}.
 */
export function namespacesHeld(sources, sentinels) {
  // A value of its own, between the quotes the build writes it with: the same
  // words inside a longer sentence of another namespace say nothing of this one.
  const quoted = (sentinel) => ['`', '"', "'"].map((quote) => `${quote}${sentinel}${quote}`);
  return [...sentinels]
    .filter(([, sentinel]) =>
      sources.some((source) => quoted(sentinel).some((literal) => source.includes(literal))),
    )
    .map(([namespace]) => namespace)
    .sort();
}

/** The namespaces of the English catalogue a panel starts with (src/i18n/panelCatalogue.ts). */
export function panelShellNamespaces(source) {
  const body = /export\s+default\s*\{([^}]*)\}/.exec(source);
  return body
    ? body[1]
        .split(',')
        .map((name) => name.trim())
        .filter(Boolean)
        .sort()
    : [];
}

/**
 * The most a page may parse before it paints, in bytes: the panel bundle and
 * the chunks it imports up front, the page's chunk and the chunks that one
 * imports, and the English its route names (PanelRouter's `page` calls).
 *
 * Forge parsed 1.4 MB before its input step painted, Reports 1.2 MB before
 * its Executions tab, Monitor and Sync more than 1.1 MB: libraries their
 * first screen does not draw (Recharts, React Flow), zod for a constant, and
 * whole namespaces of English for a few words. 900 kB is what every page
 * reached once those came on demand, Sync the heaviest at 882 kB. Raised to
 * 950 kB in 1.73.0, when Frozen's removal came to read and mute the target's
 * automation (909 kB), and to 1 MB in 1.74.0, when DataOps came to read the
 * org's automation as it masks, restores and cleans up (951 kB): what grows
 * the budget is what a page draws on its first screen, never a library it
 * does not.
 *
 * Lowered to 970 kB in 1.89.0. Sync had reached 980.7 kB and DataOps 977.7
 * with English borrowed whole from other pages for a few of their words:
 * Recovery's 18 kB for the line on the integrations that still call
 * production, Migration's 9.5 kB for the name of a saved configuration and
 * two org pickers, a Forge run's 96 kB and a removal's 37 kB for Verify the
 * masking and the automation listing. Those words now live in the namespaces
 * the pages share (`productionEndpoints`, `syncParts`, `dataops`,
 * `orgAutomation`), and the budget comes down with them.
 *
 * Lowered to 960 kB in the same release, once Automation came down from
 * 960.5 kB to 824 by fetching zod and the rules of pipeline steps after it
 * paints (PAGES_THAT_VALIDATE). Under 970 kB, Automation had 9.5 kB of room:
 * 10 kB more in the panel bundle every page parses would have failed this
 * check on a page no change had touched. Sync, then the heaviest at 951 kB,
 * stayed below 960, and Automation as it was fails it.
 */
export const PAGE_FIRST_PAINT_BUDGET = 960_000;

/**
 * The most files a page may fetch before it paints, the panel bundle
 * included: the files PAGE_FIRST_PAINT_BUDGET weighs.
 *
 * Each file is a request the webview's service worker relays to the editor
 * and back. The bundler made a chunk of each set of pages and parts sharing a
 * module, so Home fetched 104 files before it painted, 59 of them under
 * 1 kB, and Sync 148, 67 of them the panel bundle and what it imports up
 * front, the same for every page. What the panel bundle and the pages share
 * up front is one chunk now (vite.config.ts `shell`): Home fetched 40, and in
 * a headless VS Code Home painted 160 ms sooner, Seed 130 and Sync 130
 * (medians of three windows, first open). One limit for all, set by Sync, let
 * Home climb back to 89.
 *
 * What nearly every page imports past the shell, seven files, is two chunks
 * (packages/webview/src/build/pagePreload.ts `SHARED_BY_PAGES`), since Forge,
 * Frozen and Seed came to this limit: every page but those of
 * PAGE_FIRST_PAINT_FILES_BY_ROUTE fetches 40 or fewer.
 */
export const PAGE_FIRST_PAINT_FILES = 45;

/**
 * The pages whose first screen fetches more files than PAGE_FIRST_PAINT_FILES,
 * each with the most it may, five above what it fetches: Sync 85, Autopilot
 * 63 and DataOps 49. Their first screen draws parts other pages draw too (a
 * run's results, the automation muted for a run, the checkpoint before one,
 * a removal's automation), each a chunk the bundler keeps for the pages that
 * share it.
 */
export const PAGE_FIRST_PAINT_FILES_BY_ROUTE = new Map([
  ['sync', 90],
  ['autopilot', 68],
  ['dataops', 54],
]);

/**
 * The pages that fetch more files before they paint than they may, each
 * said with how many and how many of those are under 1 kB.
 *
 * @param paints - Each route with the size of each file it fetches before it
 *   paints ({@link routeFirstPaint}'s `sizes`).
 * @param limit - The most a page may fetch, PAGE_FIRST_PAINT_FILES.
 * @param byRoute - The pages with a limit of their own, as
 *   PAGE_FIRST_PAINT_FILES_BY_ROUTE.
 * @returns One sentence per page past its limit.
 */
export function fileCountGaps(
  paints,
  limit = PAGE_FIRST_PAINT_FILES,
  byRoute = PAGE_FIRST_PAINT_FILES_BY_ROUTE,
) {
  return paints
    .map((paint) => ({ ...paint, most: byRoute.get(paint.route) ?? limit }))
    .filter(({ sizes, most }) => sizes.size > most)
    .map(({ route, sizes, most }) => {
      const small = [...sizes.values()].filter((size) => size < 1000).length;
      return (
        `the "${route}" page fetches ${sizes.size} files before it paints, past the ${most} it ` +
        `may, ${small} of them under 1 kB: each is a request the editor relays. Load what its ` +
        'first screen does not draw once it is asked for (packages/webview/src/utils/loadOnce.ts), ' +
        'or keep a module no other page needs in the page. No chunk group for what a few pages ' +
        'share (vite.config.ts codeSplitting): it takes out 3 to 12 files and adds 50 to 92 kB to ' +
        'the pages that need little of it'
      );
    });
}

/**
 * The pages that check something against a schema before they paint, and
 * may parse zod with it, each with what it checks. Any other page parses no
 * zod before it paints: Home parsed it, 94 kB, to read a record id, and
 * DataOps for the template schema built beside the constants its Masking tab
 * reads, the tab it opens on, a chunk of its own fetched once the page has
 * painted.
 *
 * Forge was listed, for the SOQL filter its input step checks as it is typed,
 * and parsed zod and its schemas, 113 kB of its 937, for four checks: that
 * filter's WHERE and ORDER BY, the status of an object in a run's progress
 * and the stop of a run at its gate, now read without zod, and a template
 * file picked, whose reader comes with the Template tab.
 *
 * Automation was listed, for a Checkpoint or Rewind step's configuration it
 * checks against the schema the extension runs it by, and parsed zod with
 * the schemas behind it, 137 kB of its 960, on every visit: the shared module
 * that holds those schemas also holds the bounds of an Approval step its
 * step editor shows. The rules of pipeline steps are now a chunk of their own
 * (pages/Automation/stepRules.ts), fetched once the page has painted, and
 * before it paints only when it reopens on a step whose verdict reads them.
 */
export const PAGES_THAT_VALIDATE = new Map([
  ['migration', 'the configuration the user edits, against the Sync configuration schema'],
]);

/** The name zod gives its base schema class, a string any minifier keeps. */
const ZOD_MARK = /["'`]\$ZodType["'`]/;

/**
 * A value checked against a schema, as a minifier leaves the call: zod's
 * `safeParse`, a method name it never renames, and one no other library the
 * webview bundles defines. Every page that validates calls it; `parse` is left
 * out, since `JSON.parse` reads the same.
 */
const SCHEMA_CHECK = /\.safeParse(?:Async)?\(/;

/**
 * Where the zod each page parses before it paints and PAGES_THAT_VALIDATE
 * disagree: a page that parses zod and is not listed; a page listed none of
 * whose code before it paints, zod's own aside, checks a value against a
 * schema, which the list lets parse zod for nothing; and a name listed that
 * is no route.
 *
 * DataOps was listed, for a masking template it checks, and parsed zod's
 * 97 kB before it painted for a schema built where its Anonymize tab reads the
 * template constants: the tab is not its first screen, and nothing the page
 * ran before it painted called a check. The list said why, and nothing held
 * the reason to the build.
 *
 * @param paints - Each route with the files it parses before it paints.
 * @param read - Reads a path relative to `webview-dist`.
 * @param validating - The pages that may parse zod, as PAGES_THAT_VALIDATE.
 * @returns One sentence per gap.
 */
export function zodGaps(paints, read, validating) {
  const gaps = [];
  for (const { route, files } of paints) {
    const zodFile = files.find((path) => ZOD_MARK.test(read(path) ?? ''));
    if (zodFile && !validating.has(route)) {
      gaps.push(
        `the "${route}" page parses zod (${zodFile}) before it paints, and checks ` +
          'nothing against a schema there (PAGES_THAT_VALIDATE)',
      );
    }
    const checks = files.some((path) => {
      const source = read(path) ?? '';
      return !ZOD_MARK.test(source) && SCHEMA_CHECK.test(source);
    });
    if (validating.has(route) && !checks) {
      gaps.push(
        `PAGES_THAT_VALIDATE lets the "${route}" page parse zod for ${validating.get(route)}, ` +
          'and nothing it parses before it paints checks a value against a schema: the ' +
          'entry lets zod in for nothing, unseen — load the check with the part that runs it, ' +
          'or take the page off the list',
      );
    }
  }
  for (const route of validating.keys()) {
    if (!paints.some((paint) => paint.route === route)) {
      gaps.push(`PAGES_THAT_VALIDATE names "${route}", which is no route of the panel`);
    }
  }
  return gaps;
}

/**
 * The routes of the panel, read from the panel bundle: each `page()` call of
 * src/PanelRouter.tsx as the minifier leaves it, with the chunk the route
 * loads, the page's export and the English its loader names, by namespace or
 * by piece of one.
 * The bundler may read the export off the chunk's namespace object
 * (`.then(e=>e.t)`) when another chunk imports the page too.
 *
 * @param source - The panel bundle's source.
 */
export function panelRoutes(source) {
  const call =
    /([A-Za-z_$][\w$]*)\s*:\s*[\w$]+\(\s*\(\)\s*=>\s*import\(\s*(['"`])(\.{1,2}\/[^'"`]+)\2\s*\)(?:\s*\.then\(\s*[\w$]+\s*=>\s*[\w$]+\.[\w$]+\s*\))?\s*,\s*(['"`])(\w+)\4\s*,\s*\[([^\]]*)\]/g;
  return [...source.matchAll(call)].map((match) => ({
    route: match[1],
    chunk: match[3],
    page: match[5],
    english: [...match[6].matchAll(/['"`]([\w-]+)['"`]/g)].map((name) => name[1]),
  }));
}

/**
 * The loaders of the English catalogue's namespaces and of their pieces, read
 * from the panel bundle (vite.config.ts `englishCatalogue`): each with the
 * chunk that holds it.
 *
 * @param source - The panel bundle's source.
 */
export function englishLoaders(source) {
  const loader =
    /[{,]\s*(['"`]?)([A-Za-z][A-Za-z0-9-]*)\1\s*:\s*\(\)\s*=>\s*import\(\s*(['"`])(\.{1,2}\/[^'"`]+)\3\s*\)/g;
  return new Map([...source.matchAll(loader)].map((match) => [match[2], match[4]]));
}

/**
 * The loaders of the English catalogue's namespaces wherever the bundler put
 * them among what the panel bundle imports up front: in the bundle, or in a
 * chunk of their own once a part loaded on demand imports them too, as the
 * Forge steps do (`withEnglish`). Each chunk as a specifier from the
 * bundle's folder, as {@link englishLoaders} reads one from the bundle.
 *
 * @param entry - The panel bundle, e.g. `assets/index.js`.
 * @param read - Reads a path relative to `webview-dist`; undefined when absent.
 */
export function bundleEnglishLoaders(entry, read) {
  const loaders = new Map();
  for (const file of staticBundleFiles(entry, read)) {
    for (const [namespace, specifier] of englishLoaders(read(file) ?? '')) {
      const path = posix.normalize(posix.join(posix.dirname(file), specifier));
      loaders.set(namespace, `./${posix.relative(posix.dirname(entry), path)}`);
    }
  }
  return loaders;
}

/**
 * What a panel parses before a route's page paints: what every panel parses
 * up front, the page's chunk and the chunks it imports up front, and the
 * chunks of the English the route names, as posix paths relative to
 * `webview-dist`, with their size in bytes. A namespace no loader holds is
 * listed, for the caller to report.
 *
 * @param entry - The panel bundle, e.g. `assets/index.js`.
 * @param route - From {@link panelRoutes}.
 * @param loaders - From {@link bundleEnglishLoaders}.
 * @param read - Reads a path relative to `webview-dist`; undefined when absent.
 */
export function routeFirstPaint(entry, route, loaders, read) {
  const at = (specifier) => posix.normalize(posix.join(posix.dirname(entry), specifier));
  const files = new Set(staticBundleFiles(entry, read));
  for (const file of staticBundleFiles(at(route.chunk), read)) files.add(file);
  const unloaded = [];
  for (const namespace of route.english) {
    const chunk = loaders.get(namespace);
    if (!chunk) {
      unloaded.push(namespace);
      continue;
    }
    for (const file of staticBundleFiles(at(chunk), read)) files.add(file);
  }
  const sizes = new Map([...files].map((file) => [file, Buffer.byteLength(read(file) ?? '')]));
  const bytes = [...sizes.values()].reduce((total, size) => total + size, 0);
  return { files: [...files], sizes, bytes, unloaded };
}

/**
 * The chunks outside what every panel parses up front that hold the English
 * of a namespace every panel starts with: built, shipped, and never fetched,
 * since a panel holds those namespaces from the start.
 *
 * @param paths - The chunks the panel bundle loads.
 * @param base - What it imports up front, from {@link staticBundleFiles}.
 * @param read - Reads a path relative to `webview-dist`.
 * @param sentinels - From {@link namespaceSentinels}.
 * @param shell - The namespaces a panel starts with ({@link panelShellNamespaces}).
 */
export function shellEnglishOutsideBase(paths, base, read, sentinels, shell) {
  const shellSentinels = new Map([...sentinels].filter(([namespace]) => shell.includes(namespace)));
  return paths
    .filter((path) => !base.includes(path))
    .flatMap((path) =>
      namespacesHeld([read(path) ?? ''], shellSentinels).map((namespace) => ({ namespace, path })),
    );
}

/** Where the build writes what each page needs before it paints. */
export const PAGE_PRELOAD_LIST = 'assets/preload.json';

/**
 * How the build's list of what each page needs before it paints differs from
 * what a reading of the build finds: a route it leaves out, a route it names
 * that the panel has not, a file missing for a route or named in excess.
 *
 * @param list - The list as the build wrote it, parsed; anything else is a gap.
 * @param expected - For each route, the files it needs, the panel bundle aside.
 * @returns One sentence per gap.
 */
export function preloadGaps(list, expected) {
  if (!list || typeof list !== 'object' || Array.isArray(list)) {
    return [`${PAGE_PRELOAD_LIST} is not a list by route`];
  }
  const gaps = [];
  for (const [route, files] of expected) {
    const listed = list[route];
    if (!Array.isArray(listed)) {
      gaps.push(`${PAGE_PRELOAD_LIST} lists nothing for the "${route}" page`);
      continue;
    }
    const missing = files.filter((file) => !listed.includes(file));
    const extra = listed.filter((file) => !files.includes(file));
    if (missing.length > 0) {
      gaps.push(
        `${PAGE_PRELOAD_LIST} leaves out ${missing.length} file(s) the "${route}" page needs ` +
          `before it paints, fetched one round later: ${missing.slice(0, 3).join(', ')}`,
      );
    }
    if (extra.length > 0) {
      gaps.push(
        `${PAGE_PRELOAD_LIST} names ${extra.length} file(s) the "${route}" page does not need ` +
          `before it paints: ${extra.slice(0, 3).join(', ')}`,
      );
    }
  }
  for (const route of Object.keys(list)) {
    if (!expected.has(route))
      gaps.push(`${PAGE_PRELOAD_LIST} lists "${route}", no route of the panel`);
  }
  return gaps;
}

/** The languages the extension serves, read from the source of `localeBundles.ts`. */
export function localeCodes(source) {
  const list = /SUPPORTED_LOCALE_CODES = \[([^\]]+)\]/.exec(source);
  if (!list) throw new Error('SUPPORTED_LOCALE_CODES not found in localeBundles.ts');
  return [...list[1].matchAll(/'([^']+)'/g)].map((match) => match[1]);
}

/** The first key, by its path, two catalogues do not hold alike. */
function firstKeyApart(one, other) {
  const isGroup = (value) => typeof value === 'object' && value !== null;
  for (const key of Object.keys({ ...one, ...other })) {
    if (isDeepStrictEqual(one[key], other[key])) continue;
    return isGroup(one[key]) && isGroup(other[key])
      ? `${key}.${firstKeyApart(one[key], other[key])}`
      : key;
  }
  return '';
}

/**
 * What is wrong with the languages of a build or of a package, a line each.
 *
 * @param where - What holds them, as the line names it.
 * @param codes - The languages the extension serves, English among them.
 * @param read.packaged - The text of a path relative to `webview-dist`, or undefined.
 * @param read.source - The catalogue of a language in this tree.
 * @param read.unpack - `unpackCatalogue`, which gives a packed language its keys back.
 */
export function localeGaps(where, codes, { packaged, source, unpack }) {
  const english = packaged('locales/en.json');
  if (english === undefined) {
    return [`${where} has no locales/en.json, whose keys every other language is read with`];
  }
  const gaps = [];
  for (const code of codes) {
    const file = `locales/${code}.json`;
    const text = packaged(file);
    if (text === undefined) {
      gaps.push(`${where} has no ${file}: a panel in that language would stay in English`);
      continue;
    }
    let held;
    try {
      held = code === 'en' ? JSON.parse(text) : unpack(english, text);
    } catch (error) {
      gaps.push(
        `${where} holds a ${file} the extension cannot read: ${error.message} ` +
          'A panel in that language would stay in English. Build again: pnpm build',
      );
      continue;
    }
    const wanted = source(code);
    if (!isDeepStrictEqual(held, wanted)) {
      gaps.push(
        `${where} holds a ${file} that is not the catalogue of this tree, first at ` +
          `${firstKeyApart(wanted, held)}. Build again: pnpm build`,
      );
    }
  }
  return gaps;
}

/** Paths the extension asks for, each with the files that ask for it. */
export function collectRequested(sources) {
  const byPath = new Map();
  for (const { file, source } of sources) {
    for (const path of requestedAssets(source)) {
      if (!byPath.has(path)) byPath.set(path, []);
      byPath.get(path).push(file);
    }
  }
  return byPath;
}

/** A size in bytes, as kB to one decimal. */
function kiloBytes(bytes) {
  return `${(bytes / 1000).toFixed(1)} kB`;
}

/** Judges the build on disk, and the VSIX with `--vsix`; exits 1 on a gap. */
async function main() {
  const fail = [];
  const note = (message) => fail.push(message);
  /** The page that parses the most before it paints, for the summary. */
  let heaviestPage;
  /** The page that fetches the most files before it paints, for the summary. */
  let busiestPage;

  const requested = collectRequested(providerSources());

  if (requested.size < 4) {
    note(
      `only ${requested.size} webview-dist path(s) found in ${PROVIDERS_DIR} — expected at least 4 ` +
        '(two bundles, two stylesheets). Has the resolution moved out of joinPath()?',
    );
  }

  // 1. Every requested path exists in the build, and carries bytes.
  for (const [path, askers] of [...requested].sort()) {
    const onDisk = join(repoRoot, BUILT_DIR, path);
    if (!existsSync(onDisk)) {
      const siblings = existsSync(join(repoRoot, BUILT_DIR, 'assets'))
        ? readdirSync(join(repoRoot, BUILT_DIR, 'assets')).join(', ')
        : '(no assets directory)';
      note(
        `${BUILT_DIR}/${path} does not exist, and ${askers.join(', ')} links to it — ` +
          `the webview would load it as a 404. Built instead: ${siblings}`,
      );
    } else if (statSync(onDisk).size === 0) {
      note(`${BUILT_DIR}/${path} is empty, and ${askers.join(', ')} links to it`);
    }
  }

  // 2. The panel and the sidebar link different stylesheets.
  const stylesheets = [...requested.keys()].filter((path) => path.endsWith('.css'));
  if (stylesheets.length < 2) {
    note(
      `the providers link ${stylesheets.length} stylesheet(s) (${stylesheets.join(', ') || 'none'}) — ` +
        'the panels and the sidebar each need their own, since both Vite passes write into one dist',
    );
  }

  // 3. Every chunk a bundle loads is built, and the one holding zod turns
  // its compiler off. Read once each, so a chunk two bundles share costs one
  // read.
  const builtDir = join(repoRoot, BUILT_DIR);
  const cache = new Map();
  const readBuilt = (path) => {
    if (!cache.has(path)) {
      const onDisk = join(builtDir, path);
      cache.set(path, existsSync(onDisk) ? readFileSync(onDisk, 'utf8') : undefined);
    }
    return cache.get(path);
  };
  const loaded = new Set();
  for (const bundle of [...requested.keys()].filter((path) => path.endsWith('.js')).sort()) {
    if (readBuilt(bundle) === undefined) continue;
    const { files, missing } = bundleFiles(bundle, readBuilt);
    for (const file of files)
      if (file !== bundle && readBuilt(file) !== undefined) loaded.add(file);
    for (const [target, importer] of missing) {
      note(
        `${BUILT_DIR}/${target} does not exist, and ${importer} imports it — the page or the ` +
          `code it needs would fail to load in ${bundle}`,
      );
    }
    const sources = new Map(
      files.flatMap((file) => {
        const source = readBuilt(file);
        return source === undefined ? [] : [[file, source]];
      }),
    );
    const verdict = zodJitlessVerdict(sources);
    if (verdict && !verdict.jitless) {
      note(
        `${BUILT_DIR}/${verdict.path} holds zod, and not the call that turns its compiler off ` +
          `(src/zodJitless.ts): every schema ${bundle} builds would probe \`new Function\` and the ` +
          'CSP would report a script-src eval. Keep zodJitless in the chunk that holds zod.',
      );
    }
  }

  // 4. What every panel parses before its page holds neither zod nor the
  // English of a page: each comes with the pages that need it. Both were in
  // it, and only a reading of the build can tell: the sources that load them
  // on demand say nothing of where the bundler put them.
  const panelBundle = [...requested.keys()].find((path) => path.endsWith('/index.js'));
  if (panelBundle && readBuilt(panelBundle) !== undefined) {
    const base = staticBundleFiles(panelBundle, readBuilt);
    const baseSources = base.map((path) => readBuilt(path));
    const zodFile = base.find((path) => /["'`]\$ZodType["'`]/.test(readBuilt(path)));
    if (zodFile) {
      note(
        `${BUILT_DIR}/${zodFile} holds zod and ${panelBundle} imports it up front: every panel ` +
          'parses zod before its page, whether or not the page validates anything',
      );
    }
    const catalogue = JSON.parse(
      readFileSync(
        join(repoRoot, 'packages', 'webview', 'src', 'i18n', 'locales', 'en.json'),
        'utf8',
      ),
    );
    const shell = panelShellNamespaces(
      readFileSync(
        join(repoRoot, 'packages', 'webview', 'src', 'i18n', 'panelCatalogue.ts'),
        'utf8',
      ),
    );
    // Imported by a run alone, as `unpackCatalogue` is below.
    const { ENGLISH_PIECES: pieces, englishOf } =
      await import('../packages/webview/src/i18n/englishPieces.ts');
    // Each chunk's own words: a namespace without its pieces, and each piece.
    const sentinels = namespaceSentinels(
      Object.fromEntries(
        [...Object.keys(catalogue), ...Object.keys(pieces)].map((name) => [
          name,
          englishOf(name, catalogue),
        ]),
      ),
    );
    const held = namespacesHeld(baseSources, sentinels);
    const shipped = namespacesHeld(
      [...loaded, ...requested.keys()]
        .map((path) => readBuilt(path))
        .filter((source) => source !== undefined),
      sentinels,
    );
    for (const namespace of held.filter((n) => !shell.includes(n))) {
      note(
        `the English of "${namespace}" is in what ${panelBundle} imports up front, and ` +
          'src/i18n/panelCatalogue.ts leaves it out: every panel parses it before its page',
      );
    }
    for (const namespace of shell.filter((n) => sentinels.has(n) && !held.includes(n))) {
      note(
        `the English of "${namespace}", which every panel starts with, is not in what ` +
          `${panelBundle} imports up front — the shell would show its keys`,
      );
    }
    for (const namespace of [...sentinels.keys()].filter((n) => !shipped.includes(n))) {
      note(`the English of "${namespace}" is in no file the panel loads`);
    }

    // The namespaces every panel starts with have no chunk of their own: a
    // panel holds them from the start and asks for none of them.
    const loaders = bundleEnglishLoaders(panelBundle, readBuilt);
    for (const namespace of shell.filter((n) => loaders.has(n))) {
      note(
        `${panelBundle} has a loader for the English of "${namespace}", which every panel ` +
          'starts with: its chunk is built, shipped and never fetched',
      );
    }
    const panelFiles = bundleFiles(panelBundle, readBuilt).files.filter(
      (path) => readBuilt(path) !== undefined,
    );
    const chunkOf = (name) => {
      const specifier = loaders.get(name);
      return specifier && posix.normalize(posix.join(posix.dirname(panelBundle), specifier));
    };
    for (const gap of pieceGaps(panelFiles, readBuilt, pieces, catalogue, chunkOf)) note(gap);
    const panelChunks = panelFiles.filter((path) => path !== panelBundle);
    for (const { namespace, path } of shellEnglishOutsideBase(
      panelChunks,
      base,
      readBuilt,
      sentinels,
      shell,
    )) {
      note(
        `${BUILT_DIR}/${path} holds the English of "${namespace}", which every panel starts ` +
          'with: a chunk built and shipped that no panel fetches',
      );
    }

    // 5. What each page parses before it paints stays within the budget,
    // and holds zod only where the page checks something against a schema.
    const routes = panelRoutes(readBuilt(panelBundle));
    const declared = (
      readFileSync(join(repoRoot, 'packages', 'webview', 'src', 'PanelRouter.tsx'), 'utf8').match(
        /\bpage\(\s*\(\)\s*=>\s*import\(/g,
      ) ?? []
    ).length;
    if (routes.length === 0 || routes.length !== declared) {
      note(
        `${panelBundle} reads as ${routes.length} route(s), where src/PanelRouter.tsx declares ` +
          `${declared}: the weight of a page this does not read is checked by nothing`,
      );
    }
    const paints = [];
    for (const route of routes) {
      const paint = routeFirstPaint(panelBundle, route, loaders, readBuilt);
      paints.push({ route: route.route, files: paint.files, sizes: paint.sizes });
      for (const namespace of paint.unloaded) {
        note(
          `the "${route.route}" page names the English of "${namespace}", which no loader holds`,
        );
      }
      if (paint.bytes > PAGE_FIRST_PAINT_BUDGET) {
        const heaviest = [...paint.sizes]
          .filter(([path]) => !base.includes(path))
          .sort((a, b) => b[1] - a[1])
          .slice(0, 5)
          .map(([path, size]) => `${posix.basename(path)} ${kiloBytes(size)}`)
          .join(', ');
        note(
          `the "${route.route}" page parses ${kiloBytes(paint.bytes)} before it paints, past the ` +
            `${kiloBytes(PAGE_FIRST_PAINT_BUDGET)} a page may; heaviest past the base: ${heaviest}`,
        );
      }
      if (!heaviestPage || paint.bytes > heaviestPage.bytes) {
        heaviestPage = { route: route.route, bytes: paint.bytes };
      }
      if (!busiestPage || paint.sizes.size > busiestPage.files) {
        busiestPage = { route: route.route, files: paint.sizes.size };
      }
    }
    for (const gap of fileCountGaps(paints)) note(gap);
    for (const gap of zodGaps(paints, readBuilt, PAGES_THAT_VALIDATE)) note(gap);

    // 6. The build's list of what each page needs before it paints, which the
    // shell links, is what this reading finds.
    const preloadText = readBuilt(PAGE_PRELOAD_LIST);
    if (preloadText !== undefined) {
      let list;
      try {
        list = JSON.parse(preloadText);
      } catch {
        list = undefined;
      }
      const expected = new Map(
        routes.map((route) => [
          route.route,
          routeFirstPaint(panelBundle, route, loaders, readBuilt)
            .files.filter((file) => file !== panelBundle)
            .sort(),
        ]),
      );
      for (const gap of preloadGaps(list, expected)) note(gap);
    }
  }

  // 7. Every language the extension serves is this tree's, and is read as the
  // extension reads it.
  const codes = localeCodes(
    readFileSync(
      join(repoRoot, 'packages', 'extension', 'src', 'core', 'i18n', 'localeBundles.ts'),
      'utf8',
    ),
  );
  const source = (code) =>
    JSON.parse(
      readFileSync(
        join(repoRoot, 'packages', 'webview', 'src', 'i18n', 'locales', `${code}.json`),
        'utf8',
      ),
    );
  // Imported by a run alone: Node says on stderr that it strips its types, and
  // a test that imports this file reads its stderr.
  const { unpackCatalogue: unpack } =
    await import('../packages/extension/src/core/i18n/packedCatalogue.ts');
  for (const gap of localeGaps(BUILT_DIR, codes, { packaged: readBuilt, source, unpack })) {
    note(gap);
  }

  // 8. The VSIX carries them too, for a caller that just packaged one.
  const checkVsix = process.argv.includes('--vsix');
  if (checkVsix) {
    if (!existsSync(join(repoRoot, VSIX))) {
      note(
        `--vsix was asked for and ${VSIX} is not there — nothing was checked against the artifact`,
      );
    } else {
      const listing = execFileSync('unzip', ['-l', join(repoRoot, VSIX)], { encoding: 'utf8' });
      for (const path of [...requested.keys(), ...loaded].sort()) {
        if (!listing.includes(`extension/webview-dist/${path}`)) {
          note(
            `${VSIX} has no extension/webview-dist/${path} — an install would render without it`,
          );
        }
      }
      const packaged = (path) => {
        const entry = `extension/webview-dist/${path}`;
        if (!listing.includes(entry)) return undefined;
        return execFileSync('unzip', ['-p', join(repoRoot, VSIX), entry], {
          encoding: 'utf8',
          maxBuffer: 64 * 1024 * 1024,
        });
      };
      for (const gap of localeGaps(VSIX, codes, { packaged, source, unpack })) note(gap);
    }
  }

  if (fail.length > 0) {
    console.error('FAIL: the webview build is not what the extension loads\n');
    for (const message of fail) console.error(`  - ${message}`);
    process.exit(1);
  }

  console.log(
    `PASS: webview assets — ${requested.size} path(s) linked by the providers and ` +
      `${loaded.size} chunk(s) they import, all built` +
      (checkVsix ? ' and present in the VSIX' : '') +
      `: ${[...requested.keys()].sort().join(', ')}` +
      (heaviestPage
        ? `; heaviest first paint: ${heaviestPage.route} ${kiloBytes(heaviestPage.bytes)} of ` +
          `${kiloBytes(PAGE_FIRST_PAINT_BUDGET)}`
        : '') +
      (busiestPage
        ? `; most files before a first paint: ${busiestPage.route} ${busiestPage.files} of ` +
          `${PAGE_FIRST_PAINT_FILES_BY_ROUTE.get(busiestPage.route) ?? PAGE_FIRST_PAINT_FILES}`
        : ''),
  );
}

// Run, not imported: the test imports the reader above, and the check judges
// a build. Run on import, it judged whatever build was on disk from the test,
// which `validate` runs before `pnpm build`: a tree never built failed there,
// and a tree built earlier passed on its old build.
if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url))
  await main();
