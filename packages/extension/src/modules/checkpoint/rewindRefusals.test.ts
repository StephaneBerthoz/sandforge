import { describe, expect, it } from 'vitest';

import type { RewindPlan, RewindPlanLeft } from './rewindPlan.js';
import {
  NO_UNDO_LEFT,
  noUndoRefusal,
  recreateRefusal,
  unseenOfPlan,
  unseenRefusal,
} from './rewindRefusals.js';

const left = (
  objectApiName: string,
  reason: RewindPlanLeft['reason'],
  count: number,
): RewindPlanLeft => ({ objectApiName, reason, count, ids: [] });

describe('what a rewind’s first pass is refused for', () => {
  it('says each reason Undo couldn’t bring a record back apart, with its objects and how many', () => {
    const entries = [
      left('OpportunityContactRole', 'noUndoNotAccepted', 2),
      left('Case', 'beforeParentNotAccepted', 3),
    ];
    expect(entries.every(({ reason }) => NO_UNDO_LEFT.has(reason))).toBe(true);

    const refusal = noUndoRefusal(entries);

    expect(refusal.code).toBe('NO_UNDO');
    expect(refusal.message).toMatch(
      /^Undo couldn't bring back 2 OpportunityContactRole record\(s\) .* which stays\. Undo couldn't bring back 3 Case record\(s\) /,
    );
    expect(refusal.message).toMatch(/No record was written\.$/);
  });

  it('counts the records it makes again over the objects it names once each', () => {
    const { code, message } = recreateRefusal([
      left('Account', 'recreateNotAccepted', 1),
      left('Account', 'recreateNotAccepted', 1),
      left('Contact', 'recreateNotAccepted', 4),
    ]);
    expect(code).toBe('RECREATE');
    expect(message).toMatch(/^6 Account, Contact record\(s\) deleted since /);
  });

  it('counts what goes unseen by what the plan deletes, and asks nothing for an object it leaves', () => {
    const unseen = [
      { objectApiName: 'Account', children: ['Task'], records: 9 },
      { objectApiName: 'Contact', children: ['Event'], records: 1 },
    ];
    const plan = {
      objects: [{ objectApiName: 'Account', deleted: 2, withParentDeleted: 1 }],
    } as unknown as RewindPlan;

    const planned = unseenOfPlan({ unseen }, plan);

    expect(planned).toEqual([{ objectApiName: 'Account', children: ['Task'], records: 3 }]);
    expect(unseenRefusal('tester@example.com', planned).message).toContain(
      "Deleting 3 Account record(s) created since also deletes what tester@example.com can't see " +
        'under them in Task',
    );
  });
});
