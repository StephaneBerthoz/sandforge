/**
 * The English each part of the panel loads, held to the keys it renders.
 *
 * A panel starts with the namespaces of the catalogue its shell renders
 * (i18n/panelCatalogue.ts), and each part it loads on demand — a page, an
 * overlay — brings the namespaces it renders beyond them (PanelRouter's
 * `page`, `withEnglish`). A namespace a part renders and does not name shows
 * its keys as text; one it names and does not render is parsed for nothing.
 * So does a piece of a namespace (i18n/englishPieces.ts), the sections of it
 * that load apart: a key of one is the piece's to bring, not its namespace's.
 *
 * The keys are read from the source, as the bundler reads it. Every key the
 * webview renders is written as a literal somewhere
 * (scripts/i18n-key-literals.test.mjs holds the code to that): a whole key,
 * the head of a family the code completes (`` t(`forgeRun.gaps.kind.${kind}`) ``),
 * or a namespace a tail-first builder appends to (`formatRelativeTimeI18n`).
 * Some are written in `@sandforge/shared` — the error catalogue's `errors.*`,
 * the templates' names — and reach a page through the function it imports
 * from there. What a part renders is what the files it reaches spell: its value
 * imports, followed through the webview's modules, through what it loads on
 * demand itself, and through the shared modules that define what it imports.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

import en from './i18n/locales/en.json';
import { ENGLISH_PIECES, englishOf as chunkOf, namespaceOf } from './i18n/englishPieces';
import panelCatalogue from './i18n/panelCatalogue';

const WEBVIEW_SRC = resolve(__dirname);
const SHARED_SRC = resolve(WEBVIEW_SRC, '..', '..', 'shared', 'src');
const MAIN = join(WEBVIEW_SRC, 'main.tsx');

/** The namespaces of the English catalogue: its top-level sections. */
const CATALOGUE_NAMESPACES: ReadonlySet<string> = new Set(Object.keys(en));

/** The piece that holds each section loaded apart from its namespace, by its path: `dataops.verify`. */
const PIECE_OF: ReadonlyMap<string, string> = new Map(
  Object.entries(ENGLISH_PIECES).flatMap(([piece, sections]) =>
    sections.map((section) => [`${namespaceOf(piece)}.${section}`, piece] as const),
  ),
);

/**
 * Files whose dotted literals only look like catalogue keys, as the key gate
 * lists them (scripts/i18n-key-literals.test.mjs).
 */
const NOT_CATALOGUE_KEYS: ReadonlySet<string> = new Set([
  join(WEBVIEW_SRC, 'styles', 'testing', 'vscodeThemes.ts'),
]);

/** The tail-first builder, called with the namespace it appends tails to. */
const TAIL_FIRST_BUILDER = 'formatRelativeTimeI18n';

/** The names of the calls that load a part with its English. */
const ENGLISH_LOADERS: ReadonlySet<string> = new Set(['page', 'withEnglish']);

/**
 * Keys the extension sends, which no webview file spells whole: each with
 * the file that renders it. The extension's Smart Action names its reason by
 * key, and its AI breaker the banner's words.
 */
const HOST_SENT_KEYS = [
  { key: 'home.smartAction.reasonClone', renderedBy: 'pages/Home/SmartActionCard.tsx' },
  { key: 'ai.error.overloaded', renderedBy: 'pages/AI/components/AIProviderStatusBanner.tsx' },
];

/**
 * The time the test that walks every part may take. It parses the source of
 * the whole panel, the later ones finding it read: 2 s on a runner, and from 7
 * to 16 where the coverage is measured too, past the 15 a test is given.
 */
const WHOLE_PANEL_TIMEOUT_MS = 60_000;

/**
 * What the code of a page spells and only a part loaded since makes it say, by
 * the file that spells it: the page does not bring it, and each part that
 * reaches the file does. DataOpsPage.english.test.tsx draws the page without.
 */
const SAID_ONCE_A_PART_IS_IN: Readonly<
  Record<string, Readonly<Record<string, readonly string[]>>>
