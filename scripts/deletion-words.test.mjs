/**
 * A button, a title, a question or a box that deletes says "delete".
 *
 * "Take back what the target's automation created", "What the sweep takes from
 * QA", "Also took along 3 records", "their changes go with the records": each
 * stood on a screen that deletes records of an org, and each reads as a
 * recovery to someone who meets it for the first time. Four readers of four
 * languages took them for one, and the translations said so on buttons that
 * delete.
 *
 * Two rules, over the English texts, which every other language starts from:
 *
 *  - RULE 1, what comes before a deletion. Each text named below is a button, a
 *    title, a box to tick or a question whose yes deletes records of an org, or
 *    files, backups and copies of this machine. It holds "delete", "deletes",
 *    "deleted" or "deleting". A question is read whole: its title and what
 *    stands under it. A key named here that the catalogue no longer holds is a
 *    failure too: a list that names nothing checks nothing.
 *
 *  - RULE 2, everywhere else. No text says of a removal, a sweep or a reload
 *    that it "takes back", "takes along", "took" or "swept" records, nor of
 *    records that they "go with" others. What is taken back in the open is a
 *    permission set assigned for a run, which deletes no record of the org's
 *    data: those few keys are named, with why.
 *
 * A flag (`--sweep`, `--remove`), a code or a JSON key is not a text, and keeps
 * its name.
 *
 * Run: node --test scripts/deletion-words.test.mjs
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const readJson = (file) => JSON.parse(readFileSync(join(repoRoot, file), 'utf8'));

const SAYS_DELETE = /\bdelet(?:e|es|ed|ing)\b/i;

/** Texts of `en.json` that delete once clicked or ticked, read one by one. */
const PANEL_ACTS = [
  // The removal of a run, a load, a replay, a seed: its buttons and titles.
  'forge.history.remove',
  'forge.history.removeLeft',
  'forge.history.sweepAction',
  'frozen.removal.title',
  'frozen.removal.titleEarlier',
  'frozen.removal.remove',
  'frozen.removal.removeLeft',
  'frozen.removal.removeTitle',
  'frozen.removal.sweepAction',
  'frozen.removal.sweepAloneTitle',
  'frozen.replay.removal.remove',
  'frozen.replay.removal.removeLeft',
  'frozen.replay.removal.removeTitle',
  'frozen.replay.removal.sweepAloneTitle',
  'frozen.reloadRefused.takeBack',
  'runRemoval.removeTitle',
  'runRemoval.confirmRemove_one',
  'runRemoval.confirmRemove_other',
  'runRemoval.confirmRemoveFiles_one',
  'runRemoval.confirmRemoveFiles_other',
  'runRemoval.confirmRemoveSweep_one',
  'runRemoval.confirmRemoveSweep_other',
  'runRemoval.confirmRemoveFilesSweep_one',
  'runRemoval.confirmRemoveFilesSweep_other',
  'runRemoval.confirmSweep',
  'runRemoval.takeBackMade',
  'runRemoval.load.takeBackMade',
  'runRemoval.replay.takeBackMade',
  'runRemoval.sync.remove',
  'runRemoval.sync.removeLeft',
  'runRemoval.sync.removeTitle',
  'runRemoval.sync.confirmTakeBack_one',
  'runRemoval.sync.confirmTakeBack_other',
  'runRemoval.sync.confirmTakeBackSweep_one',
  'runRemoval.sync.confirmTakeBackSweep_other',
  'runResults.rewound.removeAgain',
  // Its boxes: the records changed since, the sweep first.
  'runRemoval.removeIncludeChanged',
  'runRemoval.removeSweep',
  'runRemoval.sync.includeChanged',
  'frozen.removal.includeChanged',
  'frozen.removal.sweep',
  'frozen.replay.removal.includeChanged',
  // The sweep: its lists, and what a tick under them adds.
  'runRemoval.sweep.title',
  'runRemoval.sweep.takes_one',
  'runRemoval.sweep.takes_other',
  'runRemoval.sweep.leftTick',
  'frozen.removal.sweepTitle',
  // A reload of a frozen dataset, which deletes what earlier loads created.
  'frozen.load.runReload',
  'frozen.load.reloadConfirm.sweep',
  'frozen.load.reloadConfirm.includeChanged',
  'frozen.preview.toPurge',
  // Copies this machine keeps.
  'dataops.copies.delete_one',
  'dataops.copies.delete_other',
  'dataops.slices.set.delete',
  'dataops.backupDelete',
  'dataops.backupDeleteAll',
  // Records of the org, field history.
  'dataops.cleanupScan.deleteRecords_one',
  'dataops.cleanupScan.deleteRecords_other',
  'dataops.history.purge',
  'dataops.history.purgeErasure',
  'dataopsEmpty.size.button',
  'dataopsEmpty.size.buttonAtLeast',
  'sync.conflictResolution.confirmDeleteOne',
];

