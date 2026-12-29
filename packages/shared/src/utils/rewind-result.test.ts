import { describe, expect, it } from 'vitest';
import { keptByUser, rewindWroteNothing } from './rewind-result.js';

const NONE = { deleted: [], restored: [], undeleted: [] };

describe('rewindWroteNothing', () => {
  it('says an act that deleted, gave back, brought back and made again nothing wrote nothing', () => {
    expect(rewindWroteNothing(NONE)).toBe(true);
    expect(
      rewindWroteNothing({
        deleted: [
          {
            objectApiName: 'Case',
            planned: 2,
            deleted: 0,
            alreadyGone: 2,
            keptChanged: 0,
            keptDependents: 0,
            refused: 0,
            heldBy: [],
            unchecked: [],
            reasons: [],
          },
        ],
        restored: [],
        undeleted: [
          {
            objectApiName: 'Account',
            planned: 1,
            undeleted: 0,
            alreadyBack: 1,
            goneForGood: 0,
            refused: 0,
            reasons: [],
          },
        ],
        files: { unlinked: 0, relinked: 0, linksUpdated: 0, linksRefused: 1 },
      }),
    ).toBe(true);
  });

  it('says an act wrote once it deleted, gave back, brought back, made again or relinked one record', () => {
    expect(
      rewindWroteNothing({
        ...NONE,
        restored: [
          {
            objectApiName: 'Account',
            planned: 1,
            restored: 0,
            restoredWithout: 1,
            keptChanged: 0,
            alreadyGone: 0,
            refused: 0,
            notKept: 0,
            reasons: [],
          },
        ],
      }),
    ).toBe(false);
    expect(
      rewindWroteNothing({
        ...NONE,
        recreated: [{ objectApiName: 'Contact', planned: 1, created: 1, refused: 0, reasons: [] }],
      }),
    ).toBe(false);
    expect(
      rewindWroteNothing({
        ...NONE,
        files: { unlinked: 0, relinked: 1, linksUpdated: 0, linksRefused: 0 },
      }),
    ).toBe(false);
  });
});

describe('keptByUser', () => {
  it('groups the records an undo left by object and by who last changed them, those nobody is named for apart', () => {
    expect(
      keptByUser([
        {
          objectApiName: 'Account',
          count: 3,
          records: [
            { id: 'a1', by: 'u1' },
            { id: 'a2', by: 'u2' },
            { id: 'a3', by: 'u1' },
          ],
        },
        { objectApiName: 'Task', count: 60, records: [{ id: 't1' }] },
      ]),
    ).toEqual([
      { objectApiName: 'Account', by: 'u1', ids: ['a1', 'a3'] },
      { objectApiName: 'Account', by: 'u2', ids: ['a2'] },
      { objectApiName: 'Task', ids: ['t1'] },
    ]);
  });
});
