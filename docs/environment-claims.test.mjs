/**
 * What the README, the CI guide and the FAQ say of environments as code,
 * beyond the guide they send a reader to, held to the code that does it: the
 * kinds of resource and the script each runs, a masking that no destroy
 * undoes, the MCP server's tools, and the editor's check of the file.
 *
 * `docs/environments.docs.test.ts` holds the guide, and the promises these
 * pages share with it: a production org refused, nothing written twice, the
 * state outside the repository. These pages each say in a line what the
 * feature covers, and a line is where a kind goes missing: in 1.68.0, which
 * ran the clone and Frozen's load too, the CI guide still said `sandforge-env`
 * ran the seed script. A kind left out reads as a kind the feature lacks; a
 * destroy said to take everything back, of a masking, promises values back
 * that are gone.
 *
 * Each list below is read from the code first, so a kind or a tool the code
 * gains fails here until the pages name it.
 *
 *   node --test docs/environment-claims.test.mjs
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const read = (...parts) => readFileSync(join(repoRoot, ...parts), 'utf8').replace(/\r\n/g, '\n');

const CLI = ['packages', 'extension', 'cli'];
const SCHEMA = read('packages', 'shared', 'src', 'schemas', 'env.schema.ts');
const KINDS_TABLE = read(...CLI, 'env', 'envKinds.ts');
const MASK_KIND = read(...CLI, 'env', 'kinds', 'mask.ts');
const USERS_KIND = read(...CLI, 'env', 'kinds', 'users.ts');
const REPLAY_KIND = read(...CLI, 'env', 'kinds', 'replay.ts');
// What a handoff note leaves to others: a section of the note that needs no environment.
const HANDOFF = read('packages', 'extension', 'src', 'modules', 'audit', 'handoffSections.ts');
const USERS_SCHEMA = read('packages', 'shared', 'src', 'schemas', 'users.schema.ts');
const ENV_SCRIPT = read(...CLI, 'sandforge-env.ts');
const ENV_FILE = read(...CLI, 'env', 'envFile.ts');
const MCP_SERVER = read(...CLI, 'sandforge-mcp.ts');
const SCHEMA_TOOL = read('packages', 'extension', 'tools', 'write-env-schema.ts');
const MANIFEST = JSON.parse(read('packages', 'extension', 'package.json'));

/** A `## ` or `### ` section of a page, its heading included, up to the next of its level. */
function section(markdown, heading) {
  const start = markdown.indexOf(`${heading}\n`);
  assert.ok(start !== -1, `no section ${heading}: re-point this gate`);
  const level = heading.split(' ')[0];
  const next = markdown.indexOf(`\n${level} `, start + heading.length);
  return markdown.slice(start, next === -1 ? undefined : next);
}

const README = section(read('README.md'), '## Test data as code, for the command line & CI');
const GUIDE = read('ci-examples', 'README.md');
/** The paragraph of the CI guide that says what each file of `cli/` is. */
const GUIDE_SCRIPTS = GUIDE.split('\n').find((line) =>
  line.startsWith('SandForge is a **VSCode extension**'),
);
const GUIDE_ROW = GUIDE.split('\n').find((line) =>
  line.startsWith('| `packages/extension/cli/sandforge-env.ts`'),
);
const GUIDE_ENV = section(GUIDE, '## An environment as code');
/** The environments guide the README sends a reader to, its lines joined as they read. */
const ENVIRONMENTS = read('docs', 'environments.md').replace(/\s+/g, ' ');
const FAQ = section(
  read('docs', 'faq.md'),
  '### Can I describe test data in a file my CI applies?',
);

/** The kinds of resource the file schema has, in its order. */
function kinds() {
  const list = /envResourceKindSchema = z\.enum\(\[([^\]]+)\]\)/.exec(SCHEMA);
  assert.ok(list, 'envResourceKindSchema is not where this expects it');
  return [...list[1].matchAll(/'([a-z]+)'/g)].map((match) => match[1]);
}

