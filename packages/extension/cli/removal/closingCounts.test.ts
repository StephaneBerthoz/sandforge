import { describe, expect, it } from 'vitest';
import type {
  DataOpsEmptyPassResult,
  DataOpsEmptyUndoObject,
  ForgeSweepObjectResult,
  ForgeUndoObjectResult,
  RewindResult,
  SyncRestoreObjectResult,
  SyncUndeleteObjectResult,
} from '@sandforge/shared';
import { heldOnUndo, heldResidual } from '../../src/modules/checkpoint/undoHeld.js';
import { removalObjects } from '../env/envApply.js';
import type { EnvRemovalAnswer } from '../env/envKinds.js';
import { undoLines } from '../sandforge-checkpoint.js';
import { removalLines } from '../sandforge-clone.js';
import { runLines, undoLines as emptyingUndoLines } from '../sandforge-empty.js';
import { messageLines } from '../sandforge-frozen.js';
import { removalSummaryLines, restoredLines } from '../syncRemovalLines.js';
import { automationHeldLines, sweepLines } from './sweepCli.js';
import { undeletedLines } from './undeletedLines.js';

/**
 * What every act that deletes or gives back prints as it ends, walked count by
 * count: each one that is not zero in its `--json` has its words on the
 * screen. An undo that kept an email for its task ended 1 with "its reasons
 * are said below", and nothing below: its closing lines read what the org
 * refused, and not what the removal had kept.
 *
 * The counts are those of the types: one added to a result fails to compile
 * here until its words are given.
 */

/** The counts of a result: its numbers, and what it says with a number of its own. */
type CountOf<T> = {
  [K in keyof T]-?: Exclude<T[K], undefined> extends number | { count: number } ? K : never;
}[keyof T];

/** One object of a result, but for what is not a count; the count is of seven records. */
type Counts<T> = Record<Exclude<CountOf<T>, 'planned' | 'found'>, Partial<T>>;

const SEVEN = 7;
const seen = { count: SEVEN, objects: ['Task'] };

const DELETED: Counts<ForgeUndoObjectResult> = {
  deleted: { deleted: SEVEN },
  alreadyGone: { alreadyGone: SEVEN },
  keptChanged: { keptChanged: SEVEN },
  keptRedated: { keptChanged: SEVEN, keptRedated: SEVEN },
  keptChangedDuring: { keptChanged: SEVEN, keptChangedDuring: SEVEN },
  redatedByAutomation: { redatedByAutomation: { count: SEVEN, users: [] } },
  takenUnderKept: { keptChanged: 1, takenUnderKept: seen },
  takenUnderOtherParts: { takenUnderOtherParts: seen },
  keptDependents: { keptDependents: SEVEN, heldBy: ['Task'] },
  heldUnread: { keptDependents: SEVEN, heldUnread: SEVEN },
  heldByRefused: { keptDependents: SEVEN, heldByRefused: SEVEN, refusedHolders: ['Order'] },
  heldByAutomation: { keptDependents: SEVEN, heldByAutomation: SEVEN, heldBy: ['Task'] },
  heldByAutomationAlong: {
    keptDependents: SEVEN,
    heldBy: ['Task'],
    heldByAutomation: SEVEN,
    heldByAutomationAlong: SEVEN,
  },
  heldByAutomationAfterRun: {
    keptDependents: SEVEN,
    heldBy: ['Task'],
    heldByAutomation: SEVEN,
    heldByAutomationAfterRun: SEVEN,
  },
  refused: { refused: SEVEN },
  notVisible: { notVisible: SEVEN },
  acceptedGone: { acceptedGone: SEVEN },
  notReached: { notReached: SEVEN },
  tookAlong: { tookAlong: seen },
  cameAlong: { cameAlong: seen },
  tookOfOtherParts: { tookOfOtherParts: seen },
  platformCopies: { platformCopies: SEVEN },
  filesLeft: { filesLeft: { count: SEVEN, names: ['Quote.pdf'] } },
};

const RESTORED: Counts<SyncRestoreObjectResult> = {
  restored: { restored: SEVEN },
  keptChanged: { keptChanged: SEVEN },
  keptChangedDuring: { keptChanged: SEVEN, keptChangedDuring: SEVEN },
  redatedByAutomation: { redatedByAutomation: { count: SEVEN, users: [] } },
  alreadyGone: { alreadyGone: SEVEN },
  refused: { refused: SEVEN },
  restoredWithout: { restoredWithout: SEVEN },
  notKept: { notKept: SEVEN },
  underway: { underway: SEVEN },
  notReached: { notReached: SEVEN },
};

