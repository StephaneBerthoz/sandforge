import { describe, expect, it } from 'vitest';
import type {
  DataOpsEmptyPassResult,
  DataOpsEmptyUndoObject,
  DataOpsRollbackResponse,
  ForgeSweepObjectResult,
  ForgeUndoObjectResult,
  RewindFilesResult,
  RewindRecreatedObject,
  RewindResidualReason,
  RewindResult,
  SyncRestoreObjectResult,
  SyncUndeleteObjectResult,
} from '@sandforge/shared';
import { heldOnUndo, heldResidual } from '../../src/modules/checkpoint/undoHeld.js';
import { CopiesLeftToTheirEvent } from '../../src/modules/dataops/invitedCopies.js';
import type { ChangedSinceCount } from '../../src/modules/dataops/keptSince.js';
import { LeftAsHeld } from '../../src/modules/dataops/leftAsHeld.js';
import { ValuesNotPutBack } from '../../src/modules/dataops/putBackWithout.js';
import { BackFromTheBin } from '../../src/modules/dataops/restoreBin.js';
import { NotHeldTally } from '../../src/modules/dataops/restoreDiff.js';
import { KeptAsChanged } from '../../src/modules/dataops/restoreKeptChanged.js';
import { restoreSentence, type RestoreDone } from '../../src/modules/dataops/restoreSentence.js';
import { RowRefusals } from '../../src/modules/dataops/rowRefusals.js';
import { restoredSliceLines } from '../backupStore.js';
import { removalObjects } from '../env/envApply.js';
import type { EnvRemovalAnswer } from '../env/envKinds.js';
import { rewindLines, undoLines } from '../sandforge-checkpoint.js';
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
function undone(
  did: Partial<Pick<RewindResult, 'deleted' | 'restored' | 'undeleted' | 'typedSinceStop'>>,
): string[] {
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

  it('have words for what someone typed while the rewind was stopped', () => {
    const typedSinceStop = [{ objectApiName: 'Contact', count: SEVEN }];
    expect(sayingSeven(undone({ typedSinceStop }))).not.toEqual([]);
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

/** The closing lines of a rewind that did `did`. */
function rewound(did: Partial<RewindResult>): string[] {
  const result = {
    checkpointId: 'ck-20261022-160000-cccc',
    rewindId: 'rw-1',
    status: 'partial',
    deleted: [],
    restored: [],
    undeleted: [],
    residual: [],
    passes: 1,
    apiRequests: { used: 3, leftToday: 90 },
    finishedAt: '2026-12-30T10:00:00.000Z',
    undo: { until: '2027-01-10T10:00:00.000Z', cannot: [] },
    ...did,
  };
  return rewindLines(
    'DEV-SB',
    { checkpointId: result.checkpointId, name: 'Before UAT', ignoredFields: [] },
    result as unknown as Parameters<typeof rewindLines>[2],
  );
}

describe('the closing lines of a rewind', () => {
  const of = (count: number) => [{ objectApiName: 'Contact', count }];
  /** What a rewind counts object by object, but for what it left. */
  const DID: Record<
    Exclude<
      keyof RewindResult,
      // What names it, what it left, and what an undo alone answers.
      | ('checkpointId' | 'rewindId' | 'status' | 'passes' | 'apiRequests' | 'finishedAt')
      | ('mutedAutomation' | 'historyUnread' | 'unread' | 'removedJournals' | 'residual' | 'files')
      | ('userNames' | 'keptAsChanged' | 'remade' | 'carriedAlone')
      // What it noted, said on lines of its own.
      | 'notices'
    >,
    Partial<RewindResult>
  > = {
    deleted: { deleted: [deletedOf({ deleted: SEVEN })] },
    restored: { restored: [restoredOf({ restored: SEVEN })] },
    undeleted: { undeleted: [undeletedOf({ undeleted: SEVEN })] },
    recreated: {
      recreated: [
        { objectApiName: 'Contact', planned: 9, created: SEVEN, refused: 0, reasons: [] },
      ],
    },
    carriers: { carriers: of(SEVEN) },
    draftsLeft: { draftsLeft: [{ objectApiName: 'Order', count: SEVEN, ids: [] }] },
    wentAlong: { deleted: [deletedOf({ deleted: 9 })], wentAlong: of(SEVEN) },
    outsideWent: { outsideWent: { Task: SEVEN } },
    cameBackAlong: { undeleted: [undeletedOf({ undeleted: 9 })], cameBackAlong: of(SEVEN) },
    typedSinceStop: { typedSinceStop: of(SEVEN) },
    writtenOver: {
      status: 'unstable',
      writtenOver: [{ objectApiName: 'Contact', by: 'u', count: SEVEN, ids: [] }],
    },
    undo: { undo: { until: '2027-01-10T10:00:00.000Z', cannot: of(SEVEN) } },
    scope: { scope: { objects: ['Contact'], notRewound: { objects: ['Case'], records: SEVEN } } },
  };
  const FILES: Record<keyof RewindFilesResult, Partial<RewindFilesResult>> = {
    unlinked: { unlinked: SEVEN },
    relinked: { relinked: SEVEN },
    linksUpdated: { linksUpdated: SEVEN },
    linksRefused: { linksRefused: SEVEN },
  };
  const DIFFERS: Record<RewindResidualReason, true> = {
    automation: true,
    changedDuringRewind: true,
    changedSincePreview: true,
    refused: true,
    notInBin: true,
    goneForGood: true,
    kept: true,
    notBack: true,
    relationGone: true,
  };

  it('say nothing of a count that is zero', () => {
    expect(sayingSeven(rewound({}))).toEqual([]);
    expect(sayingSeven(rewound({ status: 'cancelled' }))).toEqual([]);
  });

  it.each(Object.entries(DID))('have words for %s', (_count, did) => {
    expect(sayingSeven(rewound(did))).not.toEqual([]);
  });

  it.each(Object.entries(FILES))('have words for %s of the links of files', (_count, counts) => {
    const files = { unlinked: 0, relinked: 0, linksUpdated: 0, linksRefused: 0, ...counts };
    expect(sayingSeven(rewound({ files }))).not.toEqual([]);
  });

  it.each(Object.keys(DIFFERS) as RewindResidualReason[])(
    'have words for what still differs, %s',
    (reason) => {
      const residual = [{ objectApiName: 'Contact', reason, count: SEVEN, ids: [] }];
      // Its head counts them too: the line of the object is the one looked for.
      const [, ...lines] = rewound({ residual });
      expect(sayingSeven(lines)).not.toEqual([]);
    },
  );

  it('say of one that went through what was gone before it came to it', () => {
    const deleted = [deletedOf({ alreadyGone: SEVEN })];
    expect(sayingSeven(rewound({ deleted }))).not.toEqual([]);
  });

  // Stopped, it read nothing again: what it left is said from what it answered.
  type OfARemoval = Exclude<CountOf<ForgeUndoObjectResult>, 'planned'>;
  const LEFT_OF_REMOVAL: readonly OfARemoval[] = [
    ...(['alreadyGone', 'keptChanged', 'keptDependents', 'heldUnread'] as const),
    ...(['heldByRefused', 'refused', 'notVisible', 'notReached'] as const),
  ];
  it.each(LEFT_OF_REMOVAL)('have words for %s of what a stopped one was to delete', (count) => {
    const deleted = [deletedOf(DELETED[count])];
    expect(sayingSeven(rewound({ status: 'cancelled', deleted }))).not.toEqual([]);
  });

  // An undo alone tells those changed as the act it takes back was still writing.
  const GIVEN = Object.entries(RESTORED).filter(
    ([count]) => count !== 'keptChangedDuring' && count !== 'redatedByAutomation',
  );
  it.each(GIVEN)('have words for %s of what it was to give back', (_, counts) => {
    const restored = [restoredOf(counts)];
    expect(sayingSeven(rewound({ status: 'cancelled', restored }))).not.toEqual([]);
  });

  // What it makes again is counted apart, in `recreated`.
  const BROUGHT = Object.entries(UNDELETED).filter(([count]) => count !== 'madeAgain');
  it.each(BROUGHT)('have words for %s of what was to come back', (_, counts) => {
    const undeleted = [undeletedOf(counts)];
    expect(sayingSeven(rewound({ status: 'cancelled', undeleted }))).not.toEqual([]);
  });

  const MADE: Counts<RewindRecreatedObject> = {
    created: { created: SEVEN },
    refused: { refused: SEVEN },
    notReached: { notReached: SEVEN },
  };
  it.each(Object.entries(MADE))('have words for %s of what it was to make again', (_, counts) => {
    const recreated = [
      { objectApiName: 'Contact', planned: 9, created: 0, refused: 0, reasons: [], ...counts },
    ];
    expect(sayingSeven(rewound({ status: 'cancelled', recreated }))).not.toEqual([]);
  });
});

describe('the sentence of a restore', () => {
  type Answer = DataOpsRollbackResponse['payload'];
  /** The counts of its answer, those of a list of records by their total. */
  type OfARestore = {
    [K in keyof Answer]-?: Exclude<Answer[K], undefined> extends number | { total: number }
      ? K
      : never;
  }[keyof Answer];

  const ids = Array.from({ length: SEVEN }, (_, i) => ({ Id: `003xx000000000${i}AAA` }));
  interface Tallies {
    done: RestoreDone;
    fromTheBin: BackFromTheBin;
    notHeld: NotHeldTally;
    notTaken: ValuesNotPutBack;
    keptChanged: KeptAsChanged;
    changedSince: ChangedSinceCount | undefined;
    refusals: RowRefusals;
  }
  const RESTORE: Record<OfARestore, (tallies: Tallies) => void> = {
    totalRestored: ({ done }) => (done.totalRestored = SEVEN),
    totalFailed: ({ done }) => (done.totalFailed = SEVEN),
    totalUnchanged: ({ done }) => (done.totalUnchanged = SEVEN),
    totalBroughtBack: ({ fromTheBin }) =>
      fromTheBin.came(
        'Contact',
        ids.map(({ Id }) => Id),
      ),
    // Of those failed, the rows whose update waited while someone changed them.
    changedMeanwhile: ({ done, refusals }) => {
      done.totalFailed = SEVEN;
      for (const { Id } of ids) refusals.add('Contact', [{ statusCode: 'CHANGED_SINCE_SENT' }], Id);
    },
    keptChanged: ({ keptChanged }) =>
      keptChanged.objects.push({ objectApiName: 'Contact', count: SEVEN }),
    notHeld: ({ notHeld }) => notHeld.add('Contact', { notHeld: SEVEN, fields: { Title: SEVEN } }),
    notReadBack: ({ notHeld }) =>
      notHeld.add('Contact', {
        notHeld: 0,
        fields: {},
        notReadBack: { rows: SEVEN, fields: ['Secret__c'] },
      }),
    valuesRefused: ({ notTaken }) => {
      for (const row of ids) notTaken.leave('Contact', row, ['Title'], 'notWritable', '');
    },
  };
  const said = (cancelled: boolean, count?: (tallies: Tallies) => void): string => {
    const notTaken = new ValuesNotPutBack(() => undefined);
    const tallies: Tallies = {
      done: {
        ...{ status: 'partial', cancelled, onCommandLine: true },
        ...{ totalRestored: 0, totalFailed: 0, totalUnchanged: 0 },
      },
      fromTheBin: new BackFromTheBin(),
      notHeld: new NotHeldTally(),
      notTaken,
      keptChanged: new KeptAsChanged(
        { query: async () => ({ records: [] }) },
        undefined,
        undefined,
      ),
      changedSince: undefined,
      refusals: new RowRefusals(),
    };
    count?.(tallies);
    return restoreSentence(tallies.done, {
      ...tallies,
      leftAsHeld: new LeftAsHeld(notTaken, () => undefined),
      copiesLeft: new CopiesLeftToTheirEvent(),
    });
  };

  it.each([false, true])('says nothing of a count that is zero, stopped: %s', (cancelled) => {
    expect(sayingSeven([said(cancelled)])).toEqual([]);
  });

  it.each(Object.entries(RESTORE))('has words for %s, stopped or not', (_count, counted) => {
    expect(sayingSeven([said(false, counted)])).not.toEqual([]);
    expect(sayingSeven([said(true, counted)])).not.toEqual([]);
  });

  // Its answer has no count of them of their own: the sentence alone says it.
  const SINCE: Record<keyof ChangedSinceCount, ChangedSinceCount> = {
    latest: { latest: SEVEN },
    unsure: { latest: 0, unsure: SEVEN },
  };
  it.each(Object.entries(SINCE))('has words for %s of those changed since', (_count, since) => {
    const counted = (tallies: Tallies) => void (tallies.changedSince = since);
    expect(sayingSeven([said(false, counted)])).not.toEqual([]);
    expect(sayingSeven([said(true, counted)])).not.toEqual([]);
  });

  type Slice = NonNullable<Answer['slices']>[number];
  const SLICE: Record<Exclude<CountOf<Slice>, 'index'>, Partial<Slice>> = {
    restored: { restored: SEVEN },
    failed: { failed: SEVEN },
    unchanged: { unchanged: SEVEN },
    broughtBack: { broughtBack: SEVEN },
    valuesRefused: { valuesRefused: SEVEN },
  };
  it.each(Object.entries(SLICE))('has words for %s of a slice', (_count, counts) => {
    const slice = { index: 1, objectApiName: 'Contact', restored: 0, failed: 0, unchanged: 0 };
    expect(sayingSeven(restoredSliceLines({ slices: [slice] }))).toEqual([]);
    expect(sayingSeven(restoredSliceLines({ slices: [{ ...slice, ...counts }] }))).not.toEqual([]);
  });
});
