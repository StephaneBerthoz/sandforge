import { describe, expect, it } from 'vitest';
import type { RemovalPreviewObject } from '../../src/modules/forge/ForgeRunRemoval.js';
import { heldByAutomationNotes, heldCounted, previewObjectLines } from './previewWords.js';

const COLLEAGUE = '005000000000002AAA';
const INTEGRATION = '005000000000003AAA';

const previewed = (overrides: Partial<RemovalPreviewObject>): RemovalPreviewObject => ({
  objectApiName: 'Account',
  planned: 5,
  toDelete: 0,
  alreadyGone: 0,
  changedSince: 0,
  keptChanged: 0,
  changedBy: {},
  undeletable: 0,
  notVisible: 0,
  unread: 0,
  reasons: [],
  ...overrides,
});

describe('what a preview says of each object, whatever wrote the records', () => {
  it('counts a colleague’s changes apart, names who made them, and what goes from under them', () => {
    const lines = previewObjectLines(
      [
        previewed({
          toDelete: 2,
          changedSince: 3,
          keptChanged: 3,
          keptChangedDuring: 1,
          changedBy: { [INTEGRATION]: 1, [COLLEAGUE]: 2 },
          takenUnderKept: { count: 4, objects: ['Contact'] },
        }),
      ],
      { includeChanged: false, userNames: { [COLLEAGUE]: 'A Colleague' }, of: 'load' },
    );

    expect(lines).toEqual([
      '  Account: 2 to delete, 2 kept, changed since the load, 1 kept, changed by someone else ' +
        'while the load was still writing of 5',
      `      last changed by: A Colleague 2 · ${INTEGRATION} 1`,
      '      what the load wrote under them is deleted all the same: 4 record(s) (Contact)',
    ]);
  });

  it('counts the changed ones among those to delete once they are included', () => {
    expect(
      previewObjectLines([previewed({ toDelete: 5, changedSince: 2 })], {
        includeChanged: true,
        userNames: {},
      }),
    ).toEqual(['  Account: 5 to delete, 2 of them changed since the run of 5']);
  });

  it('ends on what keeps a record it reads as the automation’s, said once for all objects', () => {
    const redatedByAutomation = { count: 2, users: [INTEGRATION] };
    const lines = previewObjectLines(
      [
        previewed({ toDelete: 5, redatedByAutomation }),
        previewed({ objectApiName: 'Contact', toDelete: 5, redatedByAutomation }),
      ],
      { includeChanged: false, userNames: { [INTEGRATION]: 'Data Integration' } },
    );

    expect(lines.filter((line) => line.includes('by Data Integration'))).toHaveLength(2);
    expect(lines.filter((line) => line.startsWith('to keep a record'))).toEqual([lines.at(-1)]);
  });

  it('says what it keeps for records that stay, and which these are', () => {
    expect(
      previewObjectLines(
        [previewed({ toDelete: 3, keptDependents: 2, heldBy: ['Task', 'Case'] })],
        {
          includeChanged: false,
          userNames: {},
        },
      ),
    ).toEqual([
      '  Account: 3 to delete, 2 kept for records that stay (Task, Case) of 5',
      '2 record(s) of the run would be kept for records that stay (Task, Case): ' +
        '--include-changed deletes them, with what was added or changed under them since the ' +
        'run; one that a record older than the run hangs from stays',
    ]);
  });

  it('says of those whose dependents the org would not give that it could not read them, and offers no option for them', () => {
    const reason = 'Kept: the org did not give all the Contact records that hang from them.';

    expect(
      previewObjectLines(
        [
          previewed({
            toDelete: 4,
            keptDependents: 1,
            heldBy: [],
            heldUnread: 1,
            reasons: [reason],
          }),
        ],
        { includeChanged: false, userNames: {} },
      ),
    ).toEqual([
      '  Account: 4 to delete, 1 kept (what hangs from it could not be read) of 5',
      `      ${reason}`,
    ]);
  });

  it('counts none kept for those that stay as none, and an object it could not read as not read', () => {
    const [free, held, unread] = heldCounted([
      previewed({ toDelete: 5 }),
      previewed({ toDelete: 3, keptDependents: 2 }),
      previewed({ unread: 5 }),
    ]);

    expect(free?.keptDependents).toBe(0);
    expect(held?.keptDependents).toBe(2);
    expect(unread).not.toHaveProperty('keptDependents');
  });

  it('names the sweep that takes what only the automation holds, unless it is asked for or none is', () => {
    const objects = [{ heldByAutomation: 2 }, {}, { heldByAutomation: 1 }];

    const [note, ...more] = heldByAutomationNotes(objects, { sweep: false, of: 'load' });
    expect(more).toEqual([]);
    expect(note).toContain('3 record(s) of the load would be kept for records made under them');
    expect(note).toContain('--sweep-list shows them, and what --sweep would delete');
    expect(heldByAutomationNotes(objects, { sweep: true })).toEqual([]);
    expect(heldByAutomationNotes([{}], { sweep: false })).toEqual([]);
  });

  it('says "nothing" of an object it would neither take nor leave any of', () => {
    expect(
      previewObjectLines([previewed({ planned: 0 })], { includeChanged: false, userNames: {} }),
    ).toEqual(['  Account: nothing of 0']);
  });
});
