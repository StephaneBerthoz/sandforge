import { describe, expect, it } from 'vitest';

import { madeAgainWithout, madeWithoutRefused, madeWithoutWords } from './madeWithoutRefused.js';

type Row = Record<string, unknown>;

/** An org that inserts a record unless `refuse` answers errors of it, each call kept. */
function orgThat(refuse: (record: Row, call: number) => Row[] | undefined): {
  create: (records: Row[]) => Promise<unknown>;
  calls: Row[][];
} {
  const calls: Row[][] = [];
  return {
    calls,
    create: async (records) => {
      calls.push(records);
      return records.map((record) => {
        const errors = refuse(record, calls.length);
        return errors
          ? { success: false, errors }
          : { success: true, id: `made-${String(record.LastName)}`, errors: [] };
      });
    },
  };
}

const EMAIL = {
  statusCode: 'INVALID_EMAIL_ADDRESS',
  message: 'Email: invalid email address: one@expressl&t.net',
  fields: ['Email'],
};
const LEVEL = { statusCode: 'INVALID_OR_NULL', message: 'not a level', fields: ['Level__c'] };

describe('madeWithoutRefused', () => {
  it('makes a record without the values the org refuses, one after the other, and says which', async () => {
    const org = orgThat((record) =>
      'Email' in record && record.LastName === 'One'
        ? [EMAIL]
        : record.Level__c === 'Old'
          ? [LEVEL]
          : undefined,
    );
    const answers = await madeWithoutRefused(org.create, [
      { LastName: 'Zero', Email: 'zero@x.test' },
      { LastName: 'One', Email: 'one@expressl&t.net', Level__c: 'Old' },
      { LastName: 'Two', Level__c: 'New' },
    ]);

    expect(answers.map(({ success, id }) => [success, id])).toEqual([
      [true, 'made-Zero'],
      [true, 'made-One'],
      [true, 'made-Two'],
    ]);
    expect(answers[0]).not.toHaveProperty('leftOut');
    expect(madeWithoutWords('Contact', answers[1])).toEqual([
      "Contact.Email: the checkpoint's value is no longer taken (INVALID_EMAIL_ADDRESS: Email: " +
        'invalid email address: <value>) — made again without it',
      "Contact.Level__c: the checkpoint's value is no longer taken (INVALID_OR_NULL: not a " +
        'level) — made again without it',
    ]);
    // The records made are sent once.
    expect(org.calls.slice(1)).toEqual([
      [{ LastName: 'One', Level__c: 'Old' }],
      [{ LastName: 'One' }],
    ]);
  });

  it('makes an order product again without its list price where its price has another amount since', async () => {
    const price = '01u00000000000AAAA';
    const org = orgThat((record) =>
      record.ListPrice !== undefined && record.ListPrice !== 12
        ? [
            {
              statusCode: 'FIELD_INTEGRITY_EXCEPTION',
              message:
                'An Order Product must have the same List Price as the related Price Book Entry.',
              fields: ['ListPrice'],
            },
          ]
        : undefined,
    );
    const line = { PricebookEntryId: price, Quantity: 2, UnitPrice: 9, ListPrice: 10 };
    const [answer] = await madeWithoutRefused(org.create, [line]);

    expect(answer).toMatchObject({ success: true, leftOut: [{ fields: ['ListPrice'] }] });
    expect(org.calls[1]).toEqual([{ PricebookEntryId: price, Quantity: 2, UnitPrice: 9 }]);
  });

  it('never makes a second record of one another holds the value of', async () => {
    const duplicate = {
      statusCode: 'DUPLICATE_VALUE',
      message: 'duplicate value found: Ref__c duplicates value on record with id: 003000000000009',
      fields: ['Ref__c'],
    };
    const org = orgThat(() => [duplicate, EMAIL]);
    const answers = await madeWithoutRefused(org.create, [
      { LastName: 'One', Ref__c: '1', Email: 'one@expressl&t.net' },
    ]);
    expect(answers[0]).toMatchObject({ success: false });
    expect(org.calls).toHaveLength(1);
  });

  it('leaves out an owner no longer active, and never the record another field names', async () => {
    const owner = {
      statusCode: 'INACTIVE_OWNER_OR_USER',
      message: 'operation performed with inactive user [005000000000001] as owner of contact',
      fields: [],
    };
    const account = {
      statusCode: 'INVALID_CROSS_REFERENCE_KEY',
      message: 'invalid cross reference id',
      fields: ['AccountId'],
    };
    const org = orgThat((record) =>
      'AccountId' in record ? [account] : 'OwnerId' in record ? [owner] : undefined,
    );
    const answers = await madeWithoutRefused(org.create, [
      { LastName: 'One', OwnerId: '005000000000001AAA' },
      { LastName: 'Two', AccountId: '001000000000001AAA' },
    ]);
    expect(answers[0].leftOut).toEqual([{ fields: ['OwnerId'], why: expect.any(String) }]);
    expect(answers[1]).toEqual({
      success: false,
      error: 'INVALID_CROSS_REFERENCE_KEY: invalid cross reference id',
      named: ['AccountId'],
    });
  });

  it('keeps what the org first said of a record it refuses to the end', async () => {
    const org = orgThat((record) =>
      'LastName' in record
        ? [{ statusCode: 'STRING_TOO_LONG', message: 'too long', fields: ['LastName'] }]
        : [{ statusCode: 'REQUIRED_FIELD_MISSING', message: 'missing', fields: ['LastName'] }],
    );
    const answers = await madeWithoutRefused(org.create, [{ LastName: 'One', Phone: '1' }]);
    expect(answers).toEqual([
      { success: false, error: 'STRING_TOO_LONG: too long', named: ['LastName'] },
    ]);
    expect(madeWithoutWords('Contact', answers[0])).toEqual([]);
  });

  it('says what a record made again is without by its new Id, as of one given back', () => {
    const leftOut = [
      { fields: ['Email'], why: 'INVALID_EMAIL_ADDRESS: Email: <value>' },
      { fields: ['Phone', 'Fax'], why: 'STRING_TOO_LONG: too long' },
    ];
    expect([...(madeAgainWithout('Contact', { id: 'made-One', leftOut }) ?? [])]).toEqual([
      [
        'made-One',
        {
          fields: ['Email', 'Phone', 'Fax'],
          words: [
            'Contact.Email: the value from before is no longer taken ' +
              '(INVALID_EMAIL_ADDRESS: Email: <value>) — left as the run wrote it',
            'Contact.Phone, Contact.Fax: the value from before is no longer taken ' +
              '(STRING_TOO_LONG: too long) — left as the run wrote it',
          ],
        },
      ],
    ]);
    expect(madeAgainWithout('Contact', { id: 'made-Two' })).toBeUndefined();
  });

  it('says lost the records a later call sent again, once it may have reached the org', async () => {
    const hungUp = Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
    const refusedCall = Object.assign(new Error('refused'), { code: 'ECONNREFUSED' });
    for (const [thrown, lost] of [
      [hungUp, hungUp],
      [refusedCall, undefined],
    ] as const) {
      let calls = 0;
      const answers = await madeWithoutRefused(async () => {
        if (++calls > 1) throw thrown;
        return [
          { success: true, id: '003000000000001AAA' },
          { success: false, errors: [EMAIL] },
        ];
      }, [{ LastName: 'One' }, { LastName: 'Two', Email: 'two@expressl&t.net' }]);
      expect(answers[0]).toEqual({ success: true, id: '003000000000001AAA' });
      expect(answers[1].success).toBe(false);
      expect(answers[1].lost).toBe(lost);
    }
  });

  it('keeps the records the first call made when a later one fails, and throws when the first does', async () => {
    const org = orgThat((record, call) => {
      if (call > 1) throw new Error('socket hang up');
      return 'Email' in record ? [EMAIL] : undefined;
    });
    const answers = await madeWithoutRefused(org.create, [
      { LastName: 'One', Email: 'one@expressl&t.net' },
      { LastName: 'Two' },
    ]);
    expect(answers[1]).toMatchObject({ success: true, id: 'made-Two' });
    expect(answers[0]).toMatchObject({ success: false });
    expect(answers[0].error).toContain('socket hang up');

    const down = async (): Promise<never> => {
      throw new Error('socket hang up');
    };
    await expect(madeWithoutRefused(down, [{ LastName: 'One' }])).rejects.toThrow('socket hang up');
  });
});
