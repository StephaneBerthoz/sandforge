import { readFileSync } from 'node:fs';
import path from 'node:path';
import { actNote, actNoteKeys, encryptedViewWords, UNWORDED } from '@sandforge/shared';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { NotMadeAgain } from '../../modules/checkpoint/rewindPlatformRecords.js';

const SRC = path.resolve(__dirname, '../..');

/**
 * Where the notes of a rewind, of its undo, of the take of a checkpoint, of the
 * removal of a run and of the audit of an org are written: those pushed on a list of notes are found by that; those a function
 * answers, by its name here. None is found where a class of it is played below.
 */
const WRITTEN_IN: Readonly<Record<string, readonly string[]>> = {
  'bridge/handlers/CheckpointHandler.ts': ['readRewinds'],
  'modules/checkpoint/changedBeforeWriting.ts': ['notes'],
  'modules/checkpoint/changesUnderWrites.ts': [],
  'modules/checkpoint/emailTasksTwice.ts': [],
  'modules/checkpoint/emailsMadeAgain.ts': ['notes'],
  'modules/checkpoint/givenBack.ts': ['keepGivenBack'],
  'modules/checkpoint/rewindLedger.ts': ['noteRewindEnded', 'noteRewindUndone'],
  'modules/checkpoint/rewindOrg.ts': [],
  'modules/checkpoint/rewindOthers.ts': ['notes'],
  'modules/checkpoint/rewindPlatformRecords.ts': [],
  'modules/audit/auditStore.ts': [],
  'modules/audit/readAudits.ts': [],
  'modules/checkpoint/takeCheckpoint.ts': ['movedUntold'],
  'modules/checkpoint/typedSinceStop.ts': ['typedNotes'],
  'modules/checkpoint/undeleteStamps.ts': [],
  'modules/checkpoint/undoCheckpoint.ts': [],
  'modules/checkpoint/undoRewind.ts': [],
  'modules/checkpoint/undoUnderway.ts': ['landedLate', 'leftBy'],
  'modules/seed/seedRunSweep.ts': ['unread'],
  'modules/sync/SyncRunRemoval.ts': ['automationsOfEarlier', 'earlierRunHolds'],
  'modules/sync/landedLate.ts': ['landedLate'],
  'modules/sync/relationsMadeAgain.ts': [],
  'modules/users/usersOpenCalls.ts': [
    'readOpenCalls',
    'stillComing',
    'unsureOf',
    'withWhatWasGiven',
  ],
};

/** What an audit gives as why it set an inventory aside, or saved none, by the name it is kept under. */
const WHYS: ReadonlySet<string> = new Set(['why', 'unread', 'notSaved']);

/** Stands for what a sentence holds, whatever it is: a count, a name, a reason. */
const HELD = '7';

/** What a string is worth, each way its conditions may turn; {@link HELD} for what only a run knows. */
function saidBy(node: ts.Expression, held: ReadonlyMap<string, ts.Expression>): string[] {
  const joined = (parts: string[][]): string[] =>
    parts.reduce((all, next) => all.flatMap((one) => next.map((more) => one + more)), ['']);
  if (ts.isStringLiteralLike(node)) return [node.text];
  if (ts.isParenthesizedExpression(node)) return saidBy(node.expression, held);
  if (ts.isConditionalExpression(node)) {
    return [...saidBy(node.whenTrue, held), ...saidBy(node.whenFalse, held)];
  }
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.BarBarToken) {
    return [...saidBy(node.left, held), ...saidBy(node.right, held)];
  }
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    return joined([saidBy(node.left, held), saidBy(node.right, held)]);
  }
  if (ts.isTemplateExpression(node)) {
    return joined([
      [node.head.text],
      ...node.templateSpans.flatMap((span) => [saidBy(span.expression, held), [span.literal.text]]),
    ]);
  }
  if (ts.isIdentifier(node)) {
    const value = held.get(node.text);
    return value ? saidBy(value, held) : [HELD];
  }
  if (ts.isCallExpression(node) && node.expression.getText() === encryptedViewWords.name) {
    const [unread, who] = node.arguments;
    return saidBy(who, held).map((user) =>
      encryptedViewWords(unread.getText() === 'undefined' ? undefined : HELD, user),
    );
  }
  return [HELD];
}

