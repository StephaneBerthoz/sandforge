import { describe, expect, it, vi } from 'vitest';

import type { DataOpsAnonymizationRule } from '@sandforge/shared';

import { LateRecords, type LateRecordsOrg } from './lateRecords.js';
import type { MaskingTally } from './maskingTally.js';

const USER = '005000000000001AAA';

const rule = (
  fieldApiName: string,
  more: Partial<DataOpsAnonymizationRule> = {},
): DataOpsAnonymizationRule => ({
  objectApiName: 'Contact',
  fieldApiName,
  method: 'fake',
  config: {},
  ...more,
});

/** An org that shows who created its contacts, whose Email and Phone a run masks. */
function lateOf(over: Partial<LateRecordsOrg> = {}): LateRecords {
  return new LateRecords({
    fields: async () => [{ name: 'Id' }, { name: 'CreatedById' }],
    runUser: async () => USER,
    masked: async () => ({
      select: 'Id, Email, Phone',
      missing: [],
      rulesOf: () => [
        rule('Email'),
        rule('Phone', { method: 'constant', config: { constantValue: '-' } }),
      ],
    }),
    ...over,
  });
}

describe('LateRecords', () => {
  it('reads the fields the run masks beside the Id and the creator, each once', async () => {
    expect(await lateOf().select('Contact')).toBe('Id, CreatedById, Email, Phone');

    const bare = lateOf({ fields: async () => [{ name: 'Id' }] });
    expect(await bare.select('Contact')).toBe('Id, Email, Phone');
  });

  it.each([
    ['every masked field empty', { Email: null, Phone: '' }, false],
    ['an address nobody has, and the constant of its rule', emailAnd('a.b@example.invalid'), false],
    ['one masked field filled', { Email: 'person1@example.com', Phone: null }, true],
    ['the other filled', { Email: null, Phone: '+33 1 00 00 01' }, true],
  ])('tells of a record with %s whether it holds a value to mask', async (_what, row, holds) => {
    const toMask = await lateOf().toMask('Contact');
    expect(toMask({ Id: '003000000000001AAA', ...row })).toBe(holds);
  });

  it('takes a record for one with a value where a field of the rules is not one the user reads', async () => {
    const late = lateOf({
      masked: async () => ({
        select: 'Id, Email',
        missing: ['Phone'],
        rulesOf: () => [rule('Email')],
      }),
    });

    const toMask = await late.toMask('Contact');
    expect(toMask({ Id: '003000000000001AAA', Email: null })).toBe(true);
  });

  it('goes by the rules each record takes', async () => {
    const late = lateOf({
      masked: async () => ({
        select: 'Id, Email, PersonEmail',
        missing: [],
        rulesOf: (row) => (row.IsPersonAccount === true ? [rule('PersonEmail')] : []),
      }),
    });

    const toMask = await late.toMask('Account');
    const PersonEmail = 'person1@example.com';
    expect(toMask({ IsPersonAccount: true, PersonEmail })).toBe(true);
    expect(toMask({ IsPersonAccount: false, PersonEmail })).toBe(false);
  });

  it('counts those the user of the run created, asking once who it is', async () => {
    const runUser = vi.fn(async () => USER);
    const late = lateOf({ runUser });
    const tally: MaskingTally = {
      objectApiName: 'Contact',
      total: 0,
      masked: 0,
      nothingToMask: 0,
      refused: 0,
      unanswered: 0,
      done: true,
    };

    await late.countOwn(tally, [{ Id: '003000000000001AAA', CreatedById: USER }]);
    await late.countOwn(tally, [
      { Id: '003000000000002AAA', CreatedById: USER },
      { Id: '003000000000003AAA', CreatedById: '005000000000002AAA' },
    ]);

    expect(tally.createdByRunUser).toBe(2);
    expect(runUser).toHaveBeenCalledTimes(1);
  });
});

/** A contact of this address, whose phone holds what its rule writes. */
function emailAnd(Email: string): Record<string, unknown> {
  return { Email, Phone: '-' };
}