/** Questions of `en.json` whose yes deletes: the title, then what is said under it. */
const PANEL_QUESTIONS = [
  ['frozen.load.reloadConfirm.title', 'frozen.load.reloadConfirm.description_one'],
  ['frozen.load.reloadConfirm.title', 'frozen.load.reloadConfirm.description_other'],
  ['dataopsEmpty.confirm.title', 'dataopsEmpty.confirm.description'],
  ['dataopsEmpty.confirm.title', 'dataopsEmpty.confirm.descriptionHard'],
  ['dataops.dsr.confirmTitle_one', 'dataops.dsr.confirmDelete'],
  ['dataops.dsr.confirmTitle_other', 'dataops.dsr.confirmDelete'],
  ['dataops.cleanupScan.confirmTitle_one', 'dataops.cleanupScan.confirmDescription'],
  ['dataops.cleanupScan.confirmTitle_other', 'dataops.cleanupScan.confirmDescription'],
  ['dataops.backupDeleteConfirm'],
  ['dataops.backupDeleteConfirmSync'],
  ['dataops.slices.set.deleteConfirm'],
  ['dataops.copies.deleteConfirm_one'],
  ['dataops.copies.deleteConfirm_other'],
  ['runRemoval.removeTitle', 'runRemoval.removeDescription'],
  ['frozen.removal.removeTitle', 'frozen.removal.removeDescription'],
  ['frozen.replay.removal.removeTitle', 'frozen.replay.removal.removeDescription'],
  ['org.disconnectConfirm'],
];

/** Sentences of the host bundle that ask before a deletion, or announce one. */
const HOST_ACTS = [
  'Delete the rest',
  'SandForge: some records of the run cannot be deleted',
  'Delete the rest deletes every other record of the run, and keeps these with the records they hang from. Cancel deletes nothing.',
  'Removing the run from Results deletes every record it created.',
];

/** Words a removal, a sweep or a reload once used for a deletion. */
const SAYS_IT_BESIDE = [
  /\b(?:take|takes|taking|taken|took)\b(?:\s+(?!(?:can|come|comes|came|put|puts|bring|brings|give|gives|is|was|are)\b)[^\s.;:]+){0,3}\s+(?:back|along)\b/i,
  /\bswept\b/i,
  /\b(?:sweeps?|removals?|reloads?|purges?)\s+(?:would\s+|will\s+|then\s+|also\s+)?(?:take|takes|took)\b/i,
  /\b(?:changes|edits|records?|values)\s+(?:go|goes|went)\s+with\b/i,
];

/** Texts RULE 2 lets through, by key, with what they take back instead. */
const TAKES_BACK_SOMETHING_ELSE = [
  [/^automationMute\./, 'the permission sets a run was assigned, as it ends'],
  [/^help\.safetyContent$/, 'the same permission sets, in the Help page'],
  [/^recovery\.users\.change\./, 'an access a recovery withdraws from a user'],
  [/^reports\.inThisOrg\.(?:kinds\.mute|none\.nextMute)$/, 'the permission sets of a mute'],
  [/^reports\.counts\.goneWithTheRun_/, 'the licenses Salesforce withdraws with them'],
  [/^migration\.(?:notes|saveSync)\./, 'lookups and files that are copied along, none deleted'],
];