/** The notes `file` writes, each as a page would be sent it. */
function notesOf(file: string, makers: readonly string[]): string[] {
  const source = ts.createSourceFile(
    file,
    readFileSync(path.join(SRC, file), 'utf8'),
    ts.ScriptTarget.Latest,
    true,
  );
  const held = new Map<string, ts.Expression>();
  const said: string[] = [];
  const isText = (node: ts.Node): node is ts.Expression =>
    ts.isStringLiteralLike(node) ||
    ts.isTemplateExpression(node) ||
    // Of a list that holds some or none, each is read by itself.
    (ts.isConditionalExpression(node) && !ts.isArrayLiteralExpression(node.whenTrue)) ||
    (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken);
  const constants = (node: ts.Node): void => {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.initializer &&
      isText(node.initializer) &&
      saidBy(node.initializer, new Map()).some((text) => text.includes(' '))
    ) {
      held.set(node.name.text, node.initializer);
    }
    ts.forEachChild(node, constants);
  };
  constants(source);
  const add = (node: ts.Expression): void => {
    // A question put to the org is no note, nor is one word of one.
    for (const text of saidBy(node, held)) {
      if (!/\w+ \w+ \w+/.test(text) || /SELECT |^(?:WHERE|AND) /.test(text)) continue;
      // Begun by a function it is handed, and played whole below.
      if (!text.startsWith(`${HELD} would not be named.`)) said.push(text);
    }
  };
  const named = (node: ts.Node): string =>
    ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node)
      ? (node.name?.getText() ?? '')
      : ts.isVariableDeclaration(node) && node.initializer && ts.isArrowFunction(node.initializer)
        ? node.name.getText()
        : '';
  const whyOf = (node: ts.Node): ts.Expression | undefined => {
    if (!file.startsWith('modules/audit/')) return undefined;
    const given = ts.isPropertyAssignment(node)
      ? { name: node.name, value: node.initializer }
      : ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken
        ? { name: node.left, value: node.right }
        : undefined;
    return given && WHYS.has(given.name.getText()) && isText(given.value) ? given.value : undefined;
  };
  const visit = (node: ts.Node, making: boolean): void => {
    const why = whyOf(node);
    if (why) add(why);
    if (ts.isCallExpression(node)) {
      const callee = node.expression.getText();
      // The log's own line is no note.
      if (/(?:^|\.)log$/.test(callee)) return;
      if (/(?:^|\.)notRead$/.test(callee) || /(?:^|\.)\w*[nN]otes\.push$/.test(callee)) {
        for (const each of callee.endsWith('notRead') ? node.arguments.slice(0, 1) : node.arguments)
          if (isText(each)) add(each);
        ts.forEachChild(node, (child) => visit(child, false));
        return;
      }
    }
    const makes = making || makers.includes(named(node));
    if (makes && isText(node)) {
      // One kept under a name is said where that name is.
      if (!ts.isVariableDeclaration(node.parent)) add(node);
      return;
    }
    ts.forEachChild(node, (child) => visit(child, makes));
  };
  visit(source, false);
  return said;
}

/** What nobody can tell of one change of a user is written alone, and said after the two. */
function ofItsUser(note: string): string {
  return /^run \d+ was stopped as it (?:wrote|gave) it/.test(note)
    ? `jane.qa@maple.com.uat: QA_Tools: ${note}`
    : note;
}

/** What is not read off the sources: a sentence begun elsewhere, or by another function. */
const PLAYED: ReadonlyArray<readonly [note: string, key: string]> = [
  [
    'This rewind takes up one stopped part way, and reads the field history of its own updates ' +
      'alone: an earlier update of Contact, Case records the org let through over a change ' +
      'someone had just made would not be named. Where such a change must not be lost, look for ' +
      'it in the field history Salesforce keeps of these records.',
    'historyTakenUp',
  ],
  [
    'The rewind was stopped before it read the field history of the Contact records it had ' +
      'updated: an update the org let through over a change someone had just made would not be ' +
      'named. Where such a change must not be lost, look for it in the field history Salesforce ' +
      'keeps of these records.',
    'historyStopped',
  ],
  ['nothing saved: the scheduled jobs were not read', 'audit.notSaved'],
];