> = {
  'pages/DataOps/DataOpsPage.tsx': {
    // What a masking in slices came to, and a template imported: acts of Masking.
    'pages/DataOps/DataOpsPage.tsx': [
      'dataops.slices.notify.',
      'dataops.templateLibrary.file.imported',
    ],
    // Handed to Masking, which draws it beside its template.
    'pages/DataOps/BackupCreate.tsx': ['dataops.slices.backup.'],
    // The page reads an answer, or an accord, with a function of each: the tabs draw them.
    'pages/DataOps/CreatedByRunUser.tsx': ['dataops.snapshot.'],
    'pages/DataOps/CreatedDuringRun.tsx': ['dataops.snapshot.'],
    'pages/DataOps/DataOpsAutomation.tsx': ['dataops.automation.'],
    'pages/DataOps/LeftWithoutCopy.tsx': ['dataops.snapshot.'],
    'pages/DataOps/RestoreValuesRefused.tsx': ['dataops.restoreLeftOut.'],
    'pages/shared/RunDeliverabilityLine.tsx': ['runResults.deliverability.'],
    // Refusals of what a tab asks. One that comes before their words is said
    // as the extension wrote it (dataOpsErrorWords).
    'pages/DataOps/dataOpsRefusal.ts': [
      'dataops.history.',
      'dataops.refused.',
      'dataops.slices.',
      'dataops.snapshot.',
    ],
    'pages/DataOps/readRefused.ts': ['dataops.readRefused.'],
    'pages/DataOps/restoreErased.ts': ['dataops.refused.', 'dataops.restoreConfirm.'],
    'pages/DataOps/templateFile.ts': ['dataops.templateEditor.', 'dataops.templateLibrary.'],
    '../../shared/src/utils/dataops-refusals.ts': [
      'dataops.history.',
      'dataops.refused.',
      'dataops.verify.refused.',
    ],
    '../../shared/src/utils/resume-refusals.ts': ['dataops.noResume.'],
  },
  'pages/Monitor/MonitorPage.tsx': {
    // Why a run was not cancelled, or taken up: asked for on the panel that lists the runs.
    'pages/Monitor/MonitorPage.tsx': ['monitor.liveOps.'],
  },
};

/**
 * The catalogue of hints spells, for every page that reads an error, what
 * `ErrorExplanation` alone says, with words it fetches itself
 * (hooks/useHintWords.ts): no page brings them. What a page words by a code in
 * place of the host's message is in `errors-told`, which it does.
 */
const HINTS = join(SHARED_SRC, 'utils', 'error-hints.ts');
const FETCHED_WITH_A_HINT = 'errors';

const label = (file: string): string => relative(WEBVIEW_SRC, file).replace(/\\/g, '/');

/** The value at a dotted path of the English catalogue, or undefined. */
function at(path: string): unknown {
  let node: unknown = en;
  for (const part of path.split('.')) {
    if (typeof node !== 'object' || node === null || !(part in node)) return undefined;
    node = (node as Record<string, unknown>)[part];
  }
  return node;
}

/** Whether `text` names an entry of the catalogue, a plural of one, or a flat family's stem. */
function namesAnEntry(text: string): boolean {
  if (at(text) !== undefined) return true;
  const segments = text.split('.');
  const stem = segments.pop() ?? '';
  const parent = at(segments.join('.'));
  return (
    typeof parent === 'object' &&
    parent !== null &&
    stem !== '' &&
    Object.keys(parent).some((key) => key.startsWith(stem))
  );
}

/** Whether a literal reads as a key of the catalogue. */
function isKey(text: string): boolean {
  return (
    /^[a-z][A-Za-z0-9]*\.[A-Za-z0-9_.]+$/.test(text) &&
    CATALOGUE_NAMESPACES.has(text.split('.')[0]) &&
    namesAnEntry(text)
  );
}

/**
 * What a loader names to bring the keys `text` stands for: the piece their
 * section loads with, or else their namespace. A head may stop inside the name
 * of a section, and then stands for each one it begins.
 */
function broughtBy(text: string): string[] {
  const [namespace, section = '', ...tail] = text.split('.');
  // Nothing past the namespace: the code completes the name of a flat entry.
  if (section === '') return [namespace];
  const strings: object = en[namespace as keyof typeof en];
  const sections =
    tail.length > 0 || section in strings
      ? [section]
      : Object.keys(strings).filter((key) => key.startsWith(section));
  return [...new Set(sections.map((key) => PIECE_OF.get(`${namespace}.${key}`) ?? namespace))];
}