/** The script each kind runs, from the dispatch table and each kind's constant. */
function scriptsOfKinds() {
  const table = /const SCRIPTS[^{]*\{([^}]+)\}/.exec(KINDS_TABLE);
  assert.ok(table, 'the SCRIPTS table of envKinds.ts moved');
  const constants = {};
  for (const kind of ['seed', 'forge', 'frozen', 'mask', 'users', 'replay']) {
    const source = read(...CLI, 'env', 'kinds', `${kind}.ts`);
    for (const [, name, script] of source.matchAll(/export const (\w+_SCRIPT) = '([\w-]+)'/g)) {
      constants[name] = script;
    }
  }
  return Object.fromEntries(
    [...table[1].matchAll(/(\w+): (\w+_SCRIPT)/g)].map(([, kind, name]) => [kind, constants[name]]),
  );
}

test('each page names every kind of resource the file has, and what applies it', () => {
  // Positive control: the six kinds, and the script each one runs; a replay
  // is the checkpoint script's verb `replay`, and a users resource runs the
  // verbs of `sandforge users`.
  assert.deepEqual(kinds(), ['seed', 'forge', 'frozen', 'mask', 'users', 'replay']);
  assert.deepEqual(scriptsOfKinds(), {
    seed: 'sandforge-seed',
    forge: 'sandforge-clone',
    frozen: 'sandforge-frozen',
    mask: 'sandforge-dataops',
    users: 'sandforge-users',
    replay: 'sandforge-checkpoint',
  });
  assert.ok(
    REPLAY_KIND.includes(
      "function replaySwitches(input: ReplayLine & { again: boolean }): string[] {\n  return [\n    'replay',",
    ),
  );
  assert.ok(
    USERS_KIND.includes("function usersSwitches(verb: 'plan' | 'apply', input: UsersLine)"),
  );

  /**
   * Per kind, the words each page gives it. The README shows a seed in its
   * six-line file and names the other five in one line.
   */
  const said = {
    seed: {
      readme: 'kind: seed',
      guide: 'the seed',
      faq: "Seed's",
    },
    forge: {
      readme: 'clone records from another org',
      guide: 'the clone',
      faq: "Forge's",
    },
    frozen: {
      readme: 'load a Frozen Dataset',
      guide: "Frozen's load",
      faq: "Frozen Dataset's",
    },
    mask: {
      readme: 'mask what a sandbox copied from production',
      guide: "DataOps' masking for a mask resource",
      faq: "DataOps'",
    },
    users: {
      readme: 'hand its users back',
      guide: '`sandforge users` for a users resource',
      faq: '`sandforge users` for a users resource',
    },
    replay: {
      readme: 'replay a checkpoint',
      guide: '`sandforge checkpoint replay` for a replay resource',
      faq: '`sandforge checkpoint replay` for a replay resource',
    },
  };
  assert.deepEqual(Object.keys(said), kinds(), 'a kind of the schema no page names');

  for (const [kind, words] of Object.entries(said)) {
    assert.ok(README.includes(words.readme), `README: the ${kind} kind is not named`);
    assert.ok(GUIDE_SCRIPTS.includes(words.guide), `CI guide: what a ${kind} resource runs`);
    assert.ok(FAQ.includes(words.faq), `FAQ: what a ${kind} resource runs`);
  }
  // What applies each kind, the README leaves to the guide its line sends to
  // ("has each"): the guide names the script of every kind, from the dispatch
  // table, and hands a refreshed sandbox back the users first.
  assert.ok(
    README.includes('or replay a checkpoint: [the guide](docs/environments.md) has each.'),
    'README: the line that names the kinds no longer sends to the guide',
  );
  const appliedBy = Object.entries(scriptsOfKinds())
    .map(([kind, script]) => {
      const command = script.replace('sandforge-', 'sandforge ');
      return `\`${kind === 'replay' ? `${command} replay` : command}\` for a ${kind} resource`;
    })
    .join(', ');
  assert.ok(
    ENVIRONMENTS.includes(`Each resource of the file is applied by its script -- ${appliedBy} --`),
    `the environments guide does not say what applies each kind: ${appliedBy}`,
  );
  assert.ok(
    ENVIRONMENTS.includes(
      'One file, applied by one command after each refresh, hands the sandbox back: the users first,',
    ),
    'the environments guide no longer hands the users back first',
  );
  assert.ok(
    FAQ.includes(
      "through Seed's, Forge's, Frozen Dataset's and DataOps' own runs, and those of `sandforge users` for a users resource and `sandforge checkpoint replay` for a replay resource",
    ),
  );
  assert.ok(
    GUIDE_ROW.includes(
      'through the runs of the seed, the clone, Frozen, DataOps, `sandforge users` and `sandforge checkpoint replay`',
    ),
  );
  assert.ok(
    GUIDE_ENV.includes(
      '-- the seed, the clone, a Frozen load, a DataOps masking, `sandforge users`, `sandforge checkpoint replay` --',
    ),
  );
  assert.ok(!GUIDE_SCRIPTS.includes('by running the seed script'), 'the CI guide runs Seed alone');
});

