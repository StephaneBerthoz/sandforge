import { describe, expect, it } from 'vitest';

import { lookupField, textField, textsOrg } from './textsOrg.js';

const org = () =>
  textsOrg(
    {
      Case: {
        fields: [lookupField('Id'), lookupField('ContactId'), textField('Subject', 'string')],
        rows: [
          { Id: '500000000000001AAA', ContactId: '003000000000001AAA', Subject: 'One' },
          { Id: '500000000000002AAA', ContactId: '003000000000001AAA', Subject: 'Two' },
          { Id: '500000000000003AAA', ContactId: '003000000000002AAA', Subject: 'Three' },
        ],
      },
    },
    { refuses: (_object, { Subject }) => (Subject === 'No' ? 'Not that one' : undefined), most: 1 },
  );

describe('textsOrg', () => {
  it('answers the records a lookup points at one with, no more than an answer holds', async () => {
    const { records, totalSize } = await org().query(
      "SELECT Id, Subject FROM Case WHERE ContactId IN ('003000000000001AAA') ORDER BY Id DESC LIMIT 5",
    );
    expect(totalSize).toBe(2);
    expect(records).toEqual([{ Id: '500000000000002AAA', Subject: 'Two' }]);
  });

  it('refuses a field the object does not have', async () => {
    await expect(org().query('SELECT Id, Body FROM Case')).rejects.toThrow('INVALID_FIELD');
  });

  it('refuses what a real org has no field for, and what it lets no one write', async () => {
    const held = textsOrg({
      Case: {
        fields: [lookupField('Id'), textField('CaseNumber', 'string'), textField('Topic')],
        rows: [{ Id: '500000000000001AAA', CaseNumber: '1' }],
      },
    });
    await expect(held.query('SELECT Id, Topic FROM Case')).rejects.toThrow('Topic');
    expect(
      await held.update('Case', [{ Id: '500000000000001AAA', CaseNumber: '2' }]),
    ).toMatchObject([
      { success: false, errors: [{ statusCode: 'INVALID_FIELD_FOR_INSERT_UPDATE' }] },
    ]);
    expect(held.rowsOf('Case')[0].CaseNumber).toBe('1');
  });

  it('writes over a record, but one it refuses', async () => {
    const held = org();
    const answer = await held.update('Case', [
      { Id: '500000000000001AAA', Subject: 'Other' },
      { Id: '500000000000002AAA', Subject: 'No' },
    ]);
    expect(answer).toMatchObject([{ success: true }, { success: false }]);
    expect(held.rowsOf('Case').map(({ Subject }) => Subject)).toEqual(['Other', 'Two', 'Three']);
  });
});
