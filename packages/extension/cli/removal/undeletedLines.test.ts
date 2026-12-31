import { describe, expect, it } from 'vitest';

import { callsUnderwayNotes, overwritesUnderwayWords, undeletedLines } from './undeletedLines.js';

describe('undeletedLines', () => {
  it('says per object what the run deleted that was brought back, and what stays deleted', () => {
    expect(
      undeletedLines([
        {
          objectApiName: 'Contact',
          planned: 4,
          undeleted: 2,
          alreadyBack: 1,
          goneForGood: 1,
          refused: 0,
          reasons: [],
        },
      ]),
    ).toEqual([
      '  Contact: 2 of 4 the run deleted brought back from the recycle bin; 1 back in the org ' +
        'already, 1 gone for good, no longer in the recycle bin or never restored from it',
    ]);
  });

  it('says how many it made again of those the recycle bin gives back no more', () => {
    expect(
      undeletedLines([
        {
          objectApiName: 'AccountContactRelation',
          planned: 3,
          undeleted: 0,
          madeAgain: 2,
          alreadyBack: 1,
          goneForGood: 0,
          refused: 0,
          reasons: [],
        },
      ]),
    ).toEqual([
      '  AccountContactRelation: 0 of 3 the run deleted brought back from the recycle bin; 2 made ' +
        'again under new Ids, 1 back in the org already',
    ]);
  });

  it('says how many the org may still be deleting, and by which call', () => {
    expect(
      undeletedLines([
        {
          objectApiName: 'Contact',
          planned: 250,
          undeleted: 0,
          alreadyBack: 0,
          goneForGood: 0,
          refused: 0,
          underway: 250,
          reasons: ['Bulk API job 750000000000001AAA is still deleting them in the org'],
        },
      ]),
    ).toEqual([
      '  Contact: 0 of 250 the run deleted brought back from the recycle bin; 250 the org may ' +
        'still be deleting, left for the next removal to bring back',
      '      Bulk API job 750000000000001AAA is still deleting them in the org',
    ]);
  });
});

describe('undeletedLines, of what went along with what the run deleted', () => {
  it('says how many of them came back, and which could not be read', () => {
    const lines = undeletedLines([
      {
        objectApiName: 'Account',
        planned: 1,
        undeleted: 1,
        alreadyBack: 0,
        goneForGood: 0,
        refused: 0,
        reasons: [],
        cameAlong: [
          { objectApiName: 'Task', planned: 3, back: 2 },
          { objectApiName: 'Event', planned: 4, back: 0, unread: 'timed out' },
        ],
      },
    ]);

    expect(lines).toEqual([
      '  Account: 1 of 1 the run deleted brought back from the recycle bin',
      '      back with them, of what the org had deleted along with them, whoever made it: ' +
        'Task: 2 of 3',
      '      whether the 4 record(s) of Event deleted along with them came back could not be ' +
        'read: timed out',
    ]);
  });
});

describe('overwritesUnderwayWords', () => {
  it('says how many the org may still be writing, and nothing of none', () => {
    expect(overwritesUnderwayWords({})).toBe('');
    expect(overwritesUnderwayWords({ underway: 250 })).toBe(
      '250 the org may still be writing, left for the next removal to give back',
    );
  });
});

describe('callsUnderwayNotes', () => {
  it('says of each call how many records a removal would leave for the next one, and why', () => {
    const one = {
      call: { objectApiName: 'Contact', ids: ['003000000000001AAA'], at: '2026-12-01T08:00:00Z' },
      why: 'ask again once it has ended',
    };
    expect(callsUnderwayNotes({ deleting: [], overwriting: [] })).toEqual([]);
    expect(callsUnderwayNotes({ deleting: [one], overwriting: [one] })).toEqual([
      '1 Contact record(s) the run was deleting as it stopped would not all come back now, and ' +
        'those left out stay for the next removal: ask again once it has ended',
      '1 Contact record(s) the run was writing over as it stopped would not be given back now, ' +
        'and stay for the next removal: ask again once it has ended',
    ]);
  });
});
