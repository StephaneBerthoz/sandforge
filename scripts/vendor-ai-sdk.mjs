#!/usr/bin/env node
/**
 * Vendor the Anthropic AI SDK — and every package its shipped runtime files
 * actually import, transitively — into `packages/extension/dist/node_modules/`.
 *
 * Nothing here is a hand-kept package list. The set is recomputed on every
 * build from what the copied files import, intersected with what the copied
 * package declares (`dependencies` + `peerDependencies`):
 *   - `json-schema-to-ts` does not ship, because it appears only in the SDK's
 *     type definitions — no shipped `.js`/`.mjs`/`.cjs` imports it;
 *   - `@modelcontextprotocol/sdk`, named in `helpers/beta/mcp` JSDoc, is not
 *     declared by the SDK at all, so it is not ours to vendor;
 *   - `zod` does not ship either. The SDK declares it as an OPTIONAL peer, and
 *     only its zod helpers import it (`helpers/zod`, `helpers/beta/zod`, and
 *     `helpers/index`, which re-exports the first). The extension loads none
 *     of them, so the copy leaves them out — and with them every import that
 *     would have pulled zod in.
 * An SDK bump that grows a real runtime dependency therefore vendors it on the
 * next build, and one whose dependency cannot be resolved fails the build —
 * instead of shipping a VSIX where every AI call throws MODULE_NOT_FOUND. The
 * prune is held to the same standard: the build fails if an SDK entry point, or
 * anything `dist/extension.js` loads from the SDK, reaches a file left out.
 * The residual blind spot is a dependency imported through a computed
 * specifier; published SDK builds import statically.
 *
 * Context: esbuild bundles the extension with `--external:@anthropic-ai/sdk`
 * (see packages/extension/package.json) and AnthropicAdapter loads the SDK
 * lazily via dynamic import() — activation never requires it. The VSIX is
 * built with `vsce package --no-dependencies`, which structurally skips the
 * root node_modules/**, and the `.vscodeignore` `node_modules/**` pattern is
 * root-anchored, so `dist/node_modules/` is the one location that both ships
 * in the VSIX and satisfies Node's require() resolution from
 * `dist/extension.js`.
 *
 * The copy is pruned (type defs, source maps, TS sources, docs, nested
 * node_modules, and the SDK files that need an optional peer) — only the
 * runtime payload the extension can load is kept. Its scripts are written
 * without their comments and spaces, half of what they weigh in the VSIX, and
 * the SDK's own as one file when the bundle has one import() of it; the names,
 * the statements and the licence notices stay as published.
 *
 * Usage: `node scripts/vendor-ai-sdk.mjs [extensionDir]`. Invoked by the
 * extension's `build` script, right after esbuild; the optional argument lets
 * the tests drive the real script over a fixture tree.
 */
