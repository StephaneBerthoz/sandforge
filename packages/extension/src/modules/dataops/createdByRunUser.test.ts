import { describe, expect, it, vi } from 'vitest';

import {
  CreatedByRunUser,
  createdByRunUserSentence,
  type LeftByRunUser,
  type RunUserOrg,
} from './createdByRunUser.js';
import type { MaskingTally } from './maskingTally.js';

const USER = '005000000000001AAA';
const COLLEAGUE = '005000000000002AAA';

const tallyOf = (objectApiName = 'Contact'): MaskingTally => ({
  objectApiName,
  total: 3,
  masked: 3,
  nothingToMask: 0,
  refused: 0,
  unanswered: 0,
  done: true,
});

const rowsBy = (...creators: Array<string | undefined>): Array<Record<string, unknown>> =>
  creators.map((CreatedById, n) => ({
    Id: `00300000000000${n}AAA`,
    ...(CreatedById !== undefined ? { CreatedById } : {}),
  }));

function orgOf(over: Partial<RunUserOrg> = {}): RunUserOrg {
  return {
    fields: async () => [{ name: 'Id' }, { name: 'CreatedById' }],
    runUser: vi.fn(async () => USER),
    ...over,
  };
}

describe('CreatedByRunUser', () => {
  it('reads the creator where the object shows one, and the Id alone where it does not', async () => {
    const by = new CreatedByRunUser(orgOf());
    expect(await by.select('Contact')).toBe('Id, CreatedById');

    const bare = new CreatedByRunUser(orgOf({ fields: async () => [{ name: 'Id' }] }));
    expect(await bare.select('Event__x')).toBe('Id');
    const refused = new CreatedByRunUser(orgOf({ fields: () => Promise.reject(new Error('no')) }));
    expect(await refused.select('Contact')).toBe('Id');
  });

  it('counts page after page those the user created, whatever the form of the Id, and asks once who it is', async () => {
    const org = orgOf();
    const by = new CreatedByRunUser(org);
    const tally = tallyOf();

    expect(await by.count(tally, rowsBy(USER, COLLEAGUE))).toEqual(['003000000000000AAA']);
    await by.count(tally, rowsBy(USER.slice(0, 15), USER));
    await by.count(tallyOf('Lead'), rowsBy(USER));

    expect(tally.createdByRunUser).toBe(3);
    expect(org.runUser).toHaveBeenCalledTimes(1);
  });

  it('says none of those a colleague created', async () => {
    const tally = tallyOf();
    await new CreatedByRunUser(orgOf()).count(tally, rowsBy(COLLEAGUE));
    expect(tally.createdByRunUser).toBe(0);
  });

  it('says nothing when the org gives no creator, or not who the session is, and asks nothing for no record', async () => {
    const org = orgOf();
    const none = tallyOf();
    await new CreatedByRunUser(org).count(none, []);
    await new CreatedByRunUser(org).count(none, rowsBy(undefined));
    expect(org.runUser).not.toHaveBeenCalled();
    await new CreatedByRunUser(orgOf({ runUser: async () => undefined })).count(none, rowsBy(USER));
    expect(none).not.toHaveProperty('createdByRunUser');
  });
});

describe('createdByRunUserSentence', () => {
  const objects: LeftByRunUser[] = [
    { objectApiName: 'Contact', createdByRunUser: 2 },
    { objectApiName: 'Lead', createdByRunUser: 0 },
    { objectApiName: 'Account' },
    { objectApiName: 'Case', createdByRunUser: 1 },
  ];

  it('is empty when the user created none, or the org did not say', () => {
    expect(createdByRunUserSentence(objects.slice(1, 3), 'offered')).toBe('');
  });

  it('counts them by object, and says why another run would leave new ones', () => {
    expect(createdByRunUserSentence(objects, 'offered')).toBe(
      ' Of the records left, 3 were created by the user this run writes as (Contact 2, Case 1), most likely ' +
        'by a flow or a trigger its updates start: another run would leave new ones. With ' +
        '--mute-automation, the automation the org has a bypass for makes none; turn off the ' +
        'rest while the masking runs.',
    );
  });

  it.each([
    ['page', "With the confirmation's box that mutes the target's automation ticked, the"],
    ['step', 'With muteAutomation in the step, the'],
  ] as const)('names the mute in the words of a %s', (voice, words) => {
    const said = createdByRunUserSentence(objects, 'offered', voice);
    expect(said).toContain(words);
    expect(said).not.toContain('--mute-automation');
  });

  it.each([
    ['muted', 'The mute left running what the org has no bypass for: turn that off'],
    ['none', 'Turn off what makes them while the masking runs.'],
  ] as const)('names no mute to a run where it is %s', (mute, words) => {
    const said = createdByRunUserSentence(objects, mute);
    expect(said).toContain(words);
    expect(said).not.toContain('--mute-automation');
  });
});