const UNDELETED: Counts<SyncUndeleteObjectResult> = {
  undeleted: { undeleted: SEVEN },
  alreadyBack: { alreadyBack: SEVEN },
  madeAgain: { madeAgain: SEVEN },
  goneForGood: { goneForGood: SEVEN },
  refused: { refused: SEVEN },
  underway: { underway: SEVEN },
  notReached: { notReached: SEVEN },
};

const SWEPT: Counts<ForgeSweepObjectResult> = {
  deleted: { deleted: SEVEN },
  alreadyGone: { alreadyGone: SEVEN },
  keptChanged: { keptChanged: SEVEN },
  keptChangedDuring: { keptChanged: SEVEN, keptChangedDuring: SEVEN },
  redatedByAutomation: { redatedByAutomation: { count: SEVEN, users: [] } },
  refused: { refused: SEVEN },
  afterRemoval: { deleted: SEVEN, afterRemoval: SEVEN },
  afterRemovalUnder: { deleted: SEVEN, afterRemoval: SEVEN, afterRemovalUnder: SEVEN },
  withRemoval: { alreadyGone: SEVEN, withRemoval: SEVEN },
  keptDependents: { keptDependents: SEVEN, heldBy: ['Task'] },
  heldUnread: { keptDependents: SEVEN, heldUnread: SEVEN },
};

const EMPTIED: Counts<DataOpsEmptyPassResult> = {
  deleted: { deleted: SEVEN },
  gone: { gone: SEVEN },
  refused: { refused: SEVEN },
  notReached: { notReached: SEVEN },
  madeSince: { madeSince: SEVEN },
};

const EMPTYING_UNDONE: Counts<DataOpsEmptyUndoObject> = {
  undeleted: { undeleted: SEVEN },
  alreadyBack: { alreadyBack: SEVEN },
  notInBin: { notInBin: SEVEN },
  othersDeletion: { othersDeletion: SEVEN },
  refused: { refused: SEVEN },
  notReached: { notReached: SEVEN },
};

const deletedOf = (counts: Partial<ForgeUndoObjectResult>): ForgeUndoObjectResult => ({
  objectApiName: 'Contact',
  planned: 9,
  deleted: 0,
  alreadyGone: 0,
  keptChanged: 0,
  keptDependents: 0,
  refused: 0,
  heldBy: [],
  unchecked: [],
  reasons: [],
  ...counts,
});

const restoredOf = (counts: Partial<SyncRestoreObjectResult>): SyncRestoreObjectResult => ({
  objectApiName: 'Contact',
  planned: 9,
  restored: 0,
  keptChanged: 0,
  alreadyGone: 0,
  refused: 0,
  notKept: 0,
  reasons: [],
  ...counts,
});

const undeletedOf = (counts: Partial<SyncUndeleteObjectResult>): SyncUndeleteObjectResult => ({
  objectApiName: 'Contact',
  planned: 9,
  undeleted: 0,
  alreadyBack: 0,
  goneForGood: 0,
  refused: 0,
  reasons: [],
  ...counts,
});

/** The closing lines of the undo of a rewind that did `did`, what it kept held among what differs. */
function undone(did: Partial<Pick<RewindResult, 'deleted' | 'restored' | 'undeleted'>>): string[] {
  const deleted = did.deleted ?? [];
  return undoLines('DEV-SB', { name: 'Before UAT' }, {
    checkpointId: 'ck-20261022-160000-cccc',
    rewindId: 'rw-1',
    status: 'partial',
    deleted: [],
    restored: [],
    undeleted: [],
    ...did,
    residual: heldResidual(heldOnUndo(deleted, () => undefined)),
    passes: 1,
    apiRequests: { used: 3, leftToday: 90 },
    finishedAt: '2026-12-30T10:00:00.000Z',
  } as unknown as Parameters<typeof undoLines>[2]);
}

/** Every act that ends on what it deleted, with its closing lines over one object of it. */
const DELETING: ReadonlyArray<
  readonly [act: string, lines: (object: ForgeUndoObjectResult) => string[]]
