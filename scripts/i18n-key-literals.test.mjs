/**
 * A key that reaches `t()` has to exist, however it got there.
 *
 * The parity gate already refuses a `t('a.b')` whose key no locale defines,
 * but it reads the literal out of the call — so it only ever saw a key written
 * inline. `AutopilotGraph/GraphLegend.tsx` kept its ten labels in a table:
 *
 *     const NODE_STATUSES = [{ labelKey: 'autopilot.graph.legend.pending', … }]
 *     …
 *     <span>{t(item.labelKey)}</span>
 *
 * The literal never appears as an argument to `t`, so nothing checked it, and
 * the catalogue has those entries one level up (`autopilot.graph.pending`).
 * All ten rendered as their own key — "autopilot.graph.legend.pending" — on the
 * Autopilot page of every release until 1.23.1, in all six languages.
 *
 * Two rules, and neither needs to know how the key travels:
 *
 *  - RULE 1, literals. Any string literal in the webview whose first dotted
 *    segment is a top-level section of `en.json` is a catalogue key, and has to
 *    resolve to a string. Over the current tree that shape matches ~1530
 *    literals that resolve and, with the two exclusions below, none that do
 *    not. A literal that resolves to an *object* passes only if the code builds
 *    keys under it (RULE 2), since that is a family prefix rather than a key.
 *
 *  - RULE 2, families. Every `` t(`a.b.${x}`) `` head has to name a family the
 *    catalogue actually fills, in every language — at least one member, and
 *    never a bare string. `sync.history.status_${status}` resolved to the
 *    *string* `sync.history.status` ("Status"), and `sync.schedules.result_…`
 *    to nothing at all: a finished run showed "sync.history.status_failure" in
 *    its own history table. Flat families (`common.orgStatus_`) are read as
 *    sibling keys sharing the stem, which is how they are written.
 *
 * What neither rule can do is notice a family that is missing ONE member —
 * `autopilot.graph` had seven of `AutopilotNodeStatus`'s eight, so a queued
 * node showed `autopilot.graph.queued`. RULE 3 asks the compiler which values
 * each template may take, and wants the key of every one of them. It read a list
 * of thirteen families kept by hand, and the panel of an Autopilot run drew
 * "autopilot.step3.every_personal_field", from a fourteenth nobody had added.
 *
 * Run: node --test scripts/i18n-key-literals.test.mjs
 */
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const LOCALES_DIR = join('packages', 'webview', 'src', 'i18n', 'locales');
const WEBVIEW_SRC = join('packages', 'webview', 'src');

/**
 * Files holding dotted literals that only look like catalogue keys.
 * Each one is named, with what its literals really are, so the exclusion
 * cannot quietly grow to cover a file that does hold keys.
 */
const NOT_CATALOGUE_KEYS = new Map([
  [
    'styles/testing/vscodeThemes.ts',
    "VS Code theme colour ids — `list.hoverBackground`, `notifications.border`. They collide with the catalogue's `list` and `notifications` sections by coincidence.",
  ],
  [
    'components/ui/InfoTooltip.tsx',
    'The ids a tooltip had before it was renamed — `help.seed.selectObjects` — which a dismissal kept in webview state still names. They were keys once; the tooltips render the keys their callers pass.',
  ],
]);

/**
 * RULE 4 — the builder whose literal half is the TAIL.
 *
 * `formatRelativeTimeI18n(ts, t, keyPrefix)` does `` t(`${keyPrefix}.justNow`) ``,
 * so neither half of the key is written out anywhere: the call site passes the
 * namespace and the function appends the tail. Both prefixes it is called with
 * are listed here with the tails it appends, and every pair has to resolve —
 * a namespace that gained a caller but no strings shows "home.hoursAgo" on the
 * Home page. `tails` is read off the function so the list cannot drift from it.
 */
const TAIL_FIRST = {
  builder: 'packages/webview/src/utils/formatters.ts',
  fn: 'formatRelativeTimeI18n',
  prefixes: ['home', 'common.relativeTime'],
};

const read = (...parts) => readFileSync(join(repoRoot, ...parts), 'utf8');
const locale = (name) => JSON.parse(read(LOCALES_DIR, name));

function localeNames() {
  return readdirSync(join(repoRoot, LOCALES_DIR))
    .filter((name) => name.endsWith('.json'))
    .sort();
}

/** The value at a dotted path, or undefined. */
export function at(catalogue, path) {
  return path
    .split('.')
    .filter(Boolean)
    .reduce((node, part) => (node && typeof node === 'object' ? node[part] : undefined), catalogue);
}

