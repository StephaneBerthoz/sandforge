import { test } from 'node:test';
import assert from 'node:assert/strict';
import ts from 'typescript';
import { moduleFileOf, takenByImports } from './import-forms.mjs';

/** What `text` takes, each as `name`, then what it is taken as. */
function taken(text) {
  const source = ts.createSourceFile('read.ts', text, ts.ScriptTarget.Latest, true);
  return takenByImports(source).map(({ from, name, line, local, node, exportedAs }) => {
    assert.equal(from, './sync.js');
    assert.ok(line >= 1);
    if (local !== undefined) return `${name} as ${local}`;
    if (node !== undefined) return `${name} by ${node.getText(source)}`;
    return exportedAs === undefined ? name : `${name} exported as ${exportedAs}`;
  });
}

test('names the source a relative import reads, and none of a package’s', () => {
  assert.equal(moduleFileOf('cli/run.ts', './sync.js'), 'cli/sync.ts');
  assert.equal(moduleFileOf('src/a/run.ts', '../../cli/sync.js'), 'cli/sync.ts');
  assert.equal(moduleFileOf('cli/run.ts', './sync'), 'cli/sync.ts');
  assert.equal(moduleFileOf('cli/run.ts', './sync.ts'), 'cli/sync.ts');
  assert.equal(moduleFileOf('cli/run.ts', 'jsforce'), undefined);
});

test('reads what a file takes by each form of import', () => {
  const forms = [
    ["import { build } from './sync.js';", ['build as build']],
    ["import { build as make, other } from './sync.js';", ['build as make', 'other as other']],
    ["import build from './sync.js';", ['default as build']],
    ["import { default as build } from './sync.js';", ['default as build']],
    [
      "import made, * as sync from './sync.js';\nsync.build();",
      ['default as made', 'build by sync.build'],
    ],
    ["import * as sync from './sync.js';\nsync['build']();", ["build by sync['build']"]],
    ["import * as sync from './sync.js';\nconst { build: b } = sync;", ['build as b']],
    ["import * as sync from './sync.js';\nrun(sync);", ['*']],
    ["import * as sync from './sync.js';\nexport { sync };", ['* exported as sync']],
    ["export { build as make } from './sync.js';", ['build exported as make']],
    ["export { default } from './sync.js';", ['default exported as default']],
    ["export * from './sync.js';", ['* exported as *']],
    ["export * as sync from './sync.js';", ['* exported as sync']],
    ["const { build } = await import('./sync.js');", ['build as build']],
    ["const { build: b, ...rest } = await import('./sync.js');", ['build as b', '*']],
    ["const sync = await import('./sync.js');\nsync.build();", ['build by sync.build']],
    ["(await import('./sync.js')).build();", ["build by (await import('./sync.js')).build"]],
    ["import('./sync.js').then(({ build }) => build());", ['build as build']],
    ["import('./sync.js').then((sync) => sync.build());", ['build by sync.build']],
    ["import('./sync.js').then(run);", ['*']],
    ["const load = () => import('./sync.js');", ['*']],
    ['const sync = await import(`./sync.js`);\nsync.build();', ['build by sync.build']],
  ];
  for (const [text, expected] of forms) assert.deepEqual(taken(text), expected, text);
});

test('leaves out a type, a module run for what it does, and what a string or a comment says', () => {
  for (const text of [
    "import type { build } from './sync.js';",
    "import { type build } from './sync.js';",
    "import type * as sync from './sync.js';\ntype Build = typeof sync.build;",
    "import * as sync from './sync.js';\ntype Build = typeof sync.build;\nlet run: sync.Run;",
    "type Sync = typeof import('./sync.js');",
    "export type { Run } from './sync.js';",
    "import './sync.js';",
    "await import('./sync.js');",
    "// import { build } from './sync.js';",
    'const code = "import { build } from \'./sync.js\';";',
    "import * as sync from './sync.js';\nconst run = { sync: 1 };\nrun.sync;",
    'await import(fileOf(run));',
  ]) {
    assert.deepEqual(taken(text), [], text);
  }
});

test('reads an import past a comment opened in a string', () => {
  assert.deepEqual(
    taken("const FILES = 'data/*';\nimport { build } from './sync.js';\n/** The end. */\n"),
    ['build as build'],
  );
});