/** The same, among the sentences of the host bundle. */
const HOST_TAKES_BACK_SOMETHING_ELSE = new Set([
  '{0} of them assign and take back the permission sets that mute the automation of the target.',
]);

function leaves(node, path = [], acc = []) {
  if (typeof node === 'string') acc.push([path.join('.'), node]);
  else for (const [key, value] of Object.entries(node)) leaves(value, [...path, key], acc);
  return acc;
}

/** What of `text` says a deletion with another word, or null. */
export function saysItBeside(text) {
  for (const pattern of SAYS_IT_BESIDE) {
    const match = pattern.exec(text);
    if (match) return match[0];
  }
  return null;
}

const panel = new Map(leaves(readJson('packages/webview/src/i18n/locales/en.json')));
const host = Object.values(readJson('packages/extension/l10n/bundle.l10n.json'));
const manifest = Object.entries(readJson('packages/extension/package.nls.json'));

test('RULE 1: a button, a title or a box of the panel that deletes says so', () => {
  assert.deepEqual(
    PANEL_ACTS.filter((key) => !SAYS_DELETE.test(panel.get(key) ?? '')).map(
      (key) => `${key}: ${panel.get(key) ?? 'no such text'}`,
    ),
    [],
  );
});

test('RULE 1: a question of the panel whose yes deletes says so', () => {
  const silent = PANEL_QUESTIONS.filter(
    (keys) =>
      keys.some((key) => !panel.has(key)) ||
      !SAYS_DELETE.test(keys.map((key) => panel.get(key)).join(' ')),
  );
  assert.deepEqual(
    silent.map((keys) => keys.map((key) => `${key}: ${panel.get(key) ?? 'no such text'}`)),
    [],
  );
});

test('RULE 1: a notification of VS Code that asks before a deletion says so', () => {
  assert.deepEqual(
    HOST_ACTS.filter((sentence) => !host.includes(sentence) || !SAYS_DELETE.test(sentence)),
    [],
  );
});

test('RULE 2: no text of the panel says a deletion with another word', () => {
  const beside = [...panel].flatMap(([key, text]) => {
    if (TAKES_BACK_SOMETHING_ELSE.some(([pattern]) => pattern.test(key))) return [];
    const words = saysItBeside(text);
    return words === null ? [] : [`${key}: “${words}” in: ${text}`];
  });
  assert.deepEqual(beside, []);
});

test('RULE 2: nor does a notification or a setting of VS Code', () => {
  const texts = [...host.map((text) => [text, text]), ...manifest];
  const beside = texts.flatMap(([key, text]) => {
    if (HOST_TAKES_BACK_SOMETHING_ELSE.has(text)) return [];
    const words = saysItBeside(text);
    return words === null ? [] : [`${key}: “${words}” in: ${text}`];
  });
  assert.deepEqual(beside, []);
});

test('each exception of RULE 2 still lets a text through', () => {
  for (const sentence of HOST_TAKES_BACK_SOMETHING_ELSE) assert.ok(host.includes(sentence));
  const idle = TAKES_BACK_SOMETHING_ELSE.filter(
    ([pattern]) => ![...panel].some(([key, text]) => pattern.test(key) && saysItBeside(text)),
  );
  assert.deepEqual(
    idle.map(([pattern, why]) => `${pattern}: ${why}`),
    [],
  );
});

test('the words RULE 2 refuses are read as a reader meets them', () => {
  for (const text of [
    "Take back what the target's automation created",
    'A removal takes it back.',
    'What the sweep takes from QA',
    'Also took along 3 records',
    '4 records swept',
    'their changes go with the records',
  ]) {
    assert.notEqual(saysItBeside(text), null, text);
  }
  for (const text of [
    'Take a checkpoint',
    'It takes up to a minute',
    'Delete what this run created',
    'Undo brings them back while the bin holds them',
    'a sweep: the records it lists',
  ]) {
    assert.equal(saysItBeside(text), null, text);
  }
});
