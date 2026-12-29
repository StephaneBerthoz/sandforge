import { describe, it, expect } from 'vitest';

import { idField, keptTargetOrg, textField } from './keptTargetOrg.js';

describe('an org pair whose target keeps what it is sent', () => {
  const fields = { Order: [idField, textField('Name'), textField('Status')] };

  it('reads back, by id, a row it created and then updated', async () => {
    const { deps, sent } = keptTargetOrg(fields, {});

    const [{ id }] = await deps.insertRecords('tgt', 'Order', [{ Name: 'First', Status: 'Draft' }]);
    await deps.updateRecords('tgt', 'Order', [{ Id: id, Status: 'Activated' }]);

    expect(
      await deps.queryRecords('tgt', `SELECT Id, Status FROM Order WHERE Id IN ('${id}')`),
    ).toEqual([{ Id: id, Name: 'First', Status: 'Activated' }]);
    expect(sent.map(({ op }) => op)).toEqual(['insert', 'update']);
  });

  it('keeps nothing of a row its rules refuse, until the rule is lifted', async () => {
    const { deps, rules, rowsOf } = keptTargetOrg(fields, {}, { insert: () => 'NO: not today' });

    expect(await deps.insertRecords('tgt', 'Order', [{ Name: 'First' }])).toEqual([
      { id: '', success: false, errors: ['NO: not today'] },
    ]);
    expect(rowsOf('Order')).toEqual([]);

    rules.insert = undefined;
    await deps.insertRecords('tgt', 'Order', [{ Name: 'First' }]);
    expect(rowsOf('Order')).toHaveLength(1);
  });

  it('refuses, told to, what a real target refuses of a read and of a write', async () => {
    const { deps } = keptTargetOrg(fields, {}, {}, { mode: 'refuse' });

    const [born] = await deps.insertRecords('tgt', 'Order', [{ Nickname: 'First' }]);
    expect(born).toMatchObject({ success: false });
    expect(born.errors[0]).toMatch(/^INVALID_FIELD/);
    await expect(
      deps.queryRecords('tgt', "SELECT Id, Nickname FROM Order WHERE Id IN ('801')"),
    ).rejects.toMatchObject({ errorCode: 'INVALID_FIELD' });
  });

  it('reads a whole table of the source, and what is past an id as a run taken up asks it', async () => {
    const [first, second] = ['801000000000001AAA', '801000000000002AAA'].map((Id) => ({ Id }));
    const { deps } = keptTargetOrg(fields, { Order: [first, second] });

    expect(await deps.queryRecords('src', 'SELECT Id FROM Order ORDER BY Id')).toEqual([
      first,
      second,
    ]);
    const past = `SELECT Id FROM Order WHERE Id > '${first.Id}' ORDER BY Id`;
    expect(await deps.queryRecords('src', past)).toEqual([second]);
  });

  it('refuses the update of a row it does not hold', async () => {
    const { deps } = keptTargetOrg(fields, {});
    expect(await deps.updateRecords('tgt', 'Order', [{ Id: '801', Status: 'Draft' }])).toEqual([
      { id: '801', success: false, errors: ['ENTITY_IS_DELETED: gone'] },
    ]);
  });
});
