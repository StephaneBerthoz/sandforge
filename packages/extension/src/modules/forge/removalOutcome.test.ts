import { describe, expect, it } from 'vitest';
import type { ForgeUndoObjectResult } from '@sandforge/shared';

import {
  removalAuditObjects,
  removalAuditOutcome,
  removalMark,
  removalMarkSettled,
  removalMarkTakenAlong,
  removalStatus,
  removalStatusWithSweep,
} from './removalOutcome.js';

/** One object's outcome, nothing counted but what a test names. */
function object(overrides: Partial<ForgeUndoObjectResult>): ForgeUndoObjectResult {
  return {
    objectApiName: 'Contact',
    planned: 0,
    deleted: 0,
    alreadyGone: 0,
    keptChanged: 0,
    keptDependents: 0,
    refused: 0,
    heldBy: [],
    unchecked: [],
    reasons: [],
    ...overrides,
  };
}

describe('removalStatusWithSweep', () => {
  it.each(['partial', 'failure', 'refused'] as const)(
    'makes partial a removal that took its records with a sweep that ended %s',
    (status) => {
      expect(removalStatusWithSweep('success', { status })).toBe('partial');
    },
  );

  it('says a sweep stopped part way as a stop', () => {
    expect(removalStatusWithSweep('success', { status: 'cancelled' })).toBe('cancelled');
  });

  it('leaves a success with a sweep that took what it was asked, or none asked', () => {
    expect(removalStatusWithSweep('success', { status: 'success' })).toBe('success');
    expect(removalStatusWithSweep('success', undefined)).toBe('success');
  });

  it.each(['partial', 'failure', 'cancelled'] as const)(
    'leaves a removal that ended %s as it ended, whatever its sweep did',
    (status) => {
      expect(removalStatusWithSweep(status, { status: 'refused' })).toBe(status);
    },
  );
});

describe('removalStatus', () => {
  it('is a success when nothing is left in the org, deleted or found gone', () => {
    expect(removalStatus([object({ deleted: 2 }), object({ alreadyGone: 1 })], false)).toBe(
      'success',
    );
  });

  it('is partial when records went and others stay', () => {
    expect(removalStatus([object({ deleted: 2 }), object({ keptDependents: 1 })], false)).toBe(
      'partial',
    );
  });

  it('is a failure when records stay and none was deleted', () => {
    expect(removalStatus([object({ refused: 1 }), object({ alreadyGone: 1 })], false)).toBe(
      'failure',
    );
  });

  it('is a success when it kept only a set of records alike, nobody’s record, and is not when the org refused one', () => {
    const contacts = object({ deleted: 2 });
    const set = (more: Partial<ForgeUndoObjectResult>) =>
      object({ objectApiName: 'DuplicateRecordSet', planned: 1, ...more });

    expect(removalStatus([contacts, set({ keptChanged: 1 })], false)).toBe('success');
    expect(removalStatus([contacts, set({ keptDependents: 1 })], false)).toBe('success');
    expect(removalStatus([contacts, set({ refused: 1 })], false)).toBe('partial');
  });

  it('is cancelled when it was stopped, whatever it did by then', () => {
    expect(removalStatus([object({ deleted: 3 })], true)).toBe('cancelled');
  });

  it('is no success while records the removal could not see may be in the org', () => {
    expect(removalStatus([object({ deleted: 2, notVisible: 1 })], false)).toBe('partial');
    expect(removalStatus([object({ alreadyGone: 1, notVisible: 1 })], false)).toBe('failure');
  });
});

describe('removalAuditOutcome', () => {
  it('records a removal the user stopped as cancelled, whether or not it had deleted anything', () => {
    // Recorded as partial, or failed when nothing had gone: the trail read
    // the user's stop as the org's refusal.
    expect(removalAuditOutcome({ status: 'cancelled' })).toBe('cancelled');
  });

  it('records any other removal as it ended', () => {
    expect(removalAuditOutcome({ status: 'partial' })).toBe('partial');
    expect(removalAuditOutcome({ status: 'failure' })).toBe('failure');
    expect(removalAuditOutcome({ status: 'success' })).toBe('success');
  });
});

