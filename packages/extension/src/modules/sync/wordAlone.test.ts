import { describe, expect, it } from 'vitest';
import { userUntold, wordGoesAlone } from './wordAlone.js';

describe('wordGoesAlone', () => {
  it('lets the word go alone for a run with no Bulk API job left unanswered', () => {
    expect(wordGoesAlone({})).toBe(true);
    expect(wordGoesAlone({ jobs: [] })).toBe(true);
  });

  it('keeps it for a run whose file names a job no line answers, which only a removal reads back', () => {
    expect(
      wordGoesAlone({
        jobs: [{ objectApiName: 'Contact', rows: 2, at: '2026-10-14T08:00:06.000Z' }],
      } as Parameters<typeof wordGoesAlone>[0]),
    ).toBe(false);
  });

  it('lets it go once the line settles every job of the run, and not one of two', () => {
    const at = '2026-10-14T08:00:06.000Z';
    const jobs = ['750000000000001AAA', '750000000000002AAA'].map((job) => ({
      objectApiName: 'Contact',
      rows: 2,
      at,
      job,
    }));
    expect(wordGoesAlone({ jobs }, ['750000000000001AAA', '750000000000002AAA'])).toBe(true);
    expect(wordGoesAlone({ jobs }, ['750000000000001AAA'])).toBe(false);
  });
});

describe('userUntold', () => {
  const ids = (object: string, ...of: string[]) => ({ objectApiName: object, ids: of });
  const run = (over: Partial<Parameters<typeof userUntold>[0]>) =>
    ({ created: [], ...over }) as Parameters<typeof userUntold>[0];

  it('says so of a run that kept no user and wrote no record that tells it', () => {
    expect(userUntold(run({}))).toBe(true);
    expect(userUntold(run({ created: [ids('Account')] as never }))).toBe(true);
  });

  it('says no of one whose user is kept, or told by a record it created or wrote over', () => {
    expect(userUntold(run({ runUserId: '005000000000001AAA' }))).toBe(false);
    expect(userUntold(run({ created: [ids('Account', '001000000000001AAA')] as never }))).toBe(
      false,
    );
    expect(userUntold(run({ overwritten: [ids('Account', '001000000000001AAA')] as never }))).toBe(
      false,
    );
  });
});
