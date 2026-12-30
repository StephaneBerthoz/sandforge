import { describe, expect, it } from 'vitest';
import { brokenPartWay, restoreEndedOf } from './restoreEnded.js';

const TOTALS = { totalRestored: 3, totalBroughtBack: 1, totalFailed: 2, totalUnchanged: 4 };
const NONE = {
  cancelled: false,
  errors: [],
  shortfall: [],
  leftRecords: false,
  maskingCounts: false,
  landedLate: [],
  keptLate: [],
  notices: [],
};
const STARTS_OVER = { code: 'MASKING_STARTS_OVER', params: {} };

describe('restoreEndedOf', () => {
  it('carries the counts, the first refusal in the org’s words, and the codes of what nothing else says', () => {
    expect(
      restoreEndedOf('uat', TOTALS, {
        ...NONE,
        errors: [
          { objectApiName: 'Contact', message: 'REQUIRED_FIELD_MISSING: Name is required' },
          { objectApiName: 'Contact', message: 'another' },
        ],
        maskingCounts: true,
        // The duplicate rules left nothing: no code.
        notices: [STARTS_OVER, {}],
      }),
    ).toEqual({
      org: 'uat',
      written: 3,
      unchanged: 4,
      failed: 2,
      refusal: { objectApiName: 'Contact', said: 'REQUIRED_FIELD_MISSING: Name is required' },
      maskingCounts: true,
      listed: true,
      notices: [STARTS_OVER],
    });
  });

  it('counts apart the records left as someone changed them, and quotes nothing of the org for them', () => {
    const theirs = { objectApiName: 'Contact', message: 'CHANGED_SINCE_SENT: left as it is' };
    const ended = restoreEndedOf('uat', TOTALS, { ...NONE, changedMeanwhile: 2, errors: [theirs] });
    expect(ended).toMatchObject({ failed: 0, changedMeanwhile: 2, listed: true });
    expect(ended).not.toHaveProperty('refusal');
  });

  it('carries each object its backup held only part of, and why', () => {
    const shortfall = [
      { objectApiName: 'Contact', held: 0, of: 450, why: 'not_found' as const },
      { objectApiName: 'Account', held: 0, why: 'not_reached' as const },
    ];
    expect(restoreEndedOf('uat', TOTALS, { ...NONE, shortfall })).toMatchObject({ shortfall });
  });

  it('carries the slices of a masking to put back after those it did', () => {
    const leftMasked = {
      objectApiName: 'Account',
      slices: [3],
      after: { objectApiName: 'Contact', slices: [1, 2] },
    };
    expect(restoreEndedOf('uat', TOTALS, { ...NONE, leftMasked })).toMatchObject({ leftMasked });
  });

  it('carries how many records it took for what an update of the Sync run wrote late', () => {
    const landedLate = [{ objectApiName: 'Contact', count: 12 }];
    const none = { ...TOTALS, totalFailed: 0 };
    const said = restoreEndedOf('uat', none, { ...NONE, landedLate });
    expect(said).toMatchObject({ landedLate });
    expect(said).not.toHaveProperty('keptLate');
    const keptLate = [{ objectApiName: 'Account', count: 3 }];
    expect(restoreEndedOf('uat', none, { ...NONE, keptLate })).toMatchObject({ keptLate });
    // Its page lists nothing of it.
    expect(said).not.toHaveProperty('listed');
  });

  it('carries on how many records the org no longer takes a value, by field, without their Ids', () => {
    const email = {
      objectApiName: 'Contact',
      field: 'Email',
      count: 2,
      reason: 'INVALID_EMAIL_ADDRESS: Email: invalid email address: <value>',
    };
    const none = { ...TOTALS, totalFailed: 0 };
    const said = restoreEndedOf('uat', none, {
      ...NONE,
      valuesRefused: { total: 2, fields: [{ ...email, ids: ['003', '004'] }] },
    });
    expect(said.valuesRefused).toEqual({ total: 2, fields: [email] });
    expect(said).toMatchObject({ listed: true });
  });

  it('says that a Stop ended it, and names no refusal when there was none', () => {
    const said = restoreEndedOf('uat', { ...TOTALS, totalFailed: 0 }, { ...NONE, cancelled: true });
    expect(said).toMatchObject({ cancelled: true, failed: 0 });
    expect(said).not.toHaveProperty('refusal');
    expect(said).not.toHaveProperty('shortfall');
    expect(said).not.toHaveProperty('maskingCounts');
    expect(said).not.toHaveProperty('leftMasked');
    expect(said).not.toHaveProperty('landedLate');
    expect(said).not.toHaveProperty('valuesRefused');
    expect(said).not.toHaveProperty('notices');
  });

  it('sends to its page only for what the page lists', () => {
    const none = { ...TOTALS, totalFailed: 0 };
    for (const said of [{ cancelled: true }, { notices: [STARTS_OVER] }]) {
      expect(restoreEndedOf('uat', none, { ...NONE, ...said })).not.toHaveProperty('listed');
    }
    for (const left of [
      restoreEndedOf('uat', TOTALS, NONE),
      restoreEndedOf('uat', none, { ...NONE, leftRecords: true }),
      restoreEndedOf('uat', none, { ...NONE, maskingCounts: true }),
      restoreEndedOf('uat', none, {
        ...NONE,
        shortfall: [{ objectApiName: 'Contact', held: 1, of: 2, why: 'cap' }],
      }),
    ]) {
      expect(left).toMatchObject({ listed: true });
    }
  });
});

describe('brokenPartWay', () => {
  it('says what it has to say after what broke it in the log, and apart, by code, for the page', () => {
    const ended = new Error('Session of uat expired');
    const broken = brokenPartWay(ended, ['A masking starts over.', ''], [STARTS_OVER, {}]);

    expect(broken).toEqual({
      error: new Error('Session of uat expired. A masking starts over.'),
      restoreBroken: { said: 'Session of uat expired', notices: [STARTS_OVER] },
    });
    // Whose session ended is read from the cause: the page then offers Reconnect.
    expect((broken.error as Error).cause).toBe(ended);
  });

  it('leaves the error as it came when it has nothing to say', () => {
    const err = new Error('socket hang up');
    expect(brokenPartWay(err, ['', ''], [{}])).toEqual({ error: err });
  });
});