/** Whether `path` names a string, counting i18next's plural suffixes. */
export function resolvesToText(catalogue, path) {
  if (typeof at(catalogue, path) === 'string') return true;
  return ['zero', 'one', 'two', 'few', 'many', 'other'].some(
    (category) => typeof at(catalogue, `${path}_${category}`) === 'string',
  );
}

/**
 * The members a family prefix has in `catalogue`.
 *
 * `syncParts.operations.` is a nested object, and its members are its keys.
 * `common.orgStatus_` is flat: the head's last segment is the stem of sibling keys
 * (`orgStatus_connected`), and the stem itself, where it exists as a key of its
 * own, is not a member.
 */
export function familyMembers(catalogue, head) {
  const trimmed = head.replace(/\.$/, '');
  const node = at(catalogue, trimmed);
  if (node && typeof node === 'object') return Object.keys(node).sort();
  const segments = trimmed.split('.');
  const stem = segments.pop();
  const parent = at(catalogue, segments.join('.'));
  if (parent && typeof parent === 'object') {
    return Object.keys(parent)
      .filter((key) => key !== stem && key.startsWith(stem))
      .sort();
  }
  return [];
}

function sources(dir = WEBVIEW_SRC, acc = []) {
  for (const name of readdirSync(join(repoRoot, dir))) {
    const path = join(dir, name);
    if (statSync(join(repoRoot, path)).isDirectory()) sources(path, acc);
    else if (/\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name)) acc.push(path);
  }
  return acc;
}

const label = (file) => relative(WEBVIEW_SRC, file).replace(/\\/g, '/');