> = [
  [
    'the removal of a clone',
    (o) => [
      ...removalLines('partial', [o]),
      ...automationHeldLines([o], { includeChanged: false }),
    ],
  ],
  [
    'the removal of a sync or a seed',
    (o) => [
      ...removalSummaryLines('partial', [o]),
      ...automationHeldLines([o], { includeChanged: false }),
    ],
  ],
  [
    'the removal of a frozen load',
    (o) =>
      messageLines({
        type: 'frozen:remove:response',
        payload: { result: { status: 'partial', objects: [o], includeChanged: false } },
      } as unknown as Parameters<typeof messageLines>[0]),
  ],
  ['the undo of a rewind', (o) => undone({ deleted: [o] })],
  [
    'the destroy of an environment',
    (o) =>
      removalObjects({ result: { objects: [o] } } as unknown as EnvRemovalAnswer).map(
        ({ object, deleted, reason }) => `${object} ${deleted} deleted ${reason ?? ''}`,
      ),
  ],
];

/** The lines that say seven of something, as a number of its own. */
const sayingSeven = (lines: readonly string[]): string[] =>
  lines.filter((line) => /(?<![\d:.-])7(?![\d:.-]*\d)/.test(line));

describe.each(DELETING)('the closing lines of %s', (_, lines) => {
  it('say nothing of a count that is zero', () => {
    expect(sayingSeven(lines(deletedOf({})))).toEqual([]);
  });

  it.each(Object.entries(DELETED))('have words for %s', (_count, counts) => {
    expect(sayingSeven(lines(deletedOf(counts)))).not.toEqual([]);
  });

  it('name what went with its parent without being looked at', () => {
    expect(lines(deletedOf({ unchecked: ['ContentNote'] })).join('\n')).toContain('ContentNote');
  });
});

describe('the closing lines of what is given back', () => {
  it.each(Object.entries(RESTORED))('have words for %s', (_count, counts) => {
    const object = restoredOf(counts);
    expect(sayingSeven(restoredLines([object]))).not.toEqual([]);
    expect(sayingSeven(undone({ restored: [object] }))).not.toEqual([]);
  });

  it.each(Object.entries(UNDELETED))('have words for %s, of what came back', (_count, counts) => {
    const object = undeletedOf(counts);
    expect(sayingSeven(undeletedLines([object]))).not.toEqual([]);
    expect(sayingSeven(undone({ undeleted: [object] }))).not.toEqual([]);
  });
});

describe('the closing lines of a sweep, of an emptying and of its undo', () => {
  it.each(Object.entries(SWEPT))('have words for %s of a sweep', (_count, counts) => {
    const object = {
      objectApiName: 'Task',
      found: 9,
      deleted: 0,
      alreadyGone: 0,
      keptChanged: 0,
      refused: 0,
      reasons: [],
      ...counts,
    };
    const lines = sweepLines({
      status: 'partial',
      objects: [object],
      unread: [],
      handWork: [],
    });
    expect(sayingSeven(lines)).not.toEqual([]);
  });

  it.each(Object.entries(EMPTIED))('have words for %s of an emptying', (_count, counts) => {
    const pass = {
      objectApiName: 'Task',
      planned: 9,
      deleted: 0,
      gone: 0,
      refused: 0,
      reasons: [],
      ...counts,
    };
    const lines = runLines('DEV-SB', {
      runId: 'em-1',
      status: 'partial',
      hard: false,
      passes: [pass],
      totals: { deleted: 0, gone: 0, refused: 0, notReached: 0 },
      undo: { offered: true },
      notes: [],
    } as unknown as Parameters<typeof runLines>[1]);
    expect(sayingSeven(lines)).not.toEqual([]);
  });

  it.each(Object.entries(EMPTYING_UNDONE))(
    'have words for %s of the undo of an emptying',
    (_count, counts) => {
      const object = {
        objectApiName: 'Task',
        planned: 9,
        undeleted: 0,
        alreadyBack: 0,
        notInBin: 0,
        othersDeletion: 0,
        refused: 0,
        reasons: [],
        ...counts,
      };
      const lines = emptyingUndoLines('DEV-SB', {
        runId: 'em-1',
        status: 'partial',
        objects: [object],
        notes: [],
      } as unknown as Parameters<typeof emptyingUndoLines>[1]);
      expect(sayingSeven(lines)).not.toEqual([]);
    },
  );
});