function parse(name: string, text: string): ts.SourceFile {
  return ts.createSourceFile(
    name,
    text,
    ts.ScriptTarget.Latest,
    true,
    name.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
}

const parsed = new Map<string, ts.SourceFile>();
function source(file: string): ts.SourceFile {
  let tree = parsed.get(file);
  if (!tree) {
    tree = parse(file, readFileSync(file, 'utf8'));
    parsed.set(file, tree);
  }
  return tree;
}

/** The file a relative specifier names, or undefined for a non-source import (CSS, JSON). */
function resolveLocal(spec: string, from: string): string | undefined {
  const base = resolve(dirname(from), spec.replace(/\.js$/, ''));
  return [`${base}.ts`, `${base}.tsx`, join(base, 'index.ts'), join(base, 'index.tsx')].find(
    (candidate) => existsSync(candidate),
  );
}

/** What a file imports as values: relative modules now, relative modules on demand, and names from shared. */
interface FileImports {
  static: string[];
  dynamic: Array<{ spec: string; node: ts.CallExpression }>;
  shared: string[];
}

function importsIn(tree: ts.SourceFile): FileImports {
  const found: FileImports = { static: [], dynamic: [], shared: [] };
  for (const statement of tree.statements) {
    if (ts.isImportDeclaration(statement) && ts.isStringLiteral(statement.moduleSpecifier)) {
      const clause = statement.importClause;
      if (clause?.isTypeOnly) continue;
      const bindings = clause?.namedBindings;
      const named =
        bindings && ts.isNamedImports(bindings)
          ? bindings.elements.filter((element) => !element.isTypeOnly)
          : [];
      // `import { type A, type B } from …` imports nothing at run time.
      if (clause && !clause.name && bindings && ts.isNamedImports(bindings) && named.length === 0) {
        continue;
      }
      const spec = statement.moduleSpecifier.text;
      if (spec === '@sandforge/shared') {
        found.shared.push(...named.map((element) => (element.propertyName ?? element.name).text));
      } else if (spec.startsWith('.')) {
        found.static.push(spec);
      }
    }
    if (
      ts.isExportDeclaration(statement) &&
      !statement.isTypeOnly &&
      statement.moduleSpecifier &&
      ts.isStringLiteral(statement.moduleSpecifier) &&
      statement.moduleSpecifier.text.startsWith('.')
    ) {
      found.static.push(statement.moduleSpecifier.text);
    }
  }
  const visit = (node: ts.Node): void => {
    if (
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword &&
      node.arguments.length > 0 &&
      ts.isStringLiteralLike(node.arguments[0]) &&
      node.arguments[0].text.startsWith('.')
    ) {
      found.dynamic.push({ spec: node.arguments[0].text, node });
    }
    ts.forEachChild(node, visit);
  };
  visit(tree);
  return found;
}

/*
 * A file is read once: the walks below visit the same files from every part,
 * and the parts' graphs overlap, so each file's imports and namespaces are
 * kept as first read.
 */
const imported = new Map<string, FileImports>();
const importsOf = (file: string): FileImports => {
  let imports = imported.get(file);
  if (imports === undefined) {
    imports = importsIn(source(file));
    imported.set(file, imports);
  }
  return imports;
};

/** The keys a source spells, whole or by their head. */
function keysIn(tree: ts.SourceFile): Set<string> {
  const keys = new Set<string>();
  const words = new Set<string>();
  const visit = (node: ts.Node): void => {
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
      if (isKey(node.text)) keys.add(node.text);
      else words.add(node.text);
    }
    if (ts.isTemplateExpression(node)) {
      const head = /^([a-z][A-Za-z0-9]*)\./.exec(node.head.text);
      if (head && CATALOGUE_NAMESPACES.has(head[1])) keys.add(node.head.text);
    }
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === TAIL_FIRST_BUILDER
    ) {
      for (const argument of node.arguments) {
        if (!ts.isStringLiteralLike(argument)) continue;
        if (CATALOGUE_NAMESPACES.has(argument.text.split('.')[0])) keys.add(argument.text);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(tree);
  // A head that stops at its namespace, completed by a word with a dot of its
  // own, is a key of a section: `dataops.${'verify.done'}`.
  for (const head of [...keys].filter((key) => /^\w+\.$/.test(key))) {
    for (const word of words) {
      if (/^\w+\.[\w.]+$/.test(word) && isKey(head + word)) keys.add(head + word);
    }
  }
  return keys;
}

/** What a source needs brought: the namespaces, and the pieces of one, whose keys it spells. */
const englishIn = (tree: ts.SourceFile): Set<string> =>
  new Set([...keysIn(tree)].flatMap(broughtBy));

const spelled = new Map<string, ReadonlySet<string>>();
const keysSpelledIn = (file: string): ReadonlySet<string> => {
  let keys = spelled.get(file);
  if (keys === undefined) {
    keys = NOT_CATALOGUE_KEYS.has(file) ? new Set() : keysIn(source(file));
    spelled.set(file, keys);
  }
  return keys;
};

function sharedSources(dir = SHARED_SRC, acc: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) sharedSources(path, acc);
    else if (/\.ts$/.test(entry.name) && !/\.test\.ts$/.test(entry.name)) acc.push(path);
  }
  return acc;
}

let sharedIndex: Map<string, string[]> | undefined;
/** Which shared files define each name the package exports. */
function sharedDefinitions(): Map<string, string[]> {
  if (sharedIndex) return sharedIndex;
  const index = new Map<string, string[]>();
  for (const file of sharedSources()) {
    const text = readFileSync(file, 'utf8');
    const names = [
      ...text.matchAll(
        /^export\s+(?:declare\s+)?(?:async\s+)?(?:function\*?|const|let|var|class|enum)\s+([A-Za-z_$][\w$]*)/gm,
      ),
    ].map((match) => match[1]);
    for (const match of text.matchAll(/^export\s*\{([^}]*)\}\s*;/gm)) {
      for (const part of match[1].split(',')) {
        const name = part
          .trim()
          .split(/\s+as\s+/)
          .pop();
        if (name) names.push(name);
      }
    }
    for (const name of names) index.set(name, [...(index.get(name) ?? []), file]);
  }
  sharedIndex = index;
  return index;
}

/** The shared files `file` reaches through its own relative imports, itself included. */
function sharedClosure(file: string, seen: Set<string>): void {
  if (seen.has(file)) return;
  seen.add(file);
  for (const spec of importsOf(file).static) {
    const next = resolveLocal(spec, file);
    if (next) sharedClosure(next, seen);
  }
}

