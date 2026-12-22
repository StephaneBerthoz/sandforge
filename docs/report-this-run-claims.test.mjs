/**
 * Keeps "Report this run" true to the bug form it fills, and to what it says
 * of itself.
 *
 * The link fills `.github/ISSUE_TEMPLATE/bug_report.yml` through the query of
 * its address, field by field id; three of the fields are lists, which GitHub
 * fills only from an option's exact text. `issueUrl.ts` holds its own copy of
 * the ids and of the options, and `ReportHandler.ts` its own names of the
 * systems. Its unit test compared the ids to a third copy, written in the
 * test: an id or an option renamed in the form would have left the field
 * blank, every test green.
 *
 * Then what the link says. Its click opens an address on github.com that
 * already carries the versions, the counts and the codes, before anything is
 * submitted: "nothing is sent until you submit it" was false to the letter.
 * What holds is that nothing is published until the person submits the form.
 *
 *   node --test docs/report-this-run-claims.test.mjs
 */
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const docsDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(docsDir, '..');
const read = (...parts) => readFileSync(join(repoRoot, ...parts), 'utf8');

const TEMPLATE_DIR = ['.github', 'ISSUE_TEMPLATE'];
const ISSUE_URL = ['packages', 'webview', 'src', 'utils', 'issueUrl.ts'];
const REPORT_HANDLER = ['packages', 'extension', 'src', 'bridge', 'handlers', 'ReportHandler.ts'];

/**
 * The fields of an issue form, each by its id: its type, and the options of a
 * list. Read line by line: the form is written in the one shape GitHub
 * documents, a list item per field, `id` and `options` under it, the options
 * inline (`[a, b]`) or one per line.
 */
function formFields(yaml) {
  const fields = new Map();
  let field = null;
  let inOptions = false;
  for (const line of yaml.split(/\r?\n/)) {
    const item = /^ {2}- type: (\S+)\s*$/.exec(line);
    if (item) {
      field = { type: item[1], options: [] };
      inOptions = false;
      continue;
    }
    if (!field) continue;
    const id = /^ {4}id: (\S+)\s*$/.exec(line);
    if (id) {
      fields.set(id[1], field);
      continue;
    }
    const inline = /^ {6}options: \[(.*)\]\s*$/.exec(line);
    if (inline) {
      field.options = inline[1].split(',').map((option) => option.trim());
      inOptions = false;
      continue;
    }
    if (/^ {6}options:\s*$/.test(line)) {
      inOptions = true;
      continue;
    }
    const option = inOptions ? /^ {8}- (.+?)\s*$/.exec(line) : null;
    if (option) {
      field.options.push(option[1]);
      continue;
    }
    if (inOptions && !/^ {8}/.test(line)) inOptions = false;
  }
  return fields;
}

/** The quoted strings of the array or object literal assigned to `name` in `source`. */
function literalOf(source, name) {
  const declared = new RegExp(`const ${name}\\b[^=]*=\\s*([[{])`).exec(source);
  assert.ok(declared, `${name} is declared in the source`);
  const close = declared[1] === '[' ? ']' : '}';
  const start = declared.index + declared[0].length;
  const body = source.slice(start, source.indexOf(close, start));
  const strings = [...body.matchAll(/'([^']*)'/g)].map((found) => found[1]);
  assert.ok(strings.length > 0, `${name} holds strings`);
  return strings;
}

/** The values of an object literal: the strings after a colon. */
function valuesOf(source, name) {
  const declared = new RegExp(`const ${name}\\b[^=]*=\\s*\\{`).exec(source);
  assert.ok(declared, `${name} is declared in the source`);
  const start = declared.index + declared[0].length;
  const body = source.slice(start, source.indexOf('}', start));
  return [...body.matchAll(/:\s*'([^']*)'/g)].map((found) => found[1]);
}

const sorted = (list) => [...list].sort();

const form = formFields(read(...TEMPLATE_DIR, 'bug_report.yml'));
const issueUrl = read(...ISSUE_URL);

test('the bug form is read: its lists and their options', () => {
  // A reader that found nothing would let every comparison below pass.
  for (const id of ['version', 'vscode', 'os', 'sfcli', 'module', 'orgtype', 'steps', 'actual']) {
    assert.ok(form.has(id), `the form declares ${id}`);
  }
  assert.ok(form.get('module').options.length > 5);
});

test('the link names the bug form by a file of the issue templates', () => {
  const template = /\['template', '([^']+)'\]/.exec(issueUrl)?.[1];
  assert.equal(template, 'bug_report.yml');
  assert.ok(existsSync(join(repoRoot, ...TEMPLATE_DIR, template)));
});

test('every field the link fills is a field id of the bug form', () => {
  // `template` and `title` are GitHub's own parameters, not fields of the form.
  const filled = literalOf(issueUrl, 'ISSUE_FORM_FIELDS').filter(
    (field) => field !== 'template' && field !== 'title',
  );
  assert.ok(filled.length >= 7);
  const missing = filled.filter((field) => !form.has(field));
  assert.deepEqual(missing, [], `fields the link fills and the form does not declare: ${missing}`);
});

