/**
 * Keeps what the Forge reference and `sandforge clone --help` say of
 * `--verify --values` to what the command does.
 *
 * The reference listed the causes of its exit 1 — a value left, a contact
 * point that reaches someone, a copy not read, a field not compared — then
 * promised "otherwise as the records verify": a copy whose source changed
 * since the run gives 1 too, the verdict `incomplete`, and a CI job guarding
 * on the code was told to expect 0. It said the values were read "as Verify
 * the values does in the wizard", while the command compared a field `--map`
 * renamed under its source name, and read none of the copies of a parent the
 * run anonymized as it wrote it, by its detector, outside the graph.
 *
 * Each test reads the code it depends on first, and fails there if the code
 * moved: a sentence checked against code that no longer works so proves
 * nothing.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

/** A tracked file, its line endings as LF. */
function read(...path) {
  return readFileSync(join(ROOT, ...path), 'utf8').replace(/\r\n/g, '\n');
}

/** The paragraph of the reference on `--verify <summary> --values`. */
function valuesParagraph() {
  const reference = read('docs', 'forge-reference.md');
  const paragraph = reference
    .split('\n\n')
    .find((p) => p.startsWith('`--verify <summary> --values`'));
  assert.ok(paragraph, 'docs/forge-reference.md no longer has its paragraph on --verify --values');
  return paragraph;
}

/** The help of `--values`, from `--values` to the next flag. */
function valuesHelp() {
  const help = read('packages', 'extension', 'cli', 'clone', 'args.ts');
  const start = help.indexOf('  --values  ');
  const end = help.indexOf('\n  --out <file.md|.json>', start);
  assert.ok(start !== -1 && end !== -1, 'clone/args.ts no longer has the help of --values');
  return help.slice(start, end).replace(/\s+/g, ' ');
}

const VERIFY = read('packages', 'extension', 'src', 'modules', 'forge', 'forgeMaskingVerify.ts');
const VALUES = read('packages', 'extension', 'cli', 'cloneValues.ts');

test('anchor: a copy whose source is gone or changed since the run makes the verdict incomplete, and incomplete exits 1', () => {
  assert.match(
    VERIFY,
    /sourceGone \+ changedInSource \+ totals\.notRead > 0\s*\? 'incomplete'/,
    'the verdict no longer counts a source gone or changed as incomplete — re-point this gate',
  );
  assert.match(
    read('packages', 'extension', 'cli', 'dataopsVerify.ts'),
    /verification\.verdict === 'clean' \? DONE_EXIT : FAILED_EXIT/,
    'a verdict other than clean no longer exits 1 — re-point this gate',
  );
});

test('the reference and the help name a copy whose source is gone or changed since the run among the causes of exit 1', () => {
  const paragraph = valuesParagraph();
  const exits = paragraph.slice(paragraph.indexOf('It exits `1`'));
  assert.match(
    exits,
    /^It exits `1` when[^.]*a copy's source is gone or changed since the run/,
    'the reference lists the causes of exit 1 without a copy whose source is gone or changed',
  );
  assert.match(
    valuesHelp(),
    /Exits 1 when any is found, a copy's source is gone or changed since the run, a copy was not read or a field not compared/,
    'the help of --values lists the causes of exit 1 without a copy whose source is gone or changed',
  );
});

test('the reference and the help say that the fields the version of the clone did not recognize are compared in either mode', () => {
  assert.match(VALUES, /const notNamed = fieldsNoNodeNamed\(/, 'the comparison moved');
  for (const [where, text] of [
    ['the reference', valuesParagraph()],
    ['the help of --values', valuesHelp()],
  ]) {
    assert.match(
      text,
      /in either mode those 1\.96\.0 recognizes and that version did not/,
      `${where} no longer says what is compared in the mode standard`,
    );
  }
});

test('anchor: the command reads the renames and what the run anonymized as it wrote, and counts apart what an older summary leaves unsaid', () => {
  assert.match(VALUES, /fieldMappings: z/, 'the summary schema no longer reads fieldMappings');
  assert.match(
    VALUES,
    /anonymizedAsWritten: (?:z|fieldsOfObjectsSchema)/,
    'the summary schema no longer reads result.anonymizedAsWritten',
  );
  assert.match(
    VALUES,
    /shortTexts: (?:z|fieldsOfObjectsSchema)/,
    'the summary schema no longer reads result.shortTexts, the short texts the run read',
  );
  assert.match(
    VALUES,
    /personalFieldsCopied: fieldsByObjectSchema[^]*leftAsChosen: z/,
    'the summary schema no longer reads what a clone of before 1.96.0 copied, and who left it',
  );
  assert.match(
    VALUES,
    /fieldsNotRecorded/,
    'the command no longer counts apart what an older summary leaves unsaid — re-point this gate',
  );
});

test('the reference says what --values reads of a summary, renames and the detector’s fields included, and what an older summary leaves uncompared', () => {
  const paragraph = valuesParagraph();
  for (const key of [
    '`fieldMappings`',
    '`result.anonymizedAsWritten`',
    '`personalFieldsCopied`',
    '`leftAsChosen`',
  ]) {
    assert.ok(
      paragraph.includes(key),
      `the reference no longer names ${key} among what --values reads`,
    );
  }
  assert.match(
    paragraph,
    /a field `--map` renamed is compared under the name the run wrote it/,
    'the reference no longer says a renamed field is compared under its new name',
  );
  assert.match(
    paragraph,
    /`FIELDS_NOT_RECORDED`/,
    'the reference no longer says how the copies an older summary names no field of are counted',
  );
});
