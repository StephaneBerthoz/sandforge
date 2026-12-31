import { afterEach, describe, expect, it } from 'vitest';
import type { ForgeSweepListing } from '@sandforge/shared';
import { RELAYED_BY_VARIABLE } from '../scriptRunner.js';
import {
  previewEndHeldBack,
  previewStaysLine,
  sweepListLeaves,
  sweepListStaysLine,
} from './previewStays.js';

/** An object of a preview, one record kept for an opportunity that stays. */
const HELD = {
  objectApiName: 'Account',
  planned: 1,
  toDelete: 0,
  alreadyGone: 0,
  keptChanged: 0,
  keptDependents: 1,
  heldBy: ['Opportunity'],
  undeletable: 0,
  notVisible: 0,
  unread: 0,
};
/** What a sweep's list reads, nothing found. */
const LISTING: ForgeSweepListing = { looked: ['Task'], found: [], unread: [], handWork: [] };

afterEach(() => {
  delete process.env[RELAYED_BY_VARIABLE];
});

describe('previewStaysLine', () => {
  it('says how many records stay and why, and leaves out what goes', () => {
    const gone = { ...HELD, objectApiName: 'Contact', planned: 2, toDelete: 2, keptDependents: 0 };

    expect(previewStaysLine('partial', { objects: [gone, HELD] })).toBe(
      'a removal now would end partial, exit 3: 1 record(s) would stay (Account: 1 kept for ' +
        'records that stay (Opportunity))',
    );
  });

  it('says nothing of a removal that would end a success', () => {
    expect(previewStaysLine('success', { objects: [HELD] })).toBeUndefined();
  });

  it('says each thing a Sync run’s removal leaves, a clause each, and what else keeps it from success', () => {
    expect(
      previewStaysLine('partial', {
        giveBack: { objects: [{ objectApiName: 'Account', upTo: 3, keptChanged: 1, unread: 1 }] },
        bringBack: [{ objectApiName: 'Contact', upTo: 1, notComingBack: 2 }],
        also: ['the org may still run a call of the run'],
      }),
    ).toBe(
      'a removal now would end partial, exit 3: 2 record(s) would keep what the run wrote ' +
        '(Account: 2); 2 record(s) the run deleted would not come back (Contact: 2); the org may ' +
        'still run a call of the run',
    );
  });

  it('says apart the records whose values from before are no longer kept, beside those it leaves for another reason', () => {
    const changed = { objectApiName: 'Account', upTo: 3, keptChanged: 1 };

    expect(previewStaysLine('partial', { giveBack: { objects: [changed], notKept: 1200 } })).toBe(
      'a removal now would end partial, exit 3: 1 record(s) would keep what the run wrote ' +
        '(Account: 1); 1200 record(s) would keep what the run wrote, their values from before no ' +
        'longer kept',
    );
  });

  it('counts no duplicate record set kept among the records that stay', () => {
    const set = { ...HELD, objectApiName: 'DuplicateRecordSet' };

    expect(previewStaysLine('partial', { objects: [set, HELD] })).toContain(
      ': 1 record(s) would stay (Account',
    );
  });

  it('names ten objects at most, and says how many more', () => {
    const objects = Array.from({ length: 12 }, (_, n) => ({
      ...HELD,
      objectApiName: `Obj${n}__c`,
    }));
    const line = previewStaysLine('failure', { objects }) ?? '';

    expect(line).toContain('would end in failure, exit 3: 12 record(s) would stay (Obj0__c');
    expect(line).toContain('Obj9__c');
    expect(line).not.toContain('Obj10__c');
    expect(line).toMatch(/; and 2 more object\(s\)\)$/);
  });

  it.each([
    [{ status: 'refused' as const }, 'its sweep would be refused'],
    [{ status: 'partial' as const }, 'its sweep would not take all it is asked to'],
    [
      { status: 'partial' as const, kept: [{ objectApiName: 'Task', keptChanged: 2 }] },
      '2 record(s) its sweep finds would stay (Task: 2 kept, changed since the run)',
    ],
    [
      {
        status: 'partial' as const,
        kept: [
          { objectApiName: 'Account', keptChanged: 0, keptDependents: 1, heldBy: ['Contact'] },
          { objectApiName: 'Asset', keptChanged: 0, refused: 1 },
        ],
      },
      '2 record(s) its sweep finds would stay (Account: 1 kept for records that stay (Contact); ' +
        'Asset: 1 kept (a record that stays points at it))',
    ],
  ])('says what its sweep would leave: %o', (sweep, words) => {
    expect(previewStaysLine('partial', { objects: [], sweep })).toBe(
      `a removal now would end partial, exit 3: ${words}`,
    );
  });

  it('tells the reader of a command that relays it no exit code of this one', () => {
    process.env[RELAYED_BY_VARIABLE] = 'sandforge env plan';

    expect(previewStaysLine('partial', { objects: [HELD] })).toMatch(
      /^a removal now would end partial: 1 record/,
    );
  });
});