test('a page that hands a refreshed sandbox back says what no refreshed sandbox has proven, an address awaiting its owner, and no password reset', () => {
  // Positive control: a key that would reset a password is refused, the
  // handoff note says how a user gets one, and the users schema says an
  // address asked back awaits its owner's click.
  assert.ok(
    SCHEMA.includes(
      "'SandForge resets no password; once its owner has confirmed the address asked back, they ask ' +",
    ),
  );
  assert.ok(
    HANDOFF.includes(
      "- Passwords: each user's own, by Forgot your password? on the sandbox's login page.",
    ),
  );
  assert.ok(USERS_SCHEMA.includes('SandForge resets no password; once an'));

  const refresh = section(GUIDE, '## After a sandbox refresh');
  for (const [page, text] of [
    ['FAQ', FAQ],
    ['CI guide', refresh],
  ]) {
    assert.ok(
      text.includes('not yet proven on a refreshed sandbox'),
      `${page}: what is not proven`,
    );
    assert.ok(text.includes('**Forgot your password?**'), `${page}: how a tester gets a password`);
    assert.ok(text.includes('awaiting its owner'), `${page}: an address asked back, not restored`);
    assert.ok(
      !/address(?:es)? (?:is |are )?restored/.test(text),
      `${page}: an address said restored`,
    );
  }
  assert.ok(README.includes('what no refreshed sandbox has proven yet'));
  assert.ok(README.includes('](docs/environments.md#after-a-sandbox-refresh)'));
  assert.ok(refresh.includes('](../docs/environments.md#after-a-sandbox-refresh)'));
});

test('a page that says destroy takes an environment back says a masking is never undone', () => {
  // Positive control: the mask kind takes no run back, and its destroy
  // deletes its store, the snapshots with it.
  assert.ok(
    KINDS_TABLE.includes(
      'undoes no run: a masking is never undone, and its destroy deletes its store',
    ),
  );
  assert.ok(MASK_KIND.includes('export function maskStoreOf(resource: string): string'));

  assert.ok(
    README.includes(
      '`destroy` deletes what it created, into the recycle bin, but never unmasks what it masked',
    ),
  );
  assert.ok(FAQ.includes('never unmasked by a destroy'));
  assert.ok(
    GUIDE_SCRIPTS.includes(
      "but a masking, which it never undoes: its destroy deletes the masking's snapshots",
    ),
  );
  assert.ok(GUIDE_ROW.includes('into the recycle bin, a masking excepted, never unmasked'));
  assert.ok(GUIDE_ENV.includes("that script's own removal, but a masking, which is never undone"));
});