describe('removalAuditObjects', () => {
  it('counts per object what was deleted and what the org refused, and leaves out the rest', () => {
    expect(
      removalAuditObjects([
        object({ objectApiName: 'Contact', deleted: 2, refused: 1 }),
        object({ objectApiName: 'Account', keptDependents: 1 }),
      ]),
    ).toEqual([{ objectApiName: 'Contact', created: 0, updated: 0, deleted: 2, failed: 1 }]);
  });

  it('counts the records a stopped removal never reached as not sent, an object it never got to too', () => {
    expect(
      removalAuditObjects([
        object({ objectApiName: 'Contact', planned: 5, deleted: 3, notReached: 2 }),
        object({ objectApiName: 'Account', planned: 1, notReached: 1 }),
      ]),
    ).toEqual([
      { objectApiName: 'Contact', created: 0, updated: 0, deleted: 3, failed: 0, notSent: 2 },
      { objectApiName: 'Account', created: 0, updated: 0, deleted: 0, failed: 0, notSent: 1 },
    ]);
  });
});

describe('removalMark', () => {
  it('sums, over the objects, what went each way, dated by the end of the removal', () => {
    expect(
      removalMark(
        {
          status: 'partial',
          finishedAt: '2026-09-24T10:00:00.000Z',
          objects: [
            object({ deleted: 2, alreadyGone: 1, keptChanged: 1 }),
            object({ keptDependents: 2, refused: 1 }),
          ],
        },
        7,
      ),
    ).toEqual({
      removedAt: '2026-09-24T10:00:00.000Z',
      deleted: 2,
      alreadyGone: 1,
      kept: 3,
      refused: 1,
    });
  });

  it('adds what a removal of what was left took to what the earlier ones took, and says what it left', () => {
    // The first removal deleted 249 records and kept 24; the second took them.
    const earlier = {
      removedAt: '2026-09-29T15:51:27.295Z',
      deleted: 249,
      alreadyGone: 0,
      kept: 24,
      refused: 0,
    };

    expect(
      removalMark(
        {
          status: 'success',
          finishedAt: '2026-09-29T16:10:00.000Z',
          objects: [object({ deleted: 22, alreadyGone: 1 }), object({ deleted: 1 })],
        },
        24,
        earlier,
      ),
    ).toEqual({
      removedAt: '2026-09-29T16:10:00.000Z',
      deleted: 272,
      alreadyGone: 1,
      kept: 0,
      refused: 0,
    });
  });

  it('counts a cancelled removal with the others, and what it did not reach', () => {
    // A partial removal deleted 5 and kept 4; the next, set to take those 4,
    // deleted 1 and was cancelled; the last took the other 3.
    const partial = {
      removedAt: '2026-09-30T09:00:00.000Z',
      deleted: 5,
      alreadyGone: 0,
      kept: 4,
      refused: 0,
    };
    const cancelled = removalMark(
      {
        status: 'cancelled',
        finishedAt: '2026-09-30T09:10:00.000Z',
        objects: [object({ planned: 2, deleted: 1 })],
      },
      4,
      partial,
    );

    expect(cancelled).toEqual({
      removedAt: '2026-09-30T09:10:00.000Z',
      deleted: 6,
      alreadyGone: 0,
      kept: 0,
      refused: 0,
      notReached: 3,
    });
    expect(
      removalMark(
        {
          status: 'success',
          finishedAt: '2026-09-30T09:20:00.000Z',
          objects: [object({ deleted: 1 }), object({ deleted: 2 })],
        },
        3,
        cancelled,
      ),
    ).toEqual({
      removedAt: '2026-09-30T09:20:00.000Z',
      deleted: 9,
      alreadyGone: 0,
      kept: 0,
      refused: 0,
    });
  });

  it('counts what a removal that deleted nothing found gone', () => {
    expect(
      removalMark(
        {
          status: 'failure',
          finishedAt: '2026-09-30T09:00:00.000Z',
          objects: [object({ alreadyGone: 2, refused: 1 })],
        },
        3,
      ),
    ).toEqual({
      removedAt: '2026-09-30T09:00:00.000Z',
      deleted: 0,
      alreadyGone: 2,
      kept: 0,
      refused: 1,
    });
  });

  it('tells what a cancel did not reach against the platform copies too, which the run records do not count', () => {
    // A clone of 6 records whose quote the platform copied 2 lines onto: the
    // removal took the 4 quote lines, the platform's 2 among them, and was
    // stopped before the 4 other records of the run.
    const mark = removalMark(
      {
        status: 'cancelled',
        finishedAt: '2026-09-30T09:00:00.000Z',
        objects: [
          object({ objectApiName: 'QuoteLineItem', planned: 4, platformCopies: 2, deleted: 4 }),
          object({ objectApiName: 'Quote', planned: 4, notReached: 4 }),
        ],
      },
      6,
    );

    expect(mark).toEqual({
      removedAt: '2026-09-30T09:00:00.000Z',
      deleted: 4,
      alreadyGone: 0,
      kept: 0,
      refused: 0,
      notReached: 4,
    });
  });

  it('says what the removal could not see, which a cancel did not leave unreached', () => {
    expect(
      removalMark(
        {
          status: 'cancelled',
          finishedAt: '2026-09-30T09:00:00.000Z',
          objects: [object({ deleted: 2, notVisible: 1 })],
        },
        5,
      ),
    ).toEqual({
      removedAt: '2026-09-30T09:00:00.000Z',
      deleted: 2,
      alreadyGone: 0,
      kept: 0,
      refused: 0,
      notReached: 2,
      notVisible: 1,
    });
  });

  it('leaves no mark for a removal that took no record, whether it ended or was cancelled', () => {
    for (const status of ['failure', 'cancelled'] as const) {
      expect(
        removalMark(
          { status, finishedAt: '2026-09-30T09:00:00.000Z', objects: [object({ refused: 1 })] },
          3,
        ),
      ).toBeUndefined();
    }
  });

  describe('of a run that filled relations it did not make', () => {
    const at = '2026-12-29T10:00:00.000Z';
    const relations = (given: number, keptChanged: number, alreadyEmpty = 0) => ({
      planned: given + keptChanged + alreadyEmpty,
      givenBack: given,
      alreadyEmpty,
      keptChanged,
      refused: 0,
      reasons: [],
    });
    const none = { deleted: 0, alreadyGone: 0, kept: 0, refused: 0 };

    it('says how many are left with what the run filled, and marks a run that had no record to take', () => {
      expect(
        removalMark(
          { status: 'partial', finishedAt: at, objects: [], relations: relations(1, 1) },
          0,
        ),
      ).toEqual({ removedAt: at, ...none, relationsLeft: 1 });
      expect(
        removalMark(
          { status: 'success', finishedAt: at, objects: [], relations: relations(0, 0, 2) },
          0,
        ),
      ).toEqual({ removedAt: at, ...none, relationsLeft: 0 });
    });

    it('leaves no mark for a removal that kept them all and took no record', () => {
      expect(
        removalMark(
          { status: 'partial', finishedAt: at, objects: [], relations: relations(0, 2) },
          0,
        ),
      ).toBeUndefined();
    });

    it('keeps what the last removal left of them when one read none, taken along or settled', () => {
      const earlier = { removedAt: at, ...none, kept: 2, relationsLeft: 3 };

      expect(
        removalMark(
          { status: 'success', finishedAt: at, objects: [object({ deleted: 2 })] },
          2,
          earlier,
        ),
      ).toMatchObject({ kept: 0, relationsLeft: 3 });
      expect(removalMarkSettled({ finishedAt: at, objects: [] }, earlier)).toMatchObject({
        relationsLeft: 3,
      });
      expect(removalMarkTakenAlong(earlier, 2, 0, at)).toMatchObject({
        deleted: 2,
        relationsLeft: 3,
      });
    });
  });

  describe('of a removal that took every record the run created again', () => {
    /** The removal before it found the run's three records gone: a rewind had deleted them. */
    const earlier = {
      removedAt: '2026-09-30T08:00:00.000Z',
      deleted: 0,
      alreadyGone: 3,
      kept: 0,
      refused: 0,
    };

    it('counts afresh what it took, never adding it to what the earlier removals took', () => {
      expect(
        removalMark(
          {
            status: 'success',
            finishedAt: '2026-09-30T10:00:00.000Z',
            objects: [object({ deleted: 3 })],
          },
          3,
          earlier,
          true,
        ),
      ).toEqual({
        removedAt: '2026-09-30T10:00:00.000Z',
        deleted: 3,
        alreadyGone: 0,
        kept: 0,
        refused: 0,
      });
      // Taking what was left, it adds to them.
      expect(
        removalMark(
          {
            status: 'success',
            finishedAt: '2026-09-30T10:00:00.000Z',
            objects: [object({ deleted: 3 })],
          },
          3,
          earlier,
        ),
      ).toMatchObject({ deleted: 3, alreadyGone: 3 });
    });

    it('marks the run though it took none, every record kept as changed since, so they stay offered', () => {
      const mark = removalMark(
        {
          status: 'failure',
          finishedAt: '2026-09-30T10:00:00.000Z',
          objects: [object({ keptChanged: 3 })],
        },
        3,
        earlier,
        true,
      );

      expect(mark).toEqual({
        removedAt: '2026-09-30T10:00:00.000Z',
        deleted: 0,
        alreadyGone: 0,
        kept: 3,
        refused: 0,
      });
    });

    it('leaves the run as it found it when stopped before it settled any record', () => {
      expect(
        removalMark(
          { status: 'cancelled', finishedAt: '2026-09-30T10:00:00.000Z', objects: [] },
          3,
          earlier,
          true,
        ),
      ).toBeUndefined();
    });
  });
});

