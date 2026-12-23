import { describe, expect, it } from 'vitest';
import {
  PREVIEW_BACK_UNREAD,
  PREVIEW_UNREAD,
  previewNextLine,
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
  it('says first what a Sync removal brings back and gives back, at most, then what it deletes', () => {
    expect(removalPreviewLines(SYNC_PREVIEW, [], [PREVIEW_BACK_UNREAD], false)).toEqual([
      'preview: what a removal would do; nothing was written',
      '  Contact: up to 1 the run deleted to bring back from the bin',
      '  Account: up to 2 to give back their values from before the run, fewer if changed since',
      '  values from before no longer kept: 1 record(s) the run wrote over keep its values',
      '  values from before kept until 2027-01-21',
      '  Account: 1 to delete of 1',
      PREVIEW_BACK_UNREAD,
    ]);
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

describe('previewNextLine', () => {
  it('names the command that takes the run back: the same one without --preview', () => {
    expect(previewNextLine([])).toBe('the same command without --preview takes the run back');
  });

  it('asks first for what each refusal says, which a flag of the removal answers', () => {
    expect(
      previewNextLine([{ code: 'AUTOMATION_NOT_ACCEPTED', message: 'give --accept-automation' }]),
    ).toBe(
      'the same command without --preview takes the run back, once each refusal above is ' +
        'answered as it says',
    );
  });

  it('names none in a production org, whose refusal no flag answers', () => {
    expect(
      previewNextLine([{ code: 'PRODUCTION_TARGET', message: 'PROD is a production org.' }]),
    ).toBeUndefined();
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
