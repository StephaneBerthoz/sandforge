import { beforeEach, describe, expect, it } from 'vitest';

import { ConfigStore } from '../../core/storage/ConfigStore.js';
import { InMemoryConfigStoreBackend } from '../../test/InMemoryConfigStoreBackend.js';
import type {
  MaskingCheckpoint,
  MaskingRunKept,
  MaskingWritingMark,
} from './MaskingCheckpointStore.js';
import {
  rebuiltCheckpoint,
  snapshotsOfRuns,
  type LeftOfRuns,
  type SnapshotOfRun,
} from './maskingRebuilt.js';

const ORG = { orgId: 'org-1', templateId: 'tpl-1' };
const RUN: MaskingRunKept = {
  fingerprint: 'a'.repeat(64),
  objects: ['Contact', 'Lead'],
  snapshot: true,
};
const FROM_FIRST = [
  { objectApiName: 'Contact', done: false, refused: [] },
  { objectApiName: 'Lead', done: false, refused: [] },
];

function idOf(n: number): string {
  return `003${String(n).padStart(12, '0')}`;
}

/** Where run `id` stopped: its contacts read to the 200th, its leads not begun. */
function placeOf(id: string, over: Partial<MaskingCheckpoint> = {}): MaskingCheckpoint {
  return {
    ...ORG,
    id,
    snapshot: true,
    fingerprint: RUN.fingerprint,
    savedAt: '2026-12-13T10:00:00.000Z',
    objects: [
      { objectApiName: 'Contact', done: false, afterId: idOf(200), refused: [idOf(7)] },
      { objectApiName: 'Lead', done: false, refused: [] },
    ],
    ...over,
  };
}

/** The note run `runId` left as it began writing. */
function markOf(runId: string, over: Partial<MaskingWritingMark> = {}): MaskingWritingMark {
  return {
    ...ORG,
    runId,
    startedAt: '2026-12-13T10:00:00.000Z',
    writer: { pid: 1717, hostStartedAt: '2000-01-01T00:00:00.000Z' },
    journal: 'none',
    ...over,
  };
}

/** The snapshots of the runs given, each saying what its run is unless `run` is left out. */
function snapshots(...taken: Array<Partial<SnapshotOfRun> & { runId: string }>) {
  return {
    taken: taken.map((each) => ({
      takenAt: '2026-12-13T09:00:00.000Z',
      leftUnsaid: true,
      run: RUN,
      ...each,
    })),
    has: (runId: string) => taken.some((each) => each.runId === runId),
  };
}

function left(over: Partial<LeftOfRuns>): LeftOfRuns {
  return { ...ORG, marks: [], unreadRuns: [], snapshots: snapshots(), ...over };
}

