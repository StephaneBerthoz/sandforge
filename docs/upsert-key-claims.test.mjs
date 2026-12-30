/**
 * Keeps what the pages say of a personal key under `--upsert` to what a clone
 * writes.
 *
 * The page of the MCP server, which the FAQ and the Forge reference send a
 * reader to for what a clone leaves, said that a key the source org classifies
 * is replaced; the reference, that it is written as read on the rows an upsert
 * matches. Both are true of a run, neither of every run: the command line
 * alone upserts, and the key it goes by is written as read, on the records the
 * target does not hold yet as well. The reference says so in one section, and
 * each page that says a classified key is replaced sends there.
 *
 * Each test reads the code it depends on first, and fails there if the code
 * moved: a sentence checked against code that no longer works so proves
 * nothing.
 */

import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const EXTENSION = join('packages', 'extension');

/** A tracked file, its line endings as LF. */
function read(...path) {
  return readFileSync(join(ROOT, ...path), 'utf8').replace(/\r\n/g, '\n');
}

/** Every source file of the extension, tests aside, by its path from the package. */
function sources() {
  return ['src', 'cli'].flatMap((folder) =>
    readdirSync(join(ROOT, EXTENSION, folder), { recursive: true, encoding: 'utf8' })
      .filter((name) => name.endsWith('.ts') && !/\.(?:test|spec|fixtures)\.ts$/.test(name))
      .map((name) => join(folder, name)),
  );
}

/** The section of the reference on the key of an upsert, its title aside. */
function section() {
  const reference = read('docs', 'forge-reference.md');
  const [, after] = reference.split('\n### The key of an upsert\n');
  assert.ok(after, 'docs/forge-reference.md no longer has its section "The key of an upsert"');
  return after.slice(0, after.search(/\n#{2,3} /));
}

const KEYS = read(EXTENSION, 'src', 'modules', 'forge', 'uniquePersonalFields.ts');

test('anchor: the key of an upsert is chosen on the rows as read, one that is not personal first, and a personal one is left as read', () => {
  assert.match(
    KEYS,
    /\(personal\.has\(name\) \? 2 : 0\) \+ \(holdsNumbers\(type\) \? 1 : 0\)/,
    'a personal External ID is no longer tried after every other: re-point this gate',
  );
  assert.match(
    KEYS,
    /const \{ key \} = upsertKeyOfRows\(candidates, rows, options\.table\);\n\s*if \(key === undefined \|\| !mine\.has\(key\)\) return undefined;/,
    'the key left as read is no longer chosen on the rows alone, whatever the target holds: re-point this gate',
  );
  assert.match(
    read(EXTENSION, 'src', 'modules', 'forge', 'ForgeExecutor.ts'),
    /const selected = named\.filter\(\(name\) => name !== key\);/,
    'the key of an upsert is no longer taken out of what a run anonymizes: re-point this gate',
  );
});

test('anchor: the command line of a clone is the one place a run is told to upsert', () => {
  // Its type (`'auto' | 'off'`) and the comments that name it tell no run.
  const tells = sources().filter((file) =>
    read(EXTENSION, file)
      .split('\n')
      .some(
        (line) =>
          !/^\s*(?:\*|\/\/)/.test(line) && /\bupsertMode:\s*(?:args\.|'auto'(?!\s*\|))/.test(line),
      ),
  );
  assert.deepEqual(tells, [join('cli', 'sandforge-clone.ts')]);
  for (const file of ['sandforge-mcp.ts', join('env', 'kinds', 'forge.ts')]) {
    assert.doesNotMatch(
      read(EXTENSION, 'cli', file),
      /--upsert\b/,
      `${file} hands a clone --upsert: the reference says it inserts`,
    );
  }
});

test('the reference says which key goes as read, on which rows, who upserts, and how to have it replaced', () => {
  const said = section();
  for (const [what, words] of [
    ['who upserts', /`sandforge clone --upsert` alone upserts/],
    ['what is chosen first', /one that is no one's personal data before any other/],
    ['a classified one too', /SandForge recognizes it or the source org classifies it/],
    [
      'the rows',
      /on every row the upsert sends by it, those the target does not hold yet among them/,
    ],
    ['the other rows', /On every other row it is anonymized/],
    ['a way to have it replaced', /To have it replaced everywhere, .*without `--upsert`/],
    ['the key of the JSON', /under `keysAsRead`, out of `anonymizedFields`/],
  ]) {
    assert.match(said, words, `the section on the key of an upsert no longer says ${what}`);
  }
  // The line it quotes is the one the command prints.
  const [, quoted] =
    /`personal, (written as read on every row --upsert sends by it)`/.exec(said) ?? [];
  assert.ok(quoted, 'the section no longer quotes the line the command prints');
  assert.ok(KEYS.includes(quoted), `no line of a clone says "${quoted}"`);
});

test('each page that says a classified key is replaced sends to the key of an upsert, the exception', () => {
  /** A sentence that says a key a write finds records by is replaced once classified. */
  const REPLACED = /classif\w+ (?:it|as personal)\b[^.;|]*\breplaced\b/i;
  const KEY = /\bkey\b|External ID/;
  const EXCEPTION = /forge-reference\.md#the-key-of-an-upsert|\(#the-key-of-an-upsert\)/;
  for (const page of ['mcp.md', 'faq.md', 'forge-reference.md']) {
    const about = read('docs', page)
      .split('\n')
      .filter((line) => line.split(/(?<=[.;]) /).some((s) => REPLACED.test(s)))
      .filter((line) => KEY.test(line) && /finds? (?:the )?records? by/.test(line));
    assert.ok(about.length > 0, `docs/${page} no longer says what replaces a key`);
    for (const line of about) {
      assert.match(line, EXCEPTION, `docs/${page} says a classified key is replaced, always`);
    }
  }
});