/** Every string literal shaped like a dotted catalogue key. */
const DOTTED_LITERAL = /(['"])([a-z][a-zA-Z0-9_]*(?:\.[a-zA-Z0-9_]+)+)\1/g;

/** The literal head of every `` t(`head${…}`) ``, i.e. every family prefix the code builds. */
const FAMILY_HEAD = /\bt\(\s*`([^`$]*)\$\{/g;

export function familyHeads(source) {
  return [...source.matchAll(FAMILY_HEAD)].map((match) => match[1]).filter(Boolean);
}

const allSources = () => sources().map((file) => ({ file, source: read(file) }));

test('the units of the two rules behave', () => {
  const catalogue = {
    sync: { history: { status: 'Status', status_failure: 'Failed' } },
    a: { b: 'x' },
  };
  assert.equal(resolvesToText(catalogue, 'a.b'), true);
  assert.equal(resolvesToText(catalogue, 'a'), false, 'an object is not text');
  assert.deepEqual(familyMembers(catalogue, 'sync.history.status_'), ['status_failure']);
  assert.deepEqual(familyMembers(catalogue, 'sync.'), ['history']);
  assert.deepEqual(familyMembers(catalogue, 'nope.'), []);
  assert.deepEqual(familyHeads('t(`sync.operations.${op}`) t(`x`) t(`${p}.justNow`)'), [
    'sync.operations.',
  ]);
});

test('every literal shaped like a catalogue key resolves to text', () => {
  const en = locale('en.json');
  const namespaces = new Set(Object.keys(en));
  const files = allSources();
  const heads = new Set(
    files.flatMap(({ source }) => familyHeads(source)).map((h) => h.replace(/\.$/, '')),
  );

  let checked = 0;
  const offenders = [];
  for (const { file, source } of files) {
    if (NOT_CATALOGUE_KEYS.has(label(file))) continue;
    for (const match of source.matchAll(DOTTED_LITERAL)) {
      const key = match[2];
      if (!namespaces.has(key.split('.')[0])) continue;
      checked++;
      if (resolvesToText(en, key)) continue;
      // A prefix the code builds keys under is a family, not a key.
      if (heads.has(key) && typeof at(en, key) === 'object') continue;
      if (TAIL_FIRST.prefixes.includes(key) && typeof at(en, key) === 'object') continue;
      offenders.push(`${label(file)}: ${JSON.stringify(key)} → ${typeof at(en, key)}`);
    }
  }
  // The shape is common enough that a broken matcher would be invisible.
  assert.ok(checked > 1000, `only ${checked} key-shaped literals seen — has the matcher broken?`);
  assert.deepEqual(offenders, []);
});

test('every key family the code builds is filled, in every language', () => {
  const heads = [...new Set(allSources().flatMap(({ source }) => familyHeads(source)))].sort();
  assert.ok(heads.length > 15, `only ${heads.length} key families found — has the matcher broken?`);

  const offenders = [];
  for (const name of localeNames()) {
    const catalogue = locale(name);
    for (const head of heads) {
      const members = familyMembers(catalogue, head);
      if (members.length === 0) {
        const trimmed = head.replace(/\.$/, '');
        offenders.push(
          `${name}: t(\`${head}\${…}\`) has no member — "${trimmed}" is ${typeof at(catalogue, trimmed)}`,
        );
      }
    }
  }
  assert.deepEqual(offenders, []);
});

/**
 * RULE 3 — keys a type allows and the page never builds, each with what stops
 * it. An entry whose key resolves, or that no template can build, is refused.
 */
const NEVER_BUILT = {
  'a route kept for the state an older version saved: no list holds it': ['nav.welcome'],
  'the two lists of modules hold none of these pages': [
    'moduleSummary.home',
    'moduleSummary.orgs',
    'moduleSummary.settings',
    'moduleSummary.help',
    'moduleSummary.welcome',
  ],
  'METHODS, the methods the review offers, leaves it out': ['forgeRun.anonMethod.constant'],
  'a line that was not compared cannot be deployed': ['compare.change.not_compared'],
  'takesThreshold() draws the field for the conditions that have one': [
    'automation.conditionThreshold.previousSucceeded',
    'automation.conditionThreshold.previousFailed',
  ],
  'said only of a trigger its page calls idle, which these never are': [
    'automation.triggerSoon.schedule',
    'automation.triggerSoon.sandbox_refresh',
  ],
  'each is said alone, and never beside another reason': [
    'sync.delta.also.unreadable',
    'sync.delta.also.reset',
    'sync.delta.also.first_run',
    'sync.delta.also.no_modstamp',
    'sync.delta.also.not_saved',
  ],
};

/**
 * Templates given a value typed as any text, with what holds it to a key that
 * exists. One that has a `defaultValue` needs none: it is shown instead.
 */
const HELD_ELSEWHERE = {
  '`common.transformTypes.${type}`': 'asked of i18n.exists() first',
  '`seed.persona.builtIn.${persona.id}.${part}`': 'asked of i18n.exists() first',
  '`forgeRun.review.gapsRead.part.${part}`': 'asked of i18n.exists() first',
  '`forgeRun.gaps.detail.${DETAIL_LABEL_OF[key] ?? key}`': 'ReviewGapsTab.locales.test.tsx',
  '`forgeRun.gaps.detailValue.${key}.${value}`': 'ReviewGapsTab.locales.test.tsx',
  '`forgeRun.gaps.detailSentence.${key}.${String(value)}`': 'ReviewGapsTab.locales.test.tsx',
  '`seed.clone.error.${code}`': 'CLONE_ERROR_CODES and REFUSAL_CODES',
  '`sync.transformConfig.${key}`': 'CONFIG_FIELDS',
  '`automation.${labels}.${key}`': 'REWIND_ACCEPTANCES and MASKING_ACCEPTANCES',
  '`compare.deployment.progress.${progress.currentStep}`': 'the steps of MetadataDeployer.ts',
};

/** The values a type allows, as a template writes them; undefined when it may be anything. */
function valuesOf(type) {
  const values = (type.isUnion() ? type.types : [type]).map((part) =>
    part.isStringLiteral() || part.isNumberLiteral() ? String(part.value) : undefined,
  );
  return values.includes(undefined) ? undefined : values;
}

/** Each template of the webview that builds a catalogue key, with the keys its types allow. */
function builtKeys(namespaces) {
  const webview = join(repoRoot, 'packages', 'webview');
  const config = join(webview, 'tsconfig.json');
  const { fileNames, options } = ts.parseJsonConfigFileContent(
    ts.readConfigFile(config, ts.sys.readFile).config,
    ts.sys,
    webview,
    undefined,
    config,
  );
  // The shared types from their source: a build is another day's, or none.
  const paths = { '@sandforge/shared': [join(repoRoot, 'packages', 'shared', 'src', 'index.ts')] };
  const program = ts.createProgram(fileNames, { ...options, noEmit: true, paths });
  const checker = program.getTypeChecker();
  const built = [];
  for (const file of program.getSourceFiles()) {
    if (!file.fileName.includes('/packages/webview/src/')) continue;
    const visit = (node) => {
      ts.forEachChild(node, visit);
      if (!ts.isTemplateExpression(node)) return;
      const [namespace, ...rest] = node.head.text.split('.');
      if (rest.length === 0 || !namespaces.has(namespace)) return;
      let keys = [node.head.text];
      for (const { expression, literal } of node.templateSpans) {
        const values = valuesOf(checker.getTypeAtLocation(expression));
        keys = values && keys?.flatMap((key) => values.map((v) => `${key}${v}${literal.text}`));
      }
      const fallback = ts.isCallExpression(node.parent) ? node.parent.arguments[1] : undefined;
      built.push({
        file: relative(webview, file.fileName).replace(/\\/g, '/'),
        template: node.getText(file),
        keys,
        hasDefault:
          fallback !== undefined &&
          (!ts.isObjectLiteralExpression(fallback) || /defaultValue/.test(fallback.getText(file))),
      });
    };
    visit(file);
  }
  return built;
}

test('every key a template builds resolves, for each value its types allow', () => {
  const catalogues = localeNames().map((name) => [name, locale(name)]);
  const built = builtKeys(new Set(Object.keys(locale('en.json'))));
  assert.ok(built.length > 150, `only ${built.length} templates read — has the matcher broken?`);
  const graph = built.filter(({ template }) => template.startsWith('`autopilot.graph.'));
  assert.ok(
    graph.some(({ keys }) => keys?.includes('autopilot.graph.queued')),
    'a union of the shared types no longer reaches the templates',
  );

  const never = new Set(Object.values(NEVER_BUILT).flat());
  const unused = new Set([...never, ...Object.keys(HELD_ELSEWHERE)]);
  const offenders = [];
  for (const { file, template, keys, hasDefault } of built) {
    if (!keys) {
      unused.delete(template);
      if (!hasDefault && !(template in HELD_ELSEWHERE)) {
        offenders.push(`${file}: ${template} is given any text — type its value, or name it`);
      }
      continue;
    }
    for (const key of keys) {
      const missing = catalogues.filter(([, catalogue]) => !resolvesToText(catalogue, key));
      if (missing.length === 0) continue;
      unused.delete(key);
      if (!never.has(key)) {
        offenders.push(`${file}: ${key} — in no ${missing.map(([name]) => name).join(', ')}`);
      }
    }
  }
  assert.deepEqual(offenders, []);
  assert.deepEqual([...unused], [], 'exempted, and no longer missing or no longer built');
});

/** The tails a builder appends: every `` t(`${x}.tail`) `` in its source. */
export function appendedTails(source) {
  return [...source.matchAll(/\bt\(\s*`\$\{[^}]*\}\.([A-Za-z0-9_]+)`/g)]
    .map((match) => match[1])
    .sort();
}

test('the tails are read off the builder', () => {
  assert.deepEqual(appendedTails('t(`${p}.justNow`); t(`${p}.hoursAgo`, {count})'), [
    'hoursAgo',
    'justNow',
  ]);
  assert.deepEqual(appendedTails('t(`sync.x.${v}`)'), [], 'a prefix-first call appends no tail');
});

test('every prefix a tail-first builder is called with has each of its tails', () => {
  const tails = appendedTails(read(TAIL_FIRST.builder));
  assert.ok(tails.length >= 2, `only ${tails.length} tail(s) found in ${TAIL_FIRST.builder}`);

  const { fn } = TAIL_FIRST;
  const files = allSources();
  const callers = files
    .filter(({ source }) => source.includes(`${fn}(`))
    .map(({ file }) => label(file));

  const offenders = [];
  for (const prefix of TAIL_FIRST.prefixes) {
    // A declared prefix has to be one a call really passes, or it exempts nothing.
    const quoted = [`'${prefix}'`, `"${prefix}"`];
    const passed = files.some(({ source }) =>
      source
        .split(`${fn}(`)
        .slice(1)
        .some((call) => quoted.some((literal) => call.slice(0, 400).includes(literal))),
    );
    if (!passed) {
      offenders.push(`no ${fn}() call passes "${prefix}" — callers: ${callers.join(', ')}`);
    }
    for (const name of localeNames()) {
      const catalogue = locale(name);
      for (const tail of tails) {
        if (!resolvesToText(catalogue, `${prefix}.${tail}`)) {
          offenders.push(`${name}: ${prefix}.${tail} — ${fn} appends "${tail}"`);
        }
      }
    }
  }
  assert.deepEqual(offenders, []);
});

test('every excluded file still exists, so no exclusion outlives its file', () => {
  const present = new Set(sources().map(label));
  for (const [file, why] of NOT_CATALOGUE_KEYS) {
    assert.ok(present.has(file), `${file} is gone — drop its exclusion (${why})`);
  }
});