/** The webview files a part reaches, and the shared files behind what they import. */
interface CatalogueGraph {
  files: Set<string>;
  shared: Set<string>;
}

/**
 * The files `entry` reaches: its static value imports, and with
 * `followDynamic` the modules it loads on demand too — but for those it
 * loads with English of their own (`withEnglish`), which are parts of their
 * own ({@link nestedParts}).
 */
const reached = new Map<string, CatalogueGraph>();
function reach(entry: string, followDynamic: boolean): CatalogueGraph {
  const key = `${followDynamic ? 'dynamic' : 'static'}:${entry}`;
  const known = reached.get(key);
  if (known !== undefined) return known;
  const graph = reachOnce(entry, followDynamic);
  reached.set(key, graph);
  return graph;
}

function reachOnce(entry: string, followDynamic: boolean): CatalogueGraph {
  const files = new Set<string>();
  const shared = new Set<string>();
  const queue = [entry];
  while (queue.length > 0) {
    const file = queue.pop() as string;
    if (files.has(file)) continue;
    files.add(file);
    const imports = importsOf(file);
    const specs = followDynamic
      ? [
          ...imports.static,
          ...imports.dynamic
            .filter(({ node }) => declaredEnglish(node) === null)
            .map(({ spec }) => spec),
        ]
      : imports.static;
    for (const spec of specs) {
      const next = resolveLocal(spec, file);
      if (next) queue.push(next);
    }
    for (const name of imports.shared) {
      for (const definition of sharedDefinitions().get(name) ?? []) {
        sharedClosure(definition, shared);
      }
    }
  }
  return { files, shared };
}

/**
 * What the files of `graph` need brought: the namespaces, and the pieces of
 * one, whose keys they spell.
 *
 * @param later - Heads of keys left out, by the file that spells them.
 */
function englishOf(
  graph: CatalogueGraph,
  later: Readonly<Record<string, readonly string[]>> = {},
): Set<string> {
  const names = new Set<string>();
  for (const file of [...graph.files, ...graph.shared]) {
    const leftOut = later[label(file)] ?? [];
    for (const key of keysSpelledIn(file)) {
      if (leftOut.some((head) => key.startsWith(head))) continue;
      for (const name of broughtBy(key)) {
        if (file !== HINTS || name !== FETCHED_WITH_A_HINT) names.add(name);
      }
    }
  }
  return names;
}

/** A part of the panel loaded on demand, and the English its loader names. */
interface LazyPart {
  /** The file the part's chunk starts at. */
  file: string;
  /** Where it is loaded from. */
  from: string;
  /** The namespaces and the pieces its loader names, or null when it names none. */
  declared: string[] | null;
}

/** The English a dynamic import's loader names: the array its enclosing loader call ends with. */
function declaredEnglish(node: ts.Node): string[] | null {
  for (let parent = node.parent; parent; parent = parent.parent) {
    if (
      ts.isCallExpression(parent) &&
      ts.isIdentifier(parent.expression) &&
      ENGLISH_LOADERS.has(parent.expression.text)
    ) {
      const last = parent.arguments[parent.arguments.length - 1];
      if (!last || !ts.isArrayLiteralExpression(last)) return null;
      return last.elements.map((element) =>
        ts.isStringLiteralLike(element) ? element.text : `<${element.getText()}>`,
      );
    }
  }
  return null;
}

/** Every part the files of `graph` load on demand. */
function lazyParts(graph: CatalogueGraph): LazyPart[] {
  const parts: LazyPart[] = [];
  for (const from of graph.files) {
    for (const { spec, node } of importsOf(from).dynamic) {
      const file = resolveLocal(spec, from);
      if (file) parts.push({ file, from, declared: declaredEnglish(node) });
    }
  }
  return parts;
}

/**
 * The parts a part loads on demand with English of their own: the steps of
 * Forge past its input, which load `forgeRun` as they come, where the page
 * loads its input's `forge`.
 */
function nestedParts(part: LazyPart): LazyPart[] {
  return lazyParts(reach(part.file, true)).filter((nested) => nested.declared !== null);
}

/** A part loaded on demand inside another, with the English held when it renders. */
interface HeldPart {
  part: LazyPart;
  /** The shell's, its page's, and those of every part loaded on the way to it. */
  held: ReadonlySet<string>;
}

/**
 * Every part `part` loads on demand with English of its own, however deep:
 * Seed's flows load the verification of their results, and its history a
 * seed's removal and its verification, each a part inside a part. Each comes
 * with what is held when it renders: `held`, and the English of every part
 * loaded between.
 */
function nestedPartsDeep(
  part: LazyPart,
  held: ReadonlySet<string>,
  path: ReadonlySet<string> = new Set([part.file]),
): HeldPart[] {
  return nestedParts(part)
    .filter((nested) => !path.has(nested.file))
    .flatMap((nested) => [
      { part: nested, held },
      ...nestedPartsDeep(
        nested,
        new Set([...held, ...(nested.declared ?? [])]),
        new Set([...path, nested.file]),
      ),
    ]);
}