import {
  cpSync,
  existsSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { readdir } from 'node:fs/promises';
import { createRequire, isBuiltin } from 'node:module';
import { basename, dirname, join, posix, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const defaultExtDir = join(repoRoot, 'packages', 'extension');

/** The package the extension loads; the root of the vendored graph. */
const SDK_PKG = '@anthropic-ai/sdk';

/** Directory names dropped from the vendored copy (dead weight at runtime). */
const PRUNE_DIRS = new Set([
  'src',
  'bin',
  '.bin',
  '.github',
  'node_modules',
  'test',
  'tests',
  'docs',
]);
/** Files dropped from the vendored copy: type defs, source maps, markdown docs (LICENSE kept). */
const PRUNE_FILE = /\.(d\.ts|d\.mts|d\.cts|map)$|\.md$/i;
/** Vendored files that Node can execute, hence can carry a module specifier. */
const SCRIPT_FILE = /\.(js|mjs|cjs)$/;
/**
 * Every module specifier a source file can carry.
 *
 * `from '…'`, `require('…')`, `import('…')` — and `import '…';`, the
 * side-effect form with no binding. That last one was missing, and it made the
 * guard fail OPEN: a dependency reached only that way was never vendored, and
 * the VSIX shipped with the exact MODULE_NOT_FOUND this script exists to
 * prevent. A guard that misses a case is worse than no guard, because the
 * build stays green while the artifact breaks.
 */
const IMPORT_SPECIFIER = /(?:\bfrom|\brequire\s*\(|\bimport\s*\(|\bimport)\s*(['"])([^'"]+)\1/g;
/** What a bundle loads from the SDK — `import("@anthropic-ai/sdk…")` or `require(…)` — not a mere mention. */
const SDK_LOAD = /\b(?:require|import)\s*\(\s*(['"])(@anthropic-ai\/sdk(?:\/[^'"]*)?)\1\s*\)/g;
/** The same, keeping how: `import()` resolves the ESM entry, `require()` the CommonJS one. */
const SDK_LOAD_HOW = /\b(require|import)\s*\(\s*(['"])(@anthropic-ai\/sdk(?:\/[^'"]*)?)\2\s*\)/g;

export function pruneFilter(src) {
  const base = basename(src);
  if (PRUNE_DIRS.has(base)) return false;
  if (PRUNE_FILE.test(base) && !/^LICENSE/i.test(base)) return false;
  return true;
}

/**
 * The package a module specifier points at — `zod/v4` → `zod`, `@a/b/c` → `@a/b`
 * — or null for a relative path or a Node builtin, which need no vendoring.
 */
export function packageOfSpecifier(specifier) {
  if (specifier.startsWith('.') || specifier.startsWith('/') || isBuiltin(specifier)) return null;
  const segments = specifier.split('/');
  if (!specifier.startsWith('@')) return segments[0] || null;
  return segments.length >= 2 ? `${segments[0]}/${segments[1]}` : null;
}

/** Every package `source` imports, requires or dynamically imports. */
export function importedPackages(source) {
  const names = new Set();
  for (const match of source.matchAll(IMPORT_SPECIFIER)) {
    const name = packageOfSpecifier(match[2]);
    if (name) names.add(name);
  }
  return names;
}

/**
 * The packages to vendor alongside `pkg`: the ones it declares (dependency or
 * peer dependency alike) AND its shipped runtime files import. Declared without
 * an import means type-only — the copy would be dead weight; imported without a
 * declaration means the package is not `pkg`'s to bring, so vendoring it here
 * would guess at a version nobody asked for.
 */
export function vendorableDeps(pkg, imported) {
  const declared = new Set([
    ...Object.keys(pkg.dependencies ?? {}),
    ...Object.keys(pkg.peerDependencies ?? {}),
  ]);
  return [...declared].filter((name) => imported.has(name)).sort();
}

/**
 * The peers `pkg` marks optional: by its own declaration, only the files that
 * import them need them, and a consumer installs one only to use those files.
 */
export function optionalPeerDependencies(pkg) {
  const meta = pkg.peerDependenciesMeta ?? {};
  return Object.keys(pkg.peerDependencies ?? {})
    .filter((name) => meta[name]?.optional === true)
    .sort();
}

/**
 * What `file` loads of its own package, as `{ specifier, target }`: a target is
 * a file of `sources`, or null when none answers. A relative import, and with
 * `pkg` an import of the package by its own name, which Node resolves through
 * its `exports`: the SDK reaches its Node built-ins that way since 1.x.
 */
function ownImports(sources, file, pkg) {
  const source = sources.get(file) ?? '';
  const relativeOnes = [...source.matchAll(IMPORT_SPECIFIER)]
    .map((match) => match[2])
    .filter((specifier) => specifier.startsWith('.'))
    .map((specifier) => ({ specifier, target: resolveRelative(sources, file, specifier) }));
  if (!pkg) return relativeOnes;
  const byName = packageLoads(source)
    .filter(({ specifier }) => packageOfSpecifier(specifier) === pkg.name)
    .map((load) => ({ specifier: load.specifier, target: dependencyEntry(pkg, sources, load) }));
  return [...relativeOnes, ...byName];
}

/** The file of `sources` a relative specifier in `from` lands on, as Node would find it — or null. */
function resolveRelative(sources, from, specifier) {
  const base = posix.normalize(posix.join(posix.dirname(from), specifier));
  const candidates = [base, `${base}.js`, `${base}.mjs`, `${base}.cjs`];
  candidates.push(`${base}/index.js`, `${base}/index.mjs`);
  return candidates.find((candidate) => sources.has(candidate)) ?? null;
}

/**
 * The runtime files to leave out of a copy: those that import one of the
 * package's optional peers, then — until nothing changes — those whose imports
 * within the package reach a file already left out. `sources` maps posix paths
 * to source.
 */
export function filesToDrop(sources, optionalPeers, pkg) {
  const peers = new Set(optionalPeers);
  const dropped = new Set();
  for (const [file, source] of sources) {
    if ([...importedPackages(source)].some((name) => peers.has(name))) dropped.add(file);
  }
  let grew = dropped.size > 0;
  while (grew) {
    grew = false;
    for (const file of sources.keys()) {
      if (dropped.has(file)) continue;
      const reachesDropped = ownImports(sources, file, pkg).some(({ target }) =>
        dropped.has(target),
      );
      if (reachesDropped) {
        dropped.add(file);
        grew = true;
      }
    }
  }
  return [...dropped].sort();
}

/** The package's own imports reachable from `entry` that land on no file of `sources`, as `file → specifier`. */
export function unresolvedImports(sources, entry, pkg) {
  const missing = [];
  const seen = new Set();
  const queue = [entry];
  while (queue.length > 0) {
    const file = queue.shift();
    if (seen.has(file)) continue;
    seen.add(file);
    for (const { specifier, target } of ownImports(sources, file, pkg)) {
      if (target) queue.push(target);
      else missing.push(`${file} → ${specifier}`);
    }
  }
  return missing;
}

/** The SDK specifiers a bundle loads, deduplicated and sorted. */
export function sdkSpecifiers(bundle) {
  return [...new Set([...bundle.matchAll(SDK_LOAD)].map((match) => match[2]))].sort();
}

/** The files of `sources` reachable from `entries` through the package's own imports, entries included. */
export function reachableFiles(sources, entries, pkg) {
  const seen = new Set();
  const queue = [...entries];
  while (queue.length > 0) {
    const file = queue.shift();
    if (seen.has(file) || !sources.has(file)) continue;
    seen.add(file);
    for (const { target } of ownImports(sources, file, pkg)) if (target) queue.push(target);
  }
  return seen;
}

/** What a bundle loads from the SDK and how — `import` or `require` — deduplicated and sorted. */
export function sdkLoads(bundle) {
  const loads = new Map();
  for (const match of bundle.matchAll(SDK_LOAD_HOW)) loads.set(`${match[1]} ${match[3]}`, match);
  return [...loads.keys()].sort().map((key) => {
    const [how, specifier] = key.split(' ');
    return { how, specifier };
  });
}

/** The SDK files a `require()` of a specifier can land on: CommonJS alone, as Node resolves it. */
function sdkRequireCandidates(specifier) {
  const subpath = specifier.slice(SDK_PKG.length).replace(/^\//, '');
  if (!subpath) return ['index.js'];
  return [`${subpath}.js`, subpath, `${subpath}/index.js`];
}

/** The SDK files a specifier can land on: the ESM entry first, as dynamic import() resolves it. */
function sdkEntryCandidates(specifier) {
  const subpath = specifier.slice(SDK_PKG.length).replace(/^\//, '');
  if (!subpath) return ['index.mjs', 'index.js'];
  return [
    `${subpath}.mjs`,
    `${subpath}.js`,
    subpath,
    `${subpath}/index.mjs`,
    `${subpath}/index.js`,
  ];
}

/** Every package `source` loads and how: `require` for a call, `import` for any other form. */
export function packageLoads(source) {
  return [...source.matchAll(IMPORT_SPECIFIER)]
    .map((match) => ({
      how: match[0].startsWith('require') ? 'require' : 'import',
      specifier: match[2],
    }))
    .filter(({ specifier }) => packageOfSpecifier(specifier) !== null);
}

/** The target of an `exports` value under the conditions Node sets for `how`, or null. */
function conditionalTarget(value, how) {
  if (typeof value === 'string') return value;
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
  const conditions = new Set([how, 'node', 'module-sync', 'default']);
  for (const [condition, nested] of Object.entries(value)) {
    if (!conditions.has(condition)) continue;
    const target = conditionalTarget(nested, how);
    if (target !== null) return target;
  }
  return null;
}

/**
 * The file of `sources` that `pkg` answers a load with, or null when this
 * cannot tell: a pattern in `exports`, a target that is no script. The caller
 * then keeps the whole package.
 */
export function dependencyEntry(pkg, sources, { how, specifier }) {
  const subpath = `.${specifier.slice(packageOfSpecifier(specifier).length)}`;
  let target;
  if (pkg.exports === undefined) {
    target = subpath === '.' ? (pkg.main ?? './index.js') : subpath;
  } else {
    const hasSubpaths =
      typeof pkg.exports === 'object' &&
      pkg.exports !== null &&
      Object.keys(pkg.exports).some((key) => key.startsWith('.'));
    const value = hasSubpaths ? pkg.exports[subpath] : subpath === '.' ? pkg.exports : undefined;
    target = value === undefined ? null : conditionalTarget(value, how);
  }
  return target === null ? null : resolveRelative(sources, 'package.json', target);
}

/**
 * The scripts of the vendored dependencies that no load reaches, as
 * `{ name, file }`. `roots` are the sources that ship of the SDK; `packages`
 * maps a dependency to its `pkg` and `sources`. A package stays whole when an
 * entry of it cannot be told, when a file it reaches is not among its scripts,
 * or when nothing seems to load it: too much in the VSIX costs bytes, too
 * little an AI call.
 */
export function unreachedInDependencies(roots, packages) {
  const reached = new Map();
  const whole = new Set();
  const queue = [...roots].flatMap(packageLoads);
  const seen = new Set();
  while (queue.length > 0) {
    const load = queue.shift();
    const key = `${load.how} ${load.specifier}`;
    const name = packageOfSpecifier(load.specifier);
    const dependency = packages.get(name);
    if (seen.has(key) || !dependency) continue;
    seen.add(key);
    const { pkg, sources } = dependency;
    const entry = dependencyEntry(pkg, sources, load);
    if (entry === null || unresolvedImports(sources, entry, pkg).length > 0) {
      whole.add(name);
      queue.push(...[...sources.values()].flatMap(packageLoads));
      continue;
    }
    const files = reached.get(name) ?? new Set();
    for (const file of reachableFiles(sources, [entry], pkg)) {
      files.add(file);
      queue.push(...packageLoads(sources.get(file)));
    }
    reached.set(name, files);
  }
  return [...reached]
    .filter(([name]) => !whole.has(name))
    .flatMap(([name, files]) =>
      [...packages.get(name).sources.keys()]
        .filter((file) => !files.has(file))
        .map((file) => ({ name, file })),
    );
}

/** Total byte size of all files under dir (recursive). */
async function dirSize(dir) {
  let total = 0;
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const p = join(dir, entry.name);
    if (entry.isDirectory()) total += await dirSize(p);
    else if (entry.isFile()) total += statSync(p).size;
  }
  return total;
}

/** Every file under dir whose name matches `re` (recursive). */
async function filesMatching(dir, re, out = []) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const p = join(dir, entry.name);
    if (entry.isDirectory()) await filesMatching(p, re, out);
    else if (entry.isFile() && re.test(entry.name)) out.push(p);
  }
  return out;
}

function fail(msg) {
  console.error(`[vendor-ai-sdk] ERROR: ${msg}`);
  process.exit(1);
}

/** The folder of the package `name` that holds `entry`, or null when none does. */
function packageRootAbove(entry, name) {
  for (let dir = dirname(entry); dir !== dirname(dir); dir = dirname(dir)) {
    const manifest = join(dir, 'package.json');
    if (existsSync(manifest) && JSON.parse(readFileSync(manifest, 'utf8')).name === name)
      return dir;
  }
  return null;
}

/** Where `dependent` (installed at `fromDir`) resolves `name` — or a build failure. */
function packageDirOf(fromDir, name, dependent) {
  try {
    const req = createRequire(join(fromDir, 'package.json'));
    try {
      return realpathSync(dirname(req.resolve(`${name}/package.json`)));
    } catch (err) {
      // A package whose `exports` name no `./package.json`, as @opentelemetry/api
      // does: its entry point resolves, and its folder is above it.
      const root =
        err.code === 'ERR_PACKAGE_PATH_NOT_EXPORTED' && packageRootAbove(req.resolve(name), name);
      if (!root) throw err;
      return realpathSync(root);
    }
  } catch (err) {
    fail(
      `"${dependent}" imports "${name}", which does not resolve from ${fromDir} ` +
        `(${err.code ?? 'resolution failed'}) — run pnpm install, or add "${name}" to the ` +
        "extension's dependencies so the VSIX can carry it.",
    );
    return ''; // unreachable: fail() exits.
  }
}

/** The extension's esbuild, which has just written the bundle. */
const esbuild = () => createRequire(join(defaultExtDir, 'package.json'))('esbuild');

/** Comments and spaces go; names, statements and licence notices stay. */
const AS_PUBLISHED = {
  target: 'esnext',
  minifyWhitespace: true,
  keepNames: true,
  legalComments: 'inline',
};

/**
 * A script without its comments and spaces: every statement as published, the
 * comments that carry a licence kept. A class esbuild renames, as it does one
 * whose name its own body reads, still answers its published name.
 */
export function withoutComments(source) {
  return esbuild().transformSync(source, { loader: 'js', ...AS_PUBLISHED }).code;
}

/**
 * An ESM entry and every file of its package it reaches, as one script written
 * the way `withoutComments` writes each: hundreds of small files compress badly,
 * and each costs the VSIX its own header. `external` names the packages that
 * stay imports. No statement goes: tree shaking is off, and so is the package's
 * word on what has no effect. The paths esbuild writes in it start at the entry,
 * not at the folder the build was run from, so the script is the same from any.
 */
export function joinedScript(entryFile, external) {
  const { outputFiles } = esbuild().buildSync({
    entryPoints: [entryFile],
    absWorkingDir: dirname(entryFile),
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'node',
    external: external.flatMap((name) => [name, `${name}/*`]),
    treeShaking: false,
    ignoreAnnotations: true,
    logLevel: 'silent',
    ...AS_PUBLISHED,
  });
  return outputFiles[0].text;
}

/** Copy `src` into the vendored tree, pruning what never runs. */
function vendorPackage(name, src, outDir) {
  const dest = join(outDir, ...name.split('/'));
  cpSync(src, dest, { recursive: true, filter: pruneFilter });
  return dest;
}

async function main(extensionDir) {
  // ── Resolve sources (pnpm symlinks package dirs into .pnpm — dereference). ──
  const outDir = join(extensionDir, 'dist', 'node_modules');
  const sdkLink = join(extensionDir, 'node_modules', ...SDK_PKG.split('/'));
  if (!existsSync(sdkLink)) fail(`${SDK_PKG} not found at ${sdkLink} — run pnpm install first.`);

  // ── Copy the SDK, then whatever it reaches for, transitively ───────────────
  rmSync(outDir, { recursive: true, force: true });

  const vendored = new Map();
  const dependencies = new Map();
  let sdkPkg = {};
  let sdkSources = new Map();
  let sdkDropped = [];
  const queue = [{ name: SDK_PKG, src: realpathSync(sdkLink) }];
  while (queue.length > 0) {
    const { name, src } = queue.shift();
    if (vendored.has(name)) continue;
    const dest = vendorPackage(name, src, outDir);
    vendored.set(name, dest);

    const pkg = JSON.parse(readFileSync(join(src, 'package.json'), 'utf8'));
    const sources = new Map();
    // Read without its comments: an example in one names the package too.
    for (const file of await filesMatching(dest, SCRIPT_FILE)) {
      const source = withoutComments(readFileSync(file, 'utf8'));
      sources.set(relative(dest, file).split(sep).join('/'), source);
    }
    // Only the SDK is pruned this way: it is the package the extension loads
    // by entry point, so what the prune leaves out can be checked below.
    if (name === SDK_PKG) {
      sdkDropped = filesToDrop(sources, optionalPeerDependencies(pkg), pkg);
      for (const file of sdkDropped) {
        rmSync(join(dest, ...file.split('/')));
        sources.delete(file);
      }
      sdkPkg = pkg;
      sdkSources = sources;
    } else {
      dependencies.set(name, { pkg, sources });
    }

    const imported = new Set();
    for (const source of sources.values())
      for (const spec of importedPackages(source)) imported.add(spec);

    for (const dep of vendorableDeps(pkg, imported)) {
      if (vendored.has(dep) || queue.some((queued) => queued.name === dep)) continue;
      queue.push({ name: dep, src: packageDirOf(src, dep, name) });
    }
  }

  // ── Sanity checks: everything Node will load at runtime is in the copy. ────
  // AnthropicAdapter loads the SDK through dynamic import(), which resolves the
  // "import" condition (index.mjs); require() resolves index.js. Each entry has
  // to survive the prune, and every file it reaches has to have been copied —
  // a gap here is a failed AI call in a shipped VSIX.
  for (const entry of ['index.js', 'index.mjs']) {
    if (sdkDropped.includes(entry))
      fail(
        `the SDK entry point ${entry} imports an optional peer dependency — leaving it out ` +
          'would ship an SDK that cannot load.',
      );
    if (!sdkSources.has(entry)) fail(`vendored SDK is missing ${entry}`);
    const missing = unresolvedImports(sdkSources, entry, sdkPkg);
    if (missing.length > 0)
      fail(`vendored SDK ${entry} reaches files the copy lacks: ${missing.join(', ')}`);
  }

  // What the bundle loads from the SDK has to be in the copy too. esbuild writes
  // the bundle immediately before this script runs in the extension's build;
  // run on its own, with no bundle yet, the script has no such import to check.
  const bundlePath = join(extensionDir, 'dist', 'extension.js');
  if (existsSync(bundlePath)) {
    for (const specifier of sdkSpecifiers(readFileSync(bundlePath, 'utf8'))) {
      const candidates = sdkEntryCandidates(specifier);
      const entry = candidates.find((candidate) => sdkSources.has(candidate));
      if (!entry) {
        const leftOut = candidates.some((candidate) => sdkDropped.includes(candidate));
        fail(
          `dist/extension.js loads "${specifier}", which the vendored SDK does not carry` +
            (leftOut
              ? ' — it imports an optional peer dependency, so the copy leaves it out.'
              : '.'),
        );
      }
      const missing = unresolvedImports(sdkSources, entry, sdkPkg);
      if (missing.length > 0)
        fail(`"${specifier}" reaches files the vendored SDK lacks: ${missing.join(', ')}`);
    }
  }

  // What ships of the SDK is what the bundle loads. AnthropicAdapter's dynamic
  // import() takes index.mjs and the .mjs it reaches; the CommonJS twin of each
  // file, which nothing requires, was a third of the VSIX's growth past 5 MB in
  // 1.86.0. Its dependencies follow: `@opentelemetry/api` ships each file in
  // both formats too. Run on its own, with no bundle to read, the copy keeps both.
  let unreached = [];
  let joined = 0;
  if (existsSync(bundlePath)) {
    const loads = sdkLoads(readFileSync(bundlePath, 'utf8'));
    const entries = loads
      .map(({ how, specifier }) =>
        (how === 'require' ? sdkRequireCandidates(specifier) : sdkEntryCandidates(specifier)).find(
          (candidate) => sdkSources.has(candidate),
        ),
      )
      .filter((entry) => entry !== undefined);
    if (entries.length > 0) {
      const reached = reachableFiles(sdkSources, entries, sdkPkg);
      unreached = [...sdkSources.keys()].filter((file) => !reached.has(file));
      const sdkDest = vendored.get(SDK_PKG);
      for (const file of unreached) rmSync(join(sdkDest, ...file.split('/')));
      const shipped = [...reached].map((file) => sdkSources.get(file));
      for (const { name, file } of unreachedInDependencies(shipped, dependencies)) {
        rmSync(join(vendored.get(name), ...file.split('/')));
        unreached.push(`${name}/${file}`);
      }

      // One import() of one entry: its files ship as one. Two entries would each
      // hold their own copy of what they share, so they keep the files apart.
      if (loads.length === 1 && loads[0].how === 'import' && entries[0].endsWith('.mjs')) {
        const entryFile = join(sdkDest, ...entries[0].split('/'));
        const script = joinedScript(entryFile, [...dependencies.keys()]);
        for (const file of reached) rmSync(join(sdkDest, ...file.split('/')));
        writeFileSync(entryFile, script);
        joined = reached.size;
      }
    }
  }

  for (const [name, dest] of vendored) {
    if (name === SDK_PKG && joined > 0) continue;
    for (const file of await filesMatching(dest, SCRIPT_FILE)) {
      writeFileSync(file, withoutComments(readFileSync(file, 'utf8')));
    }
  }

  const sizes = [];
  for (const [name, dest] of vendored)
    sizes.push(`${name} (${((await dirSize(dest)) / 1024).toFixed(0)} KB)`);
  const leftOut =
    sdkDropped.length > 0 ? `, less ${sdkDropped.length} files that need an optional peer` : '';
  const unreachedNote =
    unreached.length > 0 ? `, less ${unreached.length} files no load of the bundle reaches` : '';
  const joinedNote = joined > 0 ? `, ${joined} files of the SDK written as one` : '';
  console.log(
    `[vendor-ai-sdk] vendored ${sizes.join(' + ')}${leftOut}${unreachedNote}${joinedNote} → ${outDir}`,
  );
}

// Importing this module (from its test) must not vendor anything.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  await main(resolve(process.argv[2] ?? defaultExtDir));
