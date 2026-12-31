import { describe, expect, it } from 'vitest';
import {
  previewedRemovalStatus,
  previewedResult,
  takenByRemoval,
  type PreviewedObject,
} from './previewedRemoval.js';
import { removalStatus } from './removalOutcome.js';

/** What a preview says of `planned` records of one object, all to delete unless said otherwise. */
const previewed = (over: Partial<PreviewedObject> = {}): PreviewedObject => ({
  objectApiName: 'Account',
  planned: 2,
  toDelete: 2,
  alreadyGone: 0,
  keptChanged: 0,
  undeletable: 0,
  notVisible: 0,
  unread: 0,
  ...over,
});

describe('previewedRemovalStatus', () => {
  it('is a success when every record would go, or is gone already', () => {
    expect(previewedRemovalStatus([])).toBe('success');
    expect(previewedRemovalStatus([previewed()])).toBe('success');
    expect(previewedRemovalStatus([previewed({ toDelete: 0, alreadyGone: 2 })])).toBe('success');
  });

  it.each<[string, Partial<PreviewedObject>]>([
    ['changed since the run', { keptChanged: 1 }],
    ['held by a record that stays', { keptDependents: 1, heldBy: ['Opportunity'] }],
    ['the user may not delete', { undeletable: 1 }],
    ['out of the user’s sight', { notVisible: 1 }],
    ['that could not be read', { unread: 1 }],
  ])('is partial for a record %s, and a failure when nothing would go', (_why, left) => {
    expect(previewedRemovalStatus([previewed({ toDelete: 1, ...left })])).toBe('partial');
    expect(previewedRemovalStatus([previewed({ planned: 1, toDelete: 0, ...left })])).toBe(
      'failure',
    );
  });

  it('counts no duplicate record set kept against it, as the removal counts none', () => {
    const set = previewed({ objectApiName: 'DuplicateRecordSet', toDelete: 1, keptChanged: 1 });

    expect(previewedRemovalStatus([set])).toBe('success');
  });

  it('is no success while it would leave a relation the run filled as the run filled it', () => {
    const relations = {
      planned: 2,
      givenBack: 1,
      alreadyEmpty: 0,
      keptChanged: 1,
      refused: 0,
      reasons: [],
    };

    expect(previewedRemovalStatus([previewed()], relations)).toBe('partial');
    expect(
      previewedRemovalStatus([previewed()], { ...relations, givenBack: 2, keptChanged: 0 }),
    ).toBe('success');
  });

  it('counts each object as the removal would, the org refusing none of what it sends', () => {
    const object = previewed({ planned: 7, toDelete: 1, alreadyGone: 1, keptChanged: 1 });
    const result = previewedResult({
      ...object,
      keptDependents: 1,
      undeletable: 1,
      notVisible: 1,
      unread: 1,
    });

    expect(result).toMatchObject({
      deleted: 1,
      alreadyGone: 1,
      keptChanged: 1,
      keptDependents: 1,
      refused: 2,
      notVisible: 1,
    });
    expect(removalStatus([result], false)).toBe('partial');
  });
});

describe('takenByRemoval', () => {
  const [ACCOUNT, CONTACT, OTHER] = ['001', '003', '003'].map(
    (prefix, n) => `${prefix}5g000000000${n}AAA`,
  );
  const CREATED = [
    { objectApiName: 'Contact', ids: [CONTACT, OTHER] },
    { objectApiName: 'Account', ids: [ACCOUNT] },
  ];
  const keysOf = (...ids: string[]) => ids.map((id) => id.slice(0, 15));

  it('is true of what the run created, by key, and of nothing else', () => {
    const goes = takenByRemoval(CREATED, {});

    expect(keysOf(ACCOUNT, CONTACT, OTHER).map(goes)).toEqual([true, true, true]);
    expect(goes('0015g0000000009')).toBe(false);
  });

  it('is false of what the preview keeps, and of an object the user may not delete', () => {
    const goes = takenByRemoval(CREATED, {
      undeletable: [{ objectApiName: 'Account', records: 1 }],
      previewKept: new Set(keysOf(OTHER)),
    });

    expect(keysOf(ACCOUNT, CONTACT, OTHER).map(goes)).toEqual([false, true, false]);
  });

  it('is false of what the preview found nowhere or could not read, which the removal deletes none of', () => {
    const goes = takenByRemoval(CREATED, { previewUnseen: new Set(keysOf(ACCOUNT, OTHER)) });

    expect(keysOf(ACCOUNT, CONTACT, OTHER).map(goes)).toEqual([false, true, false]);
  });
});