describe('previewEndHeldBack', () => {
  it('holds back that line alone, however the script sets it in', () => {
    const line = previewStaysLine('partial', { objects: [HELD] }) ?? '';

    expect(previewEndHeldBack(line)).toBeUndefined();
    expect(previewEndHeldBack(`  ${line}`)).toBeUndefined();
    expect(previewEndHeldBack('  Account: 0 to delete of 1')).toBe('  Account: 0 to delete of 1');
  });
});

describe('sweepListLeaves', () => {
  it('is false of a sweep that would take all it is asked to, or whose end was not read', () => {
    expect(sweepListLeaves(undefined)).toBe(false);
    expect(sweepListLeaves(LISTING)).toBe(false);
    expect(sweepListLeaves({ ...LISTING, wouldEnd: { status: 'success' } })).toBe(false);
    expect(sweepListStaysLine({ ...LISTING, wouldEnd: { status: 'success' } })).toBeUndefined();
  });

  it('is true of one that could not read all it looks at, and says what to do', () => {
    const cut: ForgeSweepListing = {
      ...LISTING,
      wouldEnd: { status: 'partial', notRead: ['EmailMessage', 'Note'] },
    };
    expect(sweepListLeaves(cut)).toBe(true);
    expect(sweepListStaysLine(cut)).toBe(
      'a sweep asked so would end partial, exit 3: it could not read all it looks at ' +
        '(EmailMessage, Note): run the same command again once the org answers',
    );
  });

  it('is true of one that would keep some, and says so; of one refused, whose list said why', () => {
    const keeps: ForgeSweepListing = {
      ...LISTING,
      wouldEnd: { status: 'failure', kept: [{ objectApiName: 'Task', keptChanged: 1 }] },
    };
    const refused: ForgeSweepListing = { ...LISTING, refusal: 'No window.' };

    expect(sweepListLeaves(keeps)).toBe(true);
    expect(sweepListStaysLine(keeps)).toBe(
      'a sweep asked so would end in failure, exit 3: 1 record(s) it finds would stay (Task: 1 ' +
        'kept, changed since the run)',
    );
    expect(sweepListLeaves(refused)).toBe(true);
    expect(sweepListStaysLine({ ...refused, wouldEnd: { status: 'refused' } })).toBeUndefined();
  });

  it('is true of one that would leave a call named with every record gone, said last', () => {
    const goes: ForgeSweepListing = { ...LISTING, wouldEnd: { status: 'success' } };
    const call = ['a call of the run no answer came for would stay named'];

    expect(sweepListLeaves(goes, call)).toBe(true);
    expect(sweepListStaysLine(goes, call)).toBe(
      'a sweep asked so would end partial, exit 3: a call of the run no answer came for would ' +
        'stay named',
    );
    expect(
      sweepListStaysLine({ ...goes, wouldEnd: { status: 'partial', notRead: ['Note'] } }, call),
    ).toContain('run the same command again once the org answers; a call of the run no answer');
    // Where no sweep may run, the line promises none.
    expect(sweepListStaysLine(goes, call, true)).toBe(
      'no command deletes there, and this list ends partial, exit 3: a call of the run no answer ' +
        'came for would stay named',
    );
  });
});
