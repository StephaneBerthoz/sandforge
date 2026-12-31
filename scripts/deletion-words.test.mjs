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
 * Four rules, over the English texts, which every other language starts from:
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
 *  - RULE 3, the same of the sentences written in the code: what a command
 *    prints, what the MCP server answers, a message of the extension, a note a
 *    run keeps. Each string of `packages/extension/cli`, of the extension's
 *    sources and of the shared package is read, a sentence cut over several
 *    lines joined first, what a template fills in left out. It is read piece by
 *    piece, by option, sentence and clause: the help of a command is one string
 *    of a thousand lines, and the one mention of a mute it holds would let
 *    everything else of it through. A piece that names a permission set, an
 *    assignment or a mute speaks of those, unless it says it of records.
 *
 *  - RULE 4, the same of the guides: the pages of `docs/`, the READMEs, what the
 *    npm packages ship and the pipelines to copy. Left out: the ADRs and the
 *    changelog, which say what was decided or shipped then, and the sections of
 *    `docs/upgrading.md` under its first, on versions already out.
 *
 * A flag (`--sweep`, `--remove`), a code or a JSON key is not a text, and keeps
 * its name. A comment is not one either.
 *
 * Run: node --test scripts/deletion-words.test.mjs
 */
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import ts from 'typescript';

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
  'frozen.reloadRefused.takeBackLeaving',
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
  'runRemoval.sync.confirmGiveBackSweep_one',
  'runRemoval.sync.confirmGiveBackSweep_other',
  'runRemoval.sync.confirmBringBackSweep_one',
  'runRemoval.sync.confirmBringBackSweep_other',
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
  'dataops.history.feed.purge',
  'dataops.history.feed.purgeErasure',
  'dataops.history.feed.purgeCommented',
  'dataops.history.elsewhere.purge',
  'dataops.history.elsewhere.purgeBoth',
  'dataopsEmpty.size.button',
  'dataopsEmpty.size.buttonAtLeast',
  'sync.conflictResolution.confirmDeleteOne',
];

/** Questions of `en.json` whose yes deletes: the title, then what is said under it. */
const PANEL_QUESTIONS = [
  ['frozen.load.reloadConfirm.title', 'frozen.load.reloadConfirm.description_one'],
  ['frozen.load.reloadConfirm.title', 'frozen.load.reloadConfirm.description_other'],
  ['dataopsEmpty.confirm.title', 'dataopsEmpty.confirm.description_one'],
  ['dataopsEmpty.confirm.title', 'dataopsEmpty.confirm.description_other'],
  ['dataopsEmpty.confirm.title', 'dataopsEmpty.confirm.descriptionHard_one'],
  ['dataopsEmpty.confirm.title', 'dataopsEmpty.confirm.descriptionHard_other'],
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
  'Delete the rest deletes from {0}, into its recycle bin, at most:',
  'Removing the run from Results deletes every record it created.',
];