describe('removalMarkSettled', () => {
  // A removal that read again the duplicate record set the last one kept,
  // the run's own records all gone, and found it no longer there: marked by
  // nothing, the run stayed offered for it.
  const earlier = {
    removedAt: '2026-11-13T21:00:00.000Z',
    deleted: 54,
    alreadyGone: 0,
    kept: 1,
    refused: 0,
  };

  it('keeps what the removals before took, and replaces what the last one left by what this one left', () => {
    expect(
      removalMarkSettled({ finishedAt: '2026-11-14T09:00:00.000Z', objects: [] }, earlier),
    ).toEqual({
      removedAt: '2026-11-14T09:00:00.000Z',
      deleted: 54,
      alreadyGone: 0,
      kept: 0,
      refused: 0,
    });
  });

  it('says what it found and could not take, which leaves the run offered for it', () => {
    expect(
      removalMarkSettled(
        {
          finishedAt: '2026-11-14T09:00:00.000Z',
          objects: [object({ objectApiName: 'DuplicateRecordSet', planned: 1, refused: 1 })],
        },
        earlier,
      ),
    ).toMatchObject({ deleted: 54, kept: 0, refused: 1 });
  });
});

describe('removalMarkTakenAlong', () => {
  const removedAt = '2026-11-14T09:00:00.000Z';
  const earlier = {
    removedAt: '2026-11-13T21:00:00.000Z',
    deleted: 5,
    alreadyGone: 1,
    kept: 2,
    refused: 1,
    notReached: 3,
  };

  it('marks a part no removal was asked for once none of its records is left, and not before', () => {
    expect(removalMarkTakenAlong(undefined, 2, 1, removedAt)).toBeUndefined();
    expect(removalMarkTakenAlong(undefined, 2, 0, removedAt)).toEqual({
      removedAt,
      deleted: 2,
      alreadyGone: 0,
      kept: 0,
      refused: 0,
    });
  });

  it('counts them deleted, and no more among those the last removal of the part left', () => {
    expect(removalMarkTakenAlong(earlier, 2, 4, removedAt)).toEqual({
      removedAt,
      deleted: 7,
      alreadyGone: 1,
      kept: 0,
      refused: 1,
      notReached: 3,
    });
    expect(removalMarkTakenAlong(earlier, 6, 0, removedAt)).toEqual({
      removedAt,
      deleted: 11,
      alreadyGone: 1,
      kept: 0,
      refused: 0,
    });
  });
});