test('the CI guide says the cache of the journal directory holds what a masking wrote over', () => {
  // Positive control: the store sits in the state's folder, which is the
  // folder the guide has the pipeline cache.
  assert.ok(
    MASK_KIND.includes(
      "/** A resource's DataOps store, from the state's folder: `dataops/<resource>`. */",
    ),
  );
  assert.ok(GUIDE_ENV.includes('Keep it between jobs in a cache keyed by the org'));

  assert.ok(
    GUIDE_ENV.includes(
      "A mask resource's snapshots are kept in that folder too, with the values its masking wrote over, unencrypted, until its destroy deletes them: a cache of the folder holds them as well.",
    ),
  );
});

test('the CI guide names the environment tools the MCP server registers, and the FAQ the server', () => {
  const tools = [...MCP_SERVER.matchAll(/name: '(env_\w+)'/g)].map((match) => match[1]);
  // Positive control: the four tools, no more; the last writes nothing to the
  // org, its inventory kept on the machine alone.
  assert.deepEqual(tools, ['env_plan', 'env_apply', 'env_destroy', 'env_audit']);
  assert.ok(/name: 'env_audit',[\s\S]{0,2000}?destructive: false/.test(MCP_SERVER));

  const named = '`env_plan`, `env_apply`, `env_destroy` and `env_audit`';
  assert.ok(GUIDE_SCRIPTS.includes(`the last four as ${named}`));
  assert.ok(
    GUIDE_ROW.includes(
      `the MCP server's ${named} run its \`plan\`, \`apply\`, \`destroy\` and \`audit\``,
    ),
  );
  assert.ok(
    FAQ.includes(
      `plans, applies, destroys and audits an environment through the tools of the [MCP server](mcp.md), ${named}, each write confirmed by the org's alias`,
    ),
  );
});

test("the FAQ's checkpoints are the ones reset and destroy --rewind return to", () => {
  // Positive control: the help says what each returns to.
  assert.ok(
    ENV_SCRIPT.includes('reset     rewind the org to the checkpoint taken after the last apply'),
  );
  assert.ok(
    ENV_SCRIPT.includes(
      '--rewind                   rewind the org to the checkpoint taken before the first apply',
    ),
  );

  assert.ok(
    FAQ.includes(
      'let `reset` return the org to how its last apply left it, between two test suites, and `destroy --rewind` to how it was before the first apply',
    ),
  );
});

test("the README's editor paragraph names the files the manifest has checked, and what reads the schema", () => {
  // Positive control: the manifest's one YAML schema, generated from the zod
  // schema validate parses the file with; and the help's word for what
  // validate checks beyond it.
  const [entry] = MANIFEST.contributes.yamlValidation;
  const names = entry.fileMatch.map((pattern) => pattern.replace(/^\*\*\//, ''));
  assert.deepEqual(names, ['sandforge.yaml', 'sandforge.yml']);
  assert.ok(SCHEMA_TOOL.includes('z.toJSONSchema(envFileSchema, {'));
  assert.ok(ENV_FILE.includes('envFileSchema.safeParse(document)'));
  assert.ok(ENV_SCRIPT.includes("each resource against its module's own rules,"));
  assert.ok(
    ENV_SCRIPT.includes('the order of the resources, the variables it names; reaches no org'),
  );

  const editor = README.split('\n\n').find((paragraph) =>
    paragraph.startsWith('**In the editor**'),
  );
  assert.ok(editor, 'the README has no editor paragraph in its environments section');
  for (const name of names) assert.ok(editor.includes(`\`${name}\``), `the README misses ${name}`);
  assert.ok(
    editor.includes('](https://marketplace.visualstudio.com/items?itemName=redhat.vscode-yaml)'),
  );
  assert.ok(editor.includes('generated from the one `sandforge env validate` reads the file with'));
  assert.ok(
    editor.includes(
      'The YAML extension is what reads that schema; without it, the editor checks nothing.',
    ),
  );
  assert.ok(
    editor.includes(
      "`validate` checks the rest, offline -- each resource against its module's own rules, the order of the resources, the variables the file names",
    ),
  );
  assert.ok(
    FAQ.includes("with Red Hat's YAML extension installed, VS Code checks the file as you type it"),
  );
});