test('the link takes for each list exactly the options the bug form offers', () => {
  for (const [id, list] of [
    ['os', 'FORM_SYSTEMS'],
    ['module', 'FORM_MODULES'],
    ['orgtype', 'FORM_ORG_TYPES'],
  ]) {
    const field = form.get(id);
    assert.equal(field.type, 'dropdown', `${id} is a list`);
    assert.deepEqual(sorted(literalOf(issueUrl, list)), sorted(field.options), `${id}: ${list}`);
  }
});

/** The modules of the page whose name on screen is not the form's. */
const FORM_NAMES = {
  compare: 'Compare',
  orgs: 'Orgs / connection',
  recovery: 'Back into service (after a refresh)',
};
/** The tools of the panel, which are no module to report: the form's Other. */
const TOOLS = new Set(['home', 'help', 'settings']);

test('the bug form lists every module of the panel, and the command line', () => {
  // Checkpoints and Back into service had their page, and no option here.
  const routes = [
    ...read('packages', 'webview', 'src', 'navigation', 'navGroups.tsx').matchAll(
      /\bid: '([a-z]+)',\s+labelKey: 'nav\.([a-z]+)'/g,
    ),
  ].map((found) => found[2]);
  assert.ok(routes.includes('checkpoint') && routes.includes('recovery') && routes.length > 12);
  const names = JSON.parse(read('packages', 'webview', 'src', 'i18n', 'locales', 'en.json')).nav;
  const options = form.get('module').options;
  const missing = routes
    .filter((route) => !TOOLS.has(route))
    .map((route) => FORM_NAMES[route] ?? names[route])
    .filter((name) => !options.includes(name));
  assert.deepEqual(missing, [], `modules the bug form does not list: ${missing}`);
  assert.ok(options.includes('Command line or MCP'));
});

test('the connection report names each button as the Organizations page does', () => {
  const auth = JSON.parse(read('packages', 'webview', 'src', 'i18n', 'locales', 'en.json')).auth;
  assert.deepEqual(
    sorted(valuesOf(issueUrl, 'METHOD_BUTTONS')),
    sorted([auth.sfdxImport, auth.oauthWeb, auth.usernamePassword, auth.jwt, auth.oauthDevice]),
  );
});

test('the connection report opens the FAQ at an entry it has', () => {
  assert.match(issueUrl, /docs\/faq\.md#cannot-connect-to-org/);
  assert.match(read('docs', 'faq.md'), /^### Cannot connect to org$/m);
});

test('the extension names the systems as the bug form lists them', () => {
  const said = valuesOf(read(...REPORT_HANDLER), 'FORM_SYSTEMS');
  assert.deepEqual(sorted(said), sorted(form.get('os').options));
});

/*
 * What the link says, beside it and in the docs. Each locale's old words said
 * nothing was sent; each new note says nothing is published.
 */
const LOCALES = {
  en: { before: /nothing is sent/i, now: /nothing is published/i },
  fr: { before: /rien ne part/i, now: /rien n'est publié/i },
  de: { before: /nichts wird gesendet/i, now: /nichts wird veröffentlicht/i },
  es: { before: /no se envía nada/i, now: /nada se publica/i },
  'pt-BR': { before: /nada é enviado/i, now: /nada é publicado/i },
  ja: { before: /何も送られません/, now: /何も公開されません/ },
};

test('the note beside the link says nothing is published, not that nothing is sent', () => {
  for (const [locale, words] of Object.entries(LOCALES)) {
    const { report } = JSON.parse(
      read('packages', 'webview', 'src', 'i18n', 'locales', `${locale}.json`),
    );
    for (const key of ['thisRunNote', 'connectionNote']) {
      const note = report?.[key];
      assert.equal(typeof note, 'string', `${locale}: report.${key}`);
      assert.doesNotMatch(note, words.before, `${locale}: ${note}`);
      assert.match(note, words.now, `${locale}: ${note}`);
    }
  }
});

test('the FAQ and the Seed page say what the address carries, and that nothing is published before it is submitted', () => {
  const faq = read('docs', 'faq.md')
    .split(/\n\n/)
    .find((paragraph) => paragraph.startsWith('**Report this run**'));
  assert.ok(faq, 'the FAQ has its paragraph on Report this run');
  assert.doesNotMatch(faq, /SandForge sends nothing|the form goes only if/);
  assert.match(faq, /address/);
  assert.match(faq, /nothing is published until you submit/);

  const seed = read('docs', 'modules', 'seed.md')
    .split('\n')
    .find((line) => line.includes('**Report this run**'));
  assert.ok(seed, 'the Seed page names Report this run');
  assert.doesNotMatch(seed, /sent only if you submit/);
  assert.match(seed, /published only if you submit/);
});
