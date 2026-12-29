import { describe, expect, it } from 'vitest';
import {
  PREVIEW_BACK_UNREAD,
  PREVIEW_GIVEN_BACK_UNREAD,
  PREVIEW_UNREAD,
  removalPreviewJson,
  removalPreviewLines,
  type RunRemovalPreview,
} from './previewRemoval.js';

/** What a removal would do with one object, nothing kept. */
const object = (objectApiName: string, planned: number) => ({
  objectApiName,
  planned,
  toDelete: planned,
  alreadyGone: 0,
  keptChanged: 0,
  changedSince: 0,
  undeletable: 0,
  notVisible: 0,
  unread: 0,
  changedBy: {},
  reasons: [],
});

/** A Sync run's preview: an account to delete, two to give back, one to bring back. */
const SYNC_PREVIEW: RunRemovalPreview = {
  planned: 1,
  objects: [object('Account', 1)],
  userNames: {},
  giveBack: {
    objects: [{ objectApiName: 'Account', upTo: 2 }],
    notKept: 1,
    keptUntil: '2027-01-21',
  },
  bringBack: [{ objectApiName: 'Contact', upTo: 1 }],
};

describe('removalPreviewLines', () => {
  it('says first what a Sync removal brings back, at most, and gives back, then what it deletes', () => {
    const notes = [PREVIEW_GIVEN_BACK_UNREAD, PREVIEW_BACK_UNREAD];
    expect(removalPreviewLines(SYNC_PREVIEW, [], notes, false)).toEqual([
      'preview: what a removal would do; nothing was written',
      '  Contact: up to 1 the run deleted to bring back from the bin',
      '  Account: 2 of 2 to give back their values from before the run',
      '  values from before no longer kept: 1 record(s) the run wrote over keep its values',
      '  values from before kept until 2027-01-21',
      '  Account: 1 to delete of 1',
      ...notes,
    ]);
  });

  it('counts apart what the run deleted that Salesforce brings back no more', () => {
    const lines = removalPreviewLines(
      {
        ...SYNC_PREVIEW,
        bringBack: [
          { objectApiName: 'Case', upTo: 0, notComingBack: 2 },
          { objectApiName: 'Contact', upTo: 3, notComingBack: 1 },
        ],
      },
      [],
      [],
      false,
    );

    expect(lines.slice(1, 4)).toEqual([
      '  Case: 2 the run deleted that Salesforce brings back no more, deleted before a record ' +
        'they hang from or name',
      '  Contact: up to 3 the run deleted to bring back from the bin',
      '  Contact: 1 the run deleted that Salesforce brings back no more, deleted before a ' +
        'record they hang from or name',
    ]);
  });

  it('says of what it gives back who changed what stays, and who it reads as the automation', () => {
    const lines = removalPreviewLines(
      {
        ...SYNC_PREVIEW,
        userNames: { '005A': 'A colleague' },
        giveBack: {
          objects: [
            {
              objectApiName: 'Account',
              upTo: 9,
              toGiveBack: 7,
              changedSince: 2,
              keptChanged: 2,
              keptChangedDuring: 1,
              changedBy: { '005A': 2 },
              redatedByAutomation: { count: 4, users: ['005B'] },
              alreadyGone: 0,
              unread: 0,
              reasons: [],
            },
          ],
          notKept: 0,
        },
      },
      [],
      [],
      false,
    );

    expect(lines.slice(2)).toEqual([
      '  Account: 7 of 9 to give back their values from before the run; 1 left as they are, ' +
        'changed since the run, 1 left as they are, changed by someone else while the run was ' +
        'still writing',
      '      last changed by: A colleague 2',
      expect.stringContaining('4 last changed as the run wrote by 005B'),
      '  Account: 1 to delete of 1',
      expect.stringMatching(/^to keep a record read as the target's automation's/),
    ]);
  });

  it('says of what it gives back how many the org may still be writing over', () => {
    const lines = removalPreviewLines(
      {
        ...SYNC_PREVIEW,
        giveBack: {
          objects: [{ objectApiName: 'Account', upTo: 5, toGiveBack: 3, underway: 2 }],
          notKept: 0,
        },
      },
      [],
      [],
      false,
    );

    expect(lines[2]).toBe(
      '  Account: 3 of 5 to give back their values from before the run; 2 the org may still be ' +
        'writing, left for the next removal to give back',
    );
  });

  it('says nothing of giving back for a seed, which only creates', () => {
    const lines = removalPreviewLines(
      { planned: 1, objects: [object('Contact', 1)], userNames: {} },
      [],
      [PREVIEW_UNREAD],
      false,
    );

    expect(lines).toEqual([
      'preview: what a removal would do; nothing was written',
      '  Contact: 1 to delete of 1',
      PREVIEW_UNREAD,
    ]);
  });

  it('says what a removal would be refused for, by its code', () => {
    const lines = removalPreviewLines(
      SYNC_PREVIEW,
      [{ code: 'PRODUCTION_TARGET', message: 'PROD is a production org.' }],
      [],
      false,
    );

    expect(lines).toContain(
      'a removal would be refused (PRODUCTION_TARGET): PROD is a production org.',
    );
  });
});

describe('removalPreviewJson', () => {
  it('names the script it previews, a seed unless told, and the counts under preview', () => {
    const answer = {
      summary: 'run.json',
      target: 'TGT',
      includeChanged: false,
      preview: SYNC_PREVIEW,
      refusals: [],
      notes: [],
      elapsedMs: 3,
      sent: 7,
    };

    expect(JSON.parse(removalPreviewJson(answer))).toMatchObject({
      tool: 'sandforge-seed',
      action: 'remove-preview',
    });
    expect(JSON.parse(removalPreviewJson({ ...answer, tool: 'sandforge-sync' }))).toMatchObject({
      tool: 'sandforge-sync',
      action: 'remove-preview',
      preview: {
        giveBack: { objects: [{ objectApiName: 'Account', upTo: 2 }], notKept: 1 },
        bringBack: [{ objectApiName: 'Contact', upTo: 1 }],
      },
      refusals: [],
      refusalCodes: [],
      apiRequests: { sent: 7 },
    });
  });
});