/** Words a removal, a sweep or a reload once used for a deletion. */
const SAYS_IT_BESIDE = [
  /\b(?:take|takes|taking|taken|took)\b(?:\s+(?!(?:can|come|comes|came|put|puts|bring|brings|give|gives|is|was|are)\b)[^\s.,;:]+){0,3}\s+(?:back|along)\b(?!\s+past\s+Draft)/gi,
  /\bswept\b/gi,
  /\b(?:take|takes|took|taken)\s+(?:what|everything|all)\s+(?:it|they|the\s+\S+)\s+(?:had\s+)?(?:wrote|written|created)\b/gi,
  /\b(?:sweeps?|removals?|reloads?|purges?)\s+(?:of\s+(?:a|an|the|any)\s+\w+\s+)?(?:would\s+|will\s+|then\s+|also\s+)?(?:take|takes|took)\b(?!\s+(?:no|it\s+up|them\s+up)\b)/gi,
  /--include-changed`?\s+(?:would\s+)?(?:take|takes|took)\b/gi,
  /\b(?:changes|edits|records?|values)\s+(?:go|goes|went)\s+with\b(?!\s+the\s+source)/gi,
];

/** Texts RULE 2 lets through, by key, with what they take back instead. */
const TAKES_BACK_SOMETHING_ELSE = [
  [/^automationMute\./, 'the permission sets a run was assigned, as it ends'],
  [/^checkpoint\.refused\.budget\.part\.mute$/, 'the permission sets that mute a rewind'],
  [/^help\.safetyContent$/, 'the same permission sets, in the Help page'],
  [/^stepWords\.mute\./, 'the permission sets a pipeline step was assigned, as it ends'],
  [/^recovery\.users\.change\./, 'an access a recovery withdraws from a user'],
  [/^reports\.inThisOrg\.(?:kinds\.mute|none\.nextMute)$/, 'the permission sets of a mute'],
  [/^reports\.counts\.goneWithTheRun_/, 'the licenses Salesforce withdraws with them'],
];

/** The same, among the sentences of the host bundle. */
const HOST_TAKES_BACK_SOMETHING_ELSE = new Set([
  '{0} of them assign and take back the permission sets that mute the automation of the target.',
]);

/** The sources whose sentences RULE 3 reads. */
const SOURCES = ['packages/extension/cli', 'packages/extension/src', 'packages/shared/src'];

/** What a piece of a text names when it speaks of an access or of a consent, not of a record. */
const NAMES_AN_ACCESS =
  /permission set|assign(?:ed|ment)|\bmutes?\b|--release-mute|confirmations? of Rewind step/i;

/** What a deletion is said of, in its own words or in the few after them, whatever the piece names besides. */
const SAID_OF_RECORDS =
  /\b(?:records?|rows?|files?|the\s+(?:run|load|replay)\s+(?:wrote|created))\b/i;

/** How many words after the ones refused still say what they are said of. */
const WORDS_AFTER = 4;

/** Files whose every sentence of the kind speaks of accesses, with which. */
const ACCESS_FILES = new Map([
  ['packages/extension/cli/env/kinds/users.ts', 'the accesses a users resource gave'],
  ['packages/extension/cli/sandforge-users.ts', 'the accesses a run of users gave'],
  ['packages/extension/src/modules/users/usersOpenCalls.ts', 'the same accesses'],
  ['packages/shared/src/utils/users-notes.ts', 'the same, as a page is told them'],
  ['packages/extension/src/modules/forge/AutomationMuteLease.ts', 'the assignments of a mute'],
]);

/** Sentences RULE 3 lets through one by one: they delete no record. */
const CODE_TAKES_BACK_SOMETHING_ELSE = new Map([
  ['take back', "the audit's label of a mute"],
  ['taken back by the org with them', 'the licenses Salesforce withdraws with a permission set'],
  ['  …: taken back …', 'the assignments of a mute, released'],
  ['… could not be taken back (…)', 'the same, refused'],
  ['Type … to take them back:', 'the question of their release'],
  ['  not taken back: …', 'its failure'],
  ['; … not taken back', 'its count'],
  ['taken back: {{names}}, as the run ended', 'the same assignments, as a pipeline step says them'],
  ['not taken back: {{why}}', 'their failure'],
]);

/** What RULE 4 reads of the guides, by the piece that holds these words: they delete no record. */
const GUIDES_TAKE_BACK_SOMETHING_ELSE = new Map([
  ['assign or take back anything for another user', 'the assignments of a mute'],
  ['takes back only what it created, and none another run', 'the same'],
  ['One the org refused to take back', 'the same'],
  ['taken back by the org with what the run deleted', "the audit trail's words of a license"],
  ['one Salesforce took back itself with the last set', 'the same license'],
  ['A record the org took back itself', 'the same license'],
  ['**A script that looks for `take back`', 'the words a command printed before'],
]);

/** The files RULE 3 reads: every source that is neither a test nor a test's help. */
function sourceFiles(dir) {
  return readdirSync(join(repoRoot, dir), { withFileTypes: true }).flatMap((entry) => {
    const path = `${dir}/${entry.name}`;
    if (entry.isDirectory()) return /^test(?:ing)?$/.test(entry.name) ? [] : sourceFiles(path);
    return /\.ts$/.test(entry.name) && !/\.(?:test|test-[\w-]+|d)\.ts$/.test(entry.name)
      ? [path]
      : [];
  });
}

/** Every sentence of a source, the strings joined by `+` read as one, `…` for what is filled in. */
export function sentencesOf(source, name = 'source.ts') {
  const file = ts.createSourceFile(name, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const isPlus = (node) =>
    ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken;
  const isPlain = (node) => ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node);
  const isText = (node) =>
    isPlain(node) ||
    ts.isTemplateExpression(node) ||
    (ts.isParenthesizedExpression(node) && isText(node.expression)) ||
    (isPlus(node) && (isText(node.left) || isText(node.right)));
  const read = (node) => {
    if (ts.isParenthesizedExpression(node)) return read(node.expression);
    if (isPlain(node)) return node.text;
    if (ts.isTemplateExpression(node))
      return node.head.text + node.templateSpans.map((span) => `…${span.literal.text}`).join('');
    return isPlus(node) ? read(node.left) + read(node.right) : '…';
  };
  const found = [];
  // What a sentence is made of: its own parts are not sentences again, but a
  // template's fillings may hold some.
  const within = (node) => {
    if (isPlus(node) || ts.isParenthesizedExpression(node)) ts.forEachChild(node, within);
    else if (ts.isTemplateExpression(node))
      for (const span of node.templateSpans) visit(span.expression);
    else if (!isPlain(node)) visit(node);
  };
  const visit = (node) => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) return;
    if (isText(node) && !ts.isParenthesizedExpression(node)) {
      const { line } = file.getLineAndCharacterOfPosition(node.getStart(file));
      found.push({ line: line + 1, text: read(node) });
      within(node);
      return;
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
}

function leaves(node, path = [], acc = []) {
  if (typeof node === 'string') acc.push([path.join('.'), node]);
  else for (const [key, value] of Object.entries(node)) leaves(value, [...path, key], acc);
  return acc;
}

/** The files RULE 4 reads, and the text of each: a page, or the comments and lines of a pipeline. */
function guides() {
  const pages = (dir, kept = () => true) =>
    readdirSync(join(repoRoot, dir), { withFileTypes: true })
      .filter((entry) => entry.isFile() && /\.(?:md|ya?ml)$/.test(entry.name) && kept(entry.name))
      .map((entry) => (dir === '.' ? entry.name : `${dir}/${entry.name}`));
  const files = [
    ...pages('.', (name) => name === 'README.md'),
    ...pages('docs'),
    ...pages('docs/modules'),
    ...pages('ci-examples'),
    ...pages('packages/cli'),
    ...pages('packages/cli/skills/sandforge'),
    ...pages('packages/extension', (name) => name === 'README.md'),
    ...pages('packages/extension/walkthrough', (name) => !name.includes('.nls.')),
  ];
  return files.map((file) => {
    const text = readFileSync(join(repoRoot, file), 'utf8');
    if (file === 'docs/upgrading.md') return [file, nextVersion(text)];
    // A comment cut over several lines of a pipeline is one sentence.
    return [file, /\.ya?ml$/.test(file) ? text.replace(/\n[ \t]*#[ \t]/g, '\n') : text];
  });
}

/** The upgrade page down to the version being prepared, its first section. */
const nextVersion = (text) =>
  text
    .split(/\n(?=## To )/)
    .slice(0, 2)
    .join('\n');

/**
 * The pieces `text` is read by: each paragraph, option, item and table cell,
 * then each sentence of it, and each clause between semicolons or dashes. What
 * one names says nothing of its neighbor.
 */
export function piecesOf(text) {
  return text
    .split(/\n[ \t]*\n|\n(?=[ \t]{0,8}(?:--?[a-z]|[-*|][ \t]|\d+\.[ \t]))/i)
    .flatMap((paragraph) =>
      paragraph
        .replace(/\s+/g, ' ')
        .trim()
        .split(/(?<=[.?!;])\s+|\s+(?:—|--|\|)\s+/),
    )
    .filter((piece) => piece !== '');
}

/** Everything in `text` that says a deletion with another word, in its order, each with where it ends. */
export function saysItBeside(text) {
  return SAYS_IT_BESIDE.flatMap((pattern) =>
    [...text.matchAll(pattern)].map((match) => ({
      words: match[0],
      at: match.index,
      end: match.index + match[0].length,
    })),
  ).sort((a, b) => a.at - b.at);
}

/**
 * The pieces of `text` that say a deletion with another word, each with the
 * words: none of a piece that speaks of an access, unless what it says is said
 * of records.
 */
export function refusedIn(text) {
  return piecesOf(text).flatMap((piece) => {
    const ofAnAccess = NAMES_AN_ACCESS.test(piece);
    const words = saysItBeside(piece)
      .filter(({ words: said, end }) => {
        const after = piece
          .slice(end)
          .split(' ')
          .slice(0, WORDS_AFTER + 1)
          .join(' ');
        return !ofAnAccess || SAID_OF_RECORDS.test(`${said}${after}`);
      })
      .map(({ words: said }) => said);
    return words.length === 0 ? [] : [{ piece, words }];
  });
}

/** One refusal as a failure prints it. */
const told = (where, words, text) =>
  `${where}: ${words.map((word) => `“${word}”`).join(', ')} in: ${text}`;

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
    const words = saysItBeside(text).map(({ words: said }) => said);
    return words.length === 0 ? [] : [told(key, words, text)];
  });
  assert.deepEqual(beside, []);
});

test('RULE 2: nor does a notification or a setting of VS Code', () => {
  const texts = [...host.map((text) => [text, text]), ...manifest];
  const beside = texts.flatMap(([key, text]) => {
    if (HOST_TAKES_BACK_SOMETHING_ELSE.has(text)) return [];
    const words = saysItBeside(text).map(({ words: said }) => said);
    return words.length === 0 ? [] : [told(key, words, text)];
  });
  assert.deepEqual(beside, []);
});

test('RULE 3: nor does a sentence of the command line, of the MCP server or of the extension', () => {
  const files = SOURCES.flatMap((dir) => sourceFiles(dir));
  // The three folders are read: an empty list would pass whatever they say.
  assert.ok(files.length > 500, `only ${files.length} sources read`);
  const used = new Set();
  const beside = files.flatMap((file) =>
    sentencesOf(readFileSync(join(repoRoot, file), 'utf8'), file).flatMap(({ line, text }) => {
      const refused = refusedIn(text);
      if (refused.length === 0) return [];
      if (ACCESS_FILES.has(file) || CODE_TAKES_BACK_SOMETHING_ELSE.has(text)) {
        used.add(ACCESS_FILES.has(file) ? file : text);
        return [];
      }
      return refused.map(({ piece, words }) => told(`${file}:${line}`, words, piece));
    }),
  );
  assert.deepEqual(beside, []);
  // An exception no sentence needs any more is to take out of the list.
  assert.deepEqual(
    [...ACCESS_FILES.keys(), ...CODE_TAKES_BACK_SOMETHING_ELSE.keys()].filter(
      (name) => !used.has(name),
    ),
    [],
  );
});

test('RULE 4: nor does a guide, a README or a pipeline to copy', () => {
  const pages = guides();
  assert.ok(pages.length > 40, `only ${pages.length} guides read`);
  const used = new Set();
  const beside = pages.flatMap(([file, text]) =>
    refusedIn(text).flatMap(({ piece, words }) => {
      const excused = [...GUIDES_TAKE_BACK_SOMETHING_ELSE.keys()].find((said) =>
        piece.includes(said),
      );
      if (excused === undefined) return [told(file, words, piece)];
      used.add(excused);
      return [];
    }),
  );
  assert.deepEqual(beside, []);
  assert.deepEqual(
    [...GUIDES_TAKE_BACK_SOMETHING_ELSE.keys()].filter((said) => !used.has(said)),
    [],
  );
});

test('no guide says of what is deleted that it is deleted, then where it goes', () => {
  // What a replacement of "go to the recycle bin" left: "Deleted lines do not are deleted: they go to".
  const broken =
    /\bdeleted (?:records|lines)(?: do not)? are deleted\b|\bare deleted: they go to the recycle bin (?:with|before|and)\b/gi;
  const found = guides().flatMap(([file, text]) =>
    [...text.replace(/\s+/g, ' ').matchAll(broken)].map(({ 0: said }) => `${file}: ${said}`),
  );
  assert.deepEqual(found, []);
});

test('the page of Frozen Dataset names the button and the box of a reload as the panel shows them', () => {
  const page = readFileSync(join(repoRoot, 'docs/modules/frozen-dataset.md'), 'utf8');
  const button = panel.get('frozen.load.runReload');
  const box = panel.get('frozen.load.reload');
  assert.ok(page.includes(`the button reads **${button}**`), button);
  assert.ok(page.includes(`**${button}** while **${box}** is`), `${button}, ${box}`);
  const named = [...page.matchAll(/\*\*(\S[^*\n]{0,40})\*\*/g)]
    .map(([, name]) => name)
    .filter((name) => /^[A-Z]/.test(name) && /\breload\b/i.test(name));
  assert.deepEqual([...new Set(named)].sort(), [button, box].sort());
});

test('a long text is read piece by piece, each for what it names itself', () => {
  const help = [
    'sandforge x — what it does',
    '',
    '  --mute-automation  assign the permission sets of the bypass for the run alone, and take',
    '                     them back as it ends',
    '  --sweep            first, the removal takes back the records the',
    '                     automation made',
    '  --yes              ask nothing; what a parent took along is said',
  ].join('\n');
  assert.deepEqual(
    refusedIn(help).map(({ words }) => words),
    [['removal takes', 'takes back'], ['took along']],
  );
  // In one sentence with a mute, what is said of records is refused still.
  assert.deepEqual(
    refusedIn('It takes back the permission sets of the mute and takes the records back.').map(
      ({ words }) => words,
    ),
    [['takes the records back']],
  );
  assert.deepEqual(refusedIn('The mute is over; its permission sets are taken back.'), []);
});

test('a sentence of the code is read whole, and a comment is not one', () => {
  const texts = sentencesOf(
    [
      "import { a } from 'removals take these back';",
      '// the removal takes it back',
      "const one = 'a removal ' + `takes ${count} records ` + 'back';",
      "const two = `${kept ? 'the sweep takes them' : ''} kept`;",
    ].join('\n'),
  ).map(({ text }) => text);
  assert.deepEqual(texts, ['a removal takes … records back', '… kept', 'the sweep takes them', '']);
});

test('each exception of RULE 2 still lets a text through', () => {
  for (const sentence of HOST_TAKES_BACK_SOMETHING_ELSE) assert.ok(host.includes(sentence));
  const idle = TAKES_BACK_SOMETHING_ELSE.filter(
    ([pattern]) =>
      ![...panel].some(([key, text]) => pattern.test(key) && saysItBeside(text).length > 0),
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
    'the removal again once it has ended, which takes what the job wrote',
    'their changes go with the records',
    'the version, which a removal of the run takes with its document',
    'kept as changed since, and `--include-changed` takes it',
  ]) {
    assert.notDeepEqual(saysItBeside(text), [], text);
  }
  for (const text of [
    'Take a checkpoint',
    'It takes up to a minute',
    'Delete what this run created',
    'Undo brings them back while the bin holds them',
    'a sweep: the records it lists',
    'A removal takes no --dry-run',
    'the next removal of the run takes it up',
    'an order the target will not take back past Draft',
  ]) {
    assert.deepEqual(saysItBeside(text), [], text);
  }
});