const sorted = (values: Iterable<string>): string[] => [...values].sort();

describe('the English a panel loads', () => {
  const shell = reach(MAIN, false);
  const shellEnglish = englishOf(shell);
  const parts = lazyParts(shell);
  const needed = (part: LazyPart): string[] =>
    sorted(
      [...englishOf(reach(part.file, true), SAID_ONCE_A_PART_IS_IN[label(part.file)])].filter(
        (n) => !shellEnglish.has(n),
      ),
    );

  /** Every part a page loads on demand, with the English held where it is drawn. */
  const nested = parts.flatMap((part) =>
    nestedPartsDeep(part, new Set([...shellEnglish, ...(part.declared ?? [])])),
  );
  /** Those of `drawn` whose loader does not name what they render beyond what is held, said each. */
  const misnamed = (drawn: readonly HeldPart[]): string[] => {
    const read = drawn.map(({ part, held }) => ({
      where: `${label(part.file)} (loaded by ${label(part.from)})`,
      declared: sorted(part.declared ?? []),
      renders: sorted([...englishOf(reach(part.file, true))].filter((n) => !held.has(n))),
    }));
    const lacked = new Map<string, Set<string>>();
    for (const { where, renders } of read) {
      lacked.set(where, new Set([...(lacked.get(where) ?? []), ...renders]));
    }
    return read
      .filter(
        ({ where, declared, renders }) =>
          renders.some((name) => !declared.includes(name)) ||
          declared.some((name) => !lacked.get(where)?.has(name)),
      )
      .map(
        ({ where, declared, renders }) =>
          `${where} renders ${renders.join(', ') || 'nothing'} beyond what its page and the ` +
          `parts around it hold, and loads ${declared.join(', ') || 'nothing'}`,
      );
  };

  it('reads a key written whole, as the head of a family, and through the tail-first builder', () => {
    const read = (text: string): string[] => sorted(englishIn(parse('probe.tsx', text)));
    expect(read("t('forgeRun.gaps.notRead')")).toEqual(['forgeRun']);
    expect(read("<Trans i18nKey='common.typeToConfirm' />")).toEqual(['common']);
    expect(read('t(`sync.history.status_${status}`)')).toEqual(['sync-results']);
    expect(read("formatRelativeTimeI18n(ts, t, 'home')")).toEqual(['home']);
    // A dotted string the catalogue does not hold is no key, nor a bare word.
    expect(read("t('forge.noSuchKeyAnywhere'); route === 'forge'")).toEqual([]);
  });

  it('reads a key of a section loaded apart as its piece’s, and any other as its namespace’s', () => {
    const read = (text: string): string[] => sorted(englishIn(parse('probe.tsx', text)));
    expect(read("t('runResults.owners.title')")).toEqual(['runResults-written']);
    expect(read('t(`runResults.owners.${kind}`)')).toEqual(['runResults-written']);
    expect(read("t('runResults.checkpoint.moreObjects')")).toEqual(['runResults']);
    // A head that stops inside the name of a section is each one it begins.
    expect(read('t(`runResults.c${rest}`)')).toEqual(['runResults', 'runResults-written']);
    // One that stops at the namespace is a flat entry's, unless a word of the
    // source completes it into a section.
    expect(read('t(`runResults.${key}`)')).toEqual(['runResults']);
    expect(read("const key = 'owners.title'; t(`runResults.${key}`)")).toEqual([
      'runResults',
      'runResults-written',
    ]);
  });

  it('follows a page into the shared modules that define what it imports', () => {
    const home = reach(join(WEBVIEW_SRC, 'pages', 'Home', 'HomePage.tsx'), true);
    // Through `panelWordingOf`, a webview hook reaches the error catalogue.
    expect(sorted([...home.shared].map((file) => relative(SHARED_SRC, file)))).toContain(
      join('utils', 'error-hints.ts'),
    );
    expect(englishOf(home).has('errors-told')).toBe(true);
    expect(englishOf(home).has('errors')).toBe(false);
  });

  it('starts every panel with the namespaces its shell renders, and only those', () => {
    // Positive control: the shell is read, and it renders the page names.
    expect(shell.files.has(join(WEBVIEW_SRC, 'PanelApp.tsx'))).toBe(true);
    expect(shellEnglish.has('nav')).toBe(true);
    expect(sorted(Object.keys(panelCatalogue))).toEqual(sorted(shellEnglish));
    // Less what loads apart from one: the lines only a run's results say.
    for (const [namespace, strings] of Object.entries(panelCatalogue)) {
      expect(strings).toEqual(chunkOf(namespace, en));
    }
  });

  it(
    'loads every page, overlay and the sidebar the panel shows on demand with the English it renders',
    { timeout: WHOLE_PANEL_TIMEOUT_MS },
    () => {
      const where = (part: LazyPart): string =>
        `${label(part.file)} (loaded by ${label(part.from)})`;
      // Eighteen pages, three overlays, the sidebar's dev-server branch and
      // the words a notification is said by.
      // The animation engine is fetched too, and draws nothing.
      const drawn = parts.filter(
        (part) => part.file !== join(WEBVIEW_SRC, 'motion', 'features.ts'),
      );
      expect(parts.length - drawn.length).toBe(1);
      expect(drawn.length).toBe(23);
      const offenders = drawn.flatMap((part) => {
        const renders = needed(part);
        if (part.declared === null) {
          return [`${where(part)} is loaded with no English of its own, and renders ${renders}`];
        }
        const declared = sorted(part.declared);
        if (declared.join() === renders.join()) return [];
        const missing = renders.filter((n) => !declared.includes(n));
        const extra = declared.filter((n) => !renders.includes(n));
        return [
          `${where(part)}: renders ${missing.join(', ') || 'nothing'} it does not load, ` +
            `loads ${extra.join(', ') || 'nothing'} it does not render`,
        ];
      });
      expect(offenders).toEqual([]);
    },
  );

  /*
   * Forge's English was parsed whole before its input painted: 46 kB, three
   * quarters of it the review's, the execution's and the results' words. The
   * steps past the input load those as they come (`forgeRun`), each beyond
   * the shell's and its page's namespaces, which are in when it renders.
   *
   * A part may be drawn from two places: the notes of a Sync run under its
   * results, which hold the words of a run's results, and fetched ahead by the
   * page, which does not. It names what one of them lacks.
   */
  it('loads each step a page loads on demand with the English it renders beyond its page’s', () => {
    const offenders = misnamed(nested);
    const forge = parts.find((part) => label(part.file) === 'pages/Forge/ForgePage.tsx');
    // Positive control: the four steps, and the input's past runs, AI draft,
    // the question asked before a template goes and the words of a request
    // refused as it came, are read as parts of their own.
    expect(sorted(nestedParts(forge!).map((step) => label(step.file)))).toEqual([
      'components/ui/DangerConfirm.tsx',
      'pages/Forge/ForgeAIPanel.tsx',
      'pages/Forge/ForgeDiscovery.tsx',
      'pages/Forge/ForgeExecution.tsx',
      'pages/Forge/ForgeHistoryPanel.tsx',
      'pages/Forge/ForgeRecordAsApex.tsx',
      'pages/Forge/ForgeResults.tsx',
      'pages/Forge/ForgeReview.tsx',
      'utils/refusalWords.ts',
      'utils/schemaIssueWords.ts',
    ]);
    expect(offenders).toEqual([]);
  });

  // Negative control: the page's namespace is in, and the section the part says
  // is not in it. A loader that names the namespace again, or nothing, is told.
  it('tells a part that says a section loaded apart and does not name its piece', () => {
    const results = 'pages/Sync/SyncRunResult.tsx';
    const said = nested.find(({ part }) => label(part.file) === results);
    expect(said?.part.declared).toContain('sync-results');
    for (const named of [[], ['sync']]) {
      const without = nested.map((drawn) =>
        drawn === said
          ? {
              ...drawn,
              part: {
                ...drawn.part,
                declared: [
                  ...(drawn.part.declared ?? []).filter((name) => name !== 'sync-results'),
                  ...named,
                ],
              },
            }
          : drawn,
      );
      expect(misnamed(without)).toEqual([
        expect.stringMatching(/^pages\/Sync\/SyncRunResult\.tsx .* renders .*sync-results/),
      ]);
    }
    // And a page: what is left out of what it brings is what is written down.
    const dataops = parts.find((part) => label(part.file) === 'pages/DataOps/DataOpsPage.tsx');
    const spelled = englishOf(reach(dataops!.file, true));
    expect(needed(dataops!)).not.toContain('dataops-acts');
    expect(spelled.has('dataops-acts')).toBe(true);
  });

  it('leaves out of what a page brings only keys its files spell, each brought by a part it loads', () => {
    for (const [page, files] of Object.entries(SAID_ONCE_A_PART_IS_IN)) {
      const part = parts.find((candidate) => label(candidate.file) === page);
      const graph = reach(part!.file, true);
      const reachedFiles = new Map([...graph.files, ...graph.shared].map((f) => [label(f), f]));
      const loaded = nestedParts(part!);
      for (const [file, heads] of Object.entries(files)) {
        const path = reachedFiles.get(file);
        expect(path, `${page} does not reach ${file}`).toBeDefined();
        for (const head of heads) {
          const keys = [...keysSpelledIn(path!)].filter((key) => key.startsWith(head));
          expect(keys, `${file} spells no ${head}`).not.toEqual([]);
          for (const name of new Set(keys.flatMap(broughtBy))) {
            expect(part!.declared, `${page} brings ${name}, spelled as ${head}`).not.toContain(
              name,
            );
            const bringing = loaded.filter(({ declared }) => declared?.includes(name));
            expect(bringing, `no part of ${page} brings ${name}`).not.toEqual([]);
          }
        }
      }
    }
  });

  /*
   * Forge's input step draws its past runs once it has painted, and its AI
   * draft when that tab opens, each from a chunk of its own
   * (forgeInputPanels.ts). Their English came with the page all the same: the
   * removal of a past run's records, the automation it mutes and the AI
   * draft's words, 45 kB of the 994 kB Forge parsed before its Record ID field
   * painted, against the 1 MB a page may (scripts/check-webview-assets.mjs).
   */
  it('loads the English of the panels Forge’s input draws once it has painted with those panels', () => {
    const forge = parts.find((part) => label(part.file) === 'pages/Forge/ForgePage.tsx');
    const panels: Record<string, string[]> = {
      'pages/Forge/ForgeHistoryPanel.tsx': [
        'automationMute',
        'orgAutomation',
        'removalReasons',
        'runRemoval',
      ],
      'pages/Forge/ForgeAIPanel.tsx': ['ai'],
      'pages/Forge/ForgeRecordAsApex.tsx': ['adminCopy', 'asCode', 'forgeAsApex'],
    };
    // Positive control: each panel renders the namespaces it is held to here.
    for (const [file, namespaces] of Object.entries(panels)) {
      const renders = englishOf(reach(join(WEBVIEW_SRC, file), true));
      expect(namespaces.filter((namespace) => !renders.has(namespace))).toEqual([]);
    }
    const page = needed(forge!);
    expect(page).toContain('forge');
    expect(
      Object.values(panels)
        .flat()
        .filter((namespace) => page.includes(namespace)),
    ).toEqual([]);
  });

  /*
   * A key spelled outside its namespace brings the whole namespace: the hook
   * every query goes through put Seed's 20 kB on ten pages for three words,
   * Home parsed Onboarding's 34 kB for a banner, and the removal and currency
   * views Forge shares put its 59 kB on Seed, Sync, Frozen and Autopilot.
   * Migration and Automation parsed the 30 kB of Sync and the 9 kB of Compare
   * for the 3 kB the object set, the schedules and the org and category
   * pickers they reuse say. The words a part shares live in the shell's
   * namespaces or in one of their own (runRemoval, runResults, orgAutomation,
   * syncParts, compareParts), and no page loads these again.
   */
  it('loads no other page’s English for the words a shared part says', () => {
    const notLoaded: Record<string, string[]> = {
      // Home lists the modules in the launcher's groups and leads with its
      // heroes, in the launcher's words: its 2 kB are loaded, not copied.
      'pages/Home/HomePage.tsx': ['forge', 'onboarding', 'org', 'seed'],
      'pages/OrgManager/OrgManagerPage.tsx': ['monitor', 'seed', 'sidePanel'],
      // The steps past its input bring their own words (forgeRun) as they come.
      'pages/Forge/ForgePage.tsx': ['forgeRun', 'frozen', 'org', 'seed', 'sync'],
      'pages/Frozen/FrozenPage.tsx': ['forge', 'org', 'seed'],
      'pages/Monitor/MonitorPage.tsx': ['org', 'reports', 'seed', 'sidePanel', 'sync'],
      'pages/Compare/ComparePage.tsx': ['org', 'seed', 'sidePanel'],
      'pages/DataOps/DataOpsPage.tsx': ['org', 'seed'],
      'pages/Automation/AutomationPage.tsx': [
        'compare',
        'dataops',
        'org',
        'seed',
        'sidePanel',
        'sync',
      ],
      'pages/Migration/MigrationPage.tsx': ['automation', 'org', 'seed', 'sync'],
      'pages/Reports/ReportsContainer.tsx': ['org', 'seed'],
      'pages/Settings/SettingsPage.tsx': ['org', 'seed'],
      'pages/Seed/SeedPage.tsx': ['forge', 'frozen', 'help', 'org', 'sidePanel', 'sync'],
      'pages/Sync/SyncPage.tsx': [
        'automation',
        'forge',
        'frozen',
        'onboarding',
        'org',
        'reports',
        'seed',
        'sidePanel',
      ],
      'pages/Autopilot/AutopilotPage.tsx': ['forge', 'org', 'seed'],
    };
    const offenders = Object.entries(notLoaded).flatMap(([page, namespaces]) => {
      const part = parts.find((candidate) => label(candidate.file) === page);
      if (!part) return [`${page} is not a part the panel loads`];
      const renders = needed(part).map(namespaceOf);
      return namespaces
        .filter((namespace) => renders.includes(namespace))
        .map((namespace) => `${page} renders keys of "${namespace}"`);
    });
    expect(offenders).toEqual([]);
  });

  /*
   * Sync parsed 980.7 kB before it painted and DataOps 977.7, of the 1 MB a
   * page could (scripts/check-webview-assets.mjs), for a few words of other
   * pages: Sync loaded Recovery's English (18 kB) for the line on the
   * integrations that still call production, Migration's (9.5 kB) for the
   * name of a saved configuration and two org pickers, and Home's for
   * "Cancelled"; DataOps a Forge run's (96 kB) for Verify the masking and a
   * removal's (37 kB) for its automation listing. Those words live where
   * the pages that say them load them: `productionEndpoints`, `syncParts`,
   * `dataops` and `orgAutomation`. Seed waited for 90 kB of words its
   * gallery does not show, those of its flows and of the seeds it kept,
   * which now load with each. DataOps came back past its 960 kB, 16 of them
   * the words of a verification and of the values a masking could not write,
   * said by the tabs it loads once it has painted.
   */
  it('loads before a page paints no namespace for words another page or a later part says', () => {
    const notBeforePaint: Record<string, string[]> = {
      'pages/Sync/SyncPage.tsx': ['home', 'migration', 'recovery'],
      'pages/DataOps/DataOpsPage.tsx': [
        'forgeRun',
        'maskedValues',
        'maskingVerify',
        'removalReasons',
        'runRemoval',
      ],
      'pages/Seed/SeedPage.tsx': [
        'anonymizationMode',
        'automationMute',
        'checkpointNotes',
        'grappe',
        'home',
        'list',
        'orgAutomation',
        'pagination',
        'recovery',
        'removalReasons',
        'runRemoval',
        'runResults',
      ],
    };
    const offenders = Object.entries(notBeforePaint).flatMap(([page, namespaces]) => {
      const part = parts.find((candidate) => label(candidate.file) === page);
      if (!part) return [`${page} is not a part the panel loads`];
      const loads = [...(part.declared ?? []), ...needed(part)].map(namespaceOf);
      return namespaces
        .filter((namespace) => loads.includes(namespace))
        .map((namespace) => `${page} loads "${namespace}" before it paints`);
    });
    expect(offenders).toEqual([]);
    // Positive control: a seed's removal and the verification of what it
    // wrote are read as parts inside the parts of Seed that load them.
    const seed = parts.find((part) => label(part.file) === 'pages/Seed/SeedPage.tsx');
    const inside = nestedPartsDeep(seed!, new Set(shellEnglish)).map(({ part }) =>
      label(part.file),
    );
    expect(inside).toEqual(
      expect.arrayContaining([
        'pages/Seed/SeedRunHistory.tsx',
        'pages/Seed/SeedRunRemoval.tsx',
        'pages/Seed/SeedRunVerify.tsx',
      ]),
    );
  });

  /*
   * Sync parsed 955.7 kB of the 960 kB a page may before it painted, Quick
   * Sync's flow among them: its three steps and their preview, 24 kB of script
   * for a flow the page never opens on (its card opens it, SyncPage's
   * `quickSyncActive` starts false). The flow is a chunk of its own, fetched
   * when the card opens it, as the tabs past Sync are. What a run did, some
   * 40 kB the page draws once one has ended, took it back past them.
   */
  it('parses before Sync paints none of the parts it never opens on', () => {
    const sync = parts.find((part) => label(part.file) === 'pages/Sync/SyncPage.tsx');
    const beforePaint = sorted([...reach(sync!.file, false).files].map(label));
    const drawnLater = [
      'pages/Sync/QuickSync/QuickSyncFlow.tsx',
      'pages/Sync/QuickSync/QuickSyncObjectStep.tsx',
      'pages/Sync/QuickSync/QuickSyncPreviewStep.tsx',
      'pages/Sync/QuickSync/useQuickSyncFlow.ts',
      'pages/Sync/SyncHistoryPanel.tsx',
      'pages/Sync/SyncSchedulePanel.tsx',
      'pages/Sync/RealTimeSyncPanel.tsx',
      'pages/Sync/SyncRunResult.tsx',
      'pages/Sync/SyncOutcome.tsx',
      'pages/Sync/SyncWrittenLines.tsx',
      'pages/Sync/SyncAnonymizedLine.tsx',
      'components/ui/MutedAutomationResult.tsx',
      'components/ui/RecordErrorGroups.tsx',
      'pages/Forge/ForgeContactPointsResult.tsx',
      'pages/Forge/ForgeCurrenciesResult.tsx',
    ];
    expect(drawnLater.filter((file) => beforePaint.includes(file))).toEqual([]);
    // Positive control: the card that opens the flow is drawn on the first
    // screen, and the flow is still a part the page loads.
    expect(beforePaint).toContain('pages/Sync/QuickSync/QuickSyncCard.tsx');
    expect(nestedParts(sync!).map((part) => label(part.file))).toContain(drawnLater[0]);
  });

  it('loads the English of the keys the extension sends with the part that renders them', () => {
    for (const { key, renderedBy } of HOST_SENT_KEYS) {
      expect(namesAnEntry(key)).toBe(true);
      const file = join(WEBVIEW_SRC, renderedBy);
      const showing = parts.filter((part) => reach(part.file, true).files.has(file));
      expect(showing.length).toBeGreaterThan(0);
      for (const part of showing) {
        expect([...shellEnglish, ...(part.declared ?? [])]).toEqual(
          expect.arrayContaining(broughtBy(key)),
        );
      }
    }
  });
});