describe('where a masking run stopped, made again from what is left of it', () => {
  it('takes a journal at its word up to its last line that reads, once every restore was told of its run', () => {
    const made = rebuiltCheckpoint(
      left({
        journal: { runId: 'run-1', checkpoint: placeOf('run-1'), restoresTold: true },
        marks: [markOf('run-1', { run: RUN })],
        snapshots: snapshots({ runId: 'run-1' }),
      }),
    );

    expect(made).toEqual({
      runId: 'run-1',
      checkpoint: { ...placeOf('run-1'), rebuilt: true },
    });
  });

  it('starts from the first record of a journal a restore may have gone by, its names and its history kept', () => {
    const history = {
      purge: true as const,
      pending: [{ objectApiName: 'Contact', ids: [idOf(3)] }],
    };
    const made = rebuiltCheckpoint(
      left({
        journal: {
          runId: 'run-1',
          checkpoint: placeOf('run-1', { namesGiven: 'AAAA', history }),
          restoresTold: false,
        },
        snapshots: snapshots({ runId: 'run-1' }),
      }),
    );

    expect(made?.checkpoint).toMatchObject({
      objects: FROM_FIRST,
      namesGiven: 'AAAA',
      history,
    });
    expect(made?.checkpoint?.objects).toEqual(FROM_FIRST);
  });

  it('says a journal whose lines had every record masked leaves nothing, unless another run stopped', () => {
    const done = { runId: 'run-1', restoresTold: true };

    expect(rebuiltCheckpoint(left({ journal: done, marks: [markOf('run-1')] }))).toEqual({
      runId: 'run-1',
    });
    expect(
      rebuiltCheckpoint(
        left({
          journal: done,
          marks: [markOf('run-1'), markOf('run-2', { run: RUN })],
          snapshots: snapshots({ runId: 'run-2' }),
        }),
      ),
    ).toMatchObject({ runId: 'run-2', checkpoint: { objects: FROM_FIRST } });
    // Not told of the restores, it is no proof that nothing is left.
    expect(rebuiltCheckpoint(left({ journal: { ...done, restoresTold: false } }))).toBeUndefined();
  });

  it('goes on from where a run stopped when the last to write was carrying it on', () => {
    const made = rebuiltCheckpoint(
      left({
        kept: placeOf('run-1'),
        marks: [markOf('run-2', { carriesOn: 'run-1', run: RUN })],
        snapshots: snapshots({ runId: 'run-1' }),
      }),
    );

    expect(made?.checkpoint).toEqual({ ...placeOf('run-1'), rebuilt: true });
  });

  it('starts the last run to write from its first record, and not a run before it that stopped', () => {
    const later = { ...RUN, fingerprint: 'b'.repeat(64), purge: true as const };
    const made = rebuiltCheckpoint(
      left({
        kept: placeOf('run-1'),
        marks: [
          markOf('run-3', { startedAt: '2026-12-15T10:00:00.000Z', run: later }),
          markOf('run-2', { startedAt: '2026-12-14T10:00:00.000Z', run: RUN }),
        ],
        snapshots: snapshots({ runId: 'run-1' }, { runId: 'run-2' }, { runId: 'run-3' }),
      }),
    );

    expect(made).toEqual({
      runId: 'run-3',
      checkpoint: {
        ...ORG,
        id: 'run-3',
        snapshot: true,
        fingerprint: later.fingerprint,
        savedAt: '2026-12-15T10:00:00.000Z',
        objects: FROM_FIRST,
        history: { purge: true, pending: [] },
        rebuilt: true,
      },
    });
  });

  it('reads what a run is in its snapshot when its note does not read, or does not say it', () => {
    const rules = [{ fieldPattern: 'Contact.Email', ruleType: 'hash', description: '' }];
    const held = snapshots({ runId: 'run-2', run: { ...RUN, rules } });

    for (const notes of [{ unreadRuns: ['run-2'] }, { marks: [markOf('run-2')] }]) {
      expect(rebuiltCheckpoint(left({ ...notes, snapshots: held }))?.checkpoint).toMatchObject({
        id: 'run-2',
        objects: FROM_FIRST,
        rules,
      });
    }
  });

  it('takes the last snapshot whose run did not say how it ended when no note is left', () => {
    const taken = snapshots(
      { runId: 'run-1', takenAt: '2026-12-12T09:00:00.000Z' },
      { runId: 'run-2', takenAt: '2026-12-13T09:00:00.000Z' },
      { runId: 'run-3', takenAt: '2026-12-14T09:00:00.000Z', leftUnsaid: false },
    );

    expect(rebuiltCheckpoint(left({ snapshots: taken }))?.runId).toBe('run-2');
  });

  it('starts a run that kept no value first with no snapshot, and none whose snapshot is gone', () => {
    const none = { ...RUN, snapshot: false };
    expect(rebuiltCheckpoint(left({ marks: [markOf('run-1', { run: none })] }))).toMatchObject({
      checkpoint: { id: 'run-1', snapshot: false },
    });
    expect(rebuiltCheckpoint(left({ marks: [markOf('run-1', { run: RUN })] }))).toBeUndefined();
    // The next place is one it can hold to.
    expect(
      rebuiltCheckpoint(
        left({
          kept: placeOf('run-0'),
          marks: [markOf('run-1', { run: RUN })],
          snapshots: snapshots({ runId: 'run-0' }),
        }),
      )?.checkpoint,
    ).toMatchObject({ id: 'run-0', rebuilt: true });
  });

  it('makes nothing of nothing', () => {
    expect(rebuiltCheckpoint(left({ marks: [markOf('run-1')], unreadRuns: ['run-2'] }))).toBe(
      undefined,
    );
  });
});

describe('the snapshots kept of the runs of a template on an org', () => {
  let config: ConfigStore;

  beforeEach(() => {
    config = new ConfigStore(new InMemoryConfigStoreBackend());
    config.initialize();
  });

  /** Keep the snapshot of run `runId`, as a masking keeps it. */
  function keep(runId: string, over: Record<string, unknown> = {}, id = runId): void {
    const { masking, ...rest } = over;
    config.set(
      `backup:${id}-snapshot`,
      {
        orgId: 'org-1',
        timestamp: '2026-12-13T09:00:00.000Z',
        masking: {
          runId,
          templateId: 'tpl-1',
          templateName: 'T',
          rules: [],
          run: RUN,
          leftUnsaid: true,
          ...(masking as Record<string, unknown> | undefined),
        },
        ...rest,
      },
      'backups',
    );
  }

  it('reads those of the template on the org, whole, each with what its run is when it says it', () => {
    keep('run-1');
    keep('run-2', { masking: { leftUnsaid: undefined, run: { fingerprint: 'no' } } });
    keep('run-3', { orgId: 'org-2' });
    keep('run-4', { masking: { templateId: 'tpl-2' } });
    keep('run-5', { partial: true });
    keep('run-6', {}, 'run-7');
    config.set('backup:run-8-snapshot', { orgId: 'org-1' }, 'backups');
    config.set('backup:op-1', { orgId: 'org-1' }, 'backups');

    const { taken, has } = snapshotsOfRuns(config, 'org-1', 'tpl-1');

    expect(taken).toEqual([
      { runId: 'run-1', takenAt: '2026-12-13T09:00:00.000Z', run: RUN, leftUnsaid: true },
      { runId: 'run-2', takenAt: '2026-12-13T09:00:00.000Z', leftUnsaid: false },
    ]);
    expect(has('run-8')).toBe(true);
    expect(has('run-9')).toBe(false);
  });
});