const whole = (key: string): string => `actNotes.${key}`;
/** What a clone leaves to the platform among the records of a calendar, played below. */
const CALENDAR = ['eventCopies', 'seriesOfEvents', 'seriesOfTasks'];

describe('the notes of an act, as a page is sent them', () => {
  const written = Object.entries(WRITTEN_IN).flatMap(([file, makers]) =>
    notesOf(file, makers).map((note) => [file, ofItsUser(note)] as const),
  );

  it.each(written)('%s: knows "%s"', (_file, note) => {
    expect(actNote(note).code).not.toBe(UNWORDED);
  });

  it('finds notes in each file it reads', () => {
    const silent = Object.keys(WRITTEN_IN).filter((file) => !written.some(([of]) => of === file));
    expect(silent).toEqual([]);
  });

  it.each(PLAYED)('knows "%s"', (note, key) => {
    expect(actNote(note).code).toBe(whole(key));
  });

  it('knows what a rewind leaves to the platform as it makes records again', () => {
    const notes: string[] = [];
    const notMade = new NotMadeAgain(notes);
    const rows = [{ IsChild: true }, { IsChild: true }, { IsRecurrence: true }];
    const taken = (object: string, idPrefix: string, of: readonly object[]): void => {
      notMade.takeOut(
        object,
        of.map((row, at) => ({ Id: `${idPrefix}00000000000${at}`, ...row })),
      );
    };
    taken('Event', '00U', rows);
    taken('Task', '00T', [{ IsRecurrence: true }]);
    expect(notes.map((note) => ({ ...actNote(note), message: undefined }))).toEqual([
      { code: whole('eventCopies'), params: { object: 'Event', count: 2 } },
      { code: whole('seriesOfEvents'), params: { object: 'Event', count: 1 } },
      { code: whole('seriesOfTasks'), params: { object: 'Task', count: 1 } },
    ]);
  });

  it('knows no note nothing writes any more', () => {
    const said = [...written.map(([, note]) => note), ...PLAYED.map(([note]) => note)];
    const codes = new Set(said.map((note) => actNote(note).code));
    // Counted, not read off a sentence: `callsLookedForNotices.test.ts` has each of these.
    const counted = actNoteKeys().filter((key) => key.startsWith(whole('calls.')));
    expect(actNoteKeys().filter((key) => !codes.has(key) && !counted.includes(key))).toEqual(
      CALENDAR.map(whole),
    );
  });

  it('gives what a note holds, a count as a number', () => {
    expect(
      actNote(
        'What others changed in Contact as the rewind wrote could not be read (QUERY_TIMEOUT: ' +
          'too long): what it still had to give back or delete there is left as it is, and ' +
          'named. Rewind again to undo it.',
      ),
    ).toMatchObject({
      code: whole('othersUnread'),
      params: { object: 'Contact', why: 'QUERY_TIMEOUT: too long' },
    });
    expect(
      actNote(
        'The rewind got no answer for 12 Contact record(s) it was making again, and no undo ' +
          'knows the Ids the org gave them: 7 its user made in Maple UAT between ' +
          '2026-12-08T08:10:00Z and 2026-12-08T08:20:00Z (003000000000001, and 6 more) stay ' +
          'there. Delete those no one made by hand.',
      ).params,
    ).toEqual({
      count: 12,
      object: 'Contact',
      made: 7,
      org: 'Maple UAT',
      since: '2026-12-08T08:10:00Z',
      until: '2026-12-08T08:20:00Z',
      ids: '003000000000001, and 6 more',
    });
  });

  it('gives one it does not know as it came', () => {
    expect(actNote('The org is asleep.')).toEqual({
      code: UNWORDED,
      message: 'The org is asleep.',
    });
  });
});
