import { describe, expect, it } from 'vitest';
import { KeysAsHeld } from './replayKeysAsHeld.js';

/** Two contacts as the checkpoint holds them, and what a replay makes of the first. */
const held = () => [
  { referenceId: 'Contact-1', fields: { Email: 'ada@x.test', LastName: 'Lovelace', Rank: 1 } },
  { referenceId: 'Contact-2', fields: { LastName: 'Hopper', Rank: 2 } },
];

describe('KeysAsHeld', () => {
  it('gives what the checkpoint holds of a key the replay writes otherwise, whether masking changed it, and nothing of the other fields', () => {
    const keys = new KeysAsHeld({ Contact: ['Email', 'LastName'] });
    const records = held();
    keys.note('Contact', records);
    keys.masks('Contact', [{ name: 'LastName' }]);

    records[0]!.fields = { Email: 'ada@x.test.invalid', LastName: 'Lovelace', Rank: 9 };
    records[1]!.fields = { LastName: 'Marsh', Rank: 2 };

    expect([...keys.changedIn([{ objectApiName: 'Contact', records }])]).toEqual([
      ['Contact-1', { fields: { Email: 'ada@x.test' }, masked: false }],
      ['Contact-2', { fields: { LastName: 'Hopper' }, masked: true }],
    ]);
  });

  it('keeps nothing of an object no key is named for, nor of a key written as it is held', () => {
    const keys = new KeysAsHeld({ Account: ['Name'] });
    const accounts = [{ referenceId: 'Account-1', fields: { Name: 'Acme' } }];
    const contacts = held();
    keys.note('Account', accounts);
    keys.note('Contact', contacts);
    keys.masks('Contact', [{ name: 'LastName' }]);
    contacts[0]!.fields = { ...contacts[0]!.fields, LastName: 'Marsh' };

    expect(
      keys.changedIn([
        { objectApiName: 'Account', records: accounts },
        { objectApiName: 'Contact', records: contacts },
      ]).size,
    ).toBe(0);
  });
});
