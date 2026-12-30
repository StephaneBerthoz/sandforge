import { describe, it, expect, vi } from 'vitest';
import type { OperationOutcome } from '../sync/DataSync.js';
import { WriteCancelledError } from '../sync/WriteCancelledError.js';
import {
  REFUSALS,
  VALUES_REFUSED_FOR_THEMSELVES,
  answersInTurn,
  ordersOf,
} from '../../test/refusesInTurn.js';
import { ValidationRulesOrg } from '../../test/validationRulesOrg.js';
import { CSV_CONTACT_POINTS_UNREAD, readCsvContactPoints } from './csvContactPoints.js';

/** The target's Contact: a name, an email, a phone, and an external id. */
const CONTACT = {
  name: 'Contact',
  fields: [
    { name: 'LastName', createable: true, type: 'string', length: 80 },
    { name: 'Email', createable: true, type: 'email', length: 80 },
    { name: 'Phone', createable: true, type: 'phone', length: 40 },
    { name: 'Badge__c', createable: true, type: 'string', length: 40, externalId: true },
  ],
};

/** A row the target took. */
const TAKEN: OperationOutcome = { success: true, id: '003000000000001AAA', errors: [] };

/** A row a validation rule of the target refused on `fields`. */
function refusedOn(...fields: string[]): OperationOutcome {
  return {
    success: false,
    errors: ['FIELD_CUSTOM_VALIDATION_EXCEPTION: Write it the way we do'],
    errorDetails: [
      {
        statusCode: 'FIELD_CUSTOM_VALIDATION_EXCEPTION',
        message: 'Write it the way we do',
        fields,
      },
    ],
  };
}

/** The contact points of an import of Contact, read from its describe. */
function contactPoints(
  options: {
    keep?: boolean;
    matchField?: string;
    reads?: Parameters<typeof readCsvContactPoints>[0]['refusalReads'];
    fields?: ReadonlyArray<Record<string, unknown>>;
  } = {},
) {
  const describe = vi
    .fn()
    .mockResolvedValue(options.fields ? { ...CONTACT, fields: options.fields } : CONTACT);
  return {
    describe,
    read: readCsvContactPoints({
      keep: options.keep === true,
      objectApiName: 'Contact',
      describe,
      ...(options.matchField ? { matchField: options.matchField } : {}),
      ...(options.reads ? { refusalReads: options.reads } : {}),
    }),
  };
}

describe('readCsvContactPoints', () => {
  it('writes every address of the rows under .invalid and every number as a fictional one, from the target’s own fields', async () => {
    const { describe, read } = contactPoints();
    const points = await read;
    const rows: Record<string, unknown>[] = [
      { LastName: 'Doe', Email: 'jane@acme.com', Phone: '+33 1 23 45 67 89' },
      { LastName: 'Roe', Email: 'john@acme.com' },
    ];

    points.neutralize(rows);

    expect(describe).toHaveBeenCalledTimes(1);
    expect(rows[0]).toMatchObject({ LastName: 'Doe', Email: 'jane@acme.com.invalid' });
    expect(String(rows[0].Phone)).toMatch(/^\+33 6 39 98 \d\d \d\d$/);
    expect(rows[1].Email).toBe('john@acme.com.invalid');
    // Counted once in the target.
    expect(points.report(true)).toBeUndefined();
    points.countWritten(rows, [
      { success: true, errors: [] },
      { success: true, errors: [] },
    ]);
    expect(points.report(true)).toEqual({
      neutralized: true,
      fields: [
        { objectApiName: 'Contact', field: 'Email', kind: 'email', values: 2 },
        { objectApiName: 'Contact', field: 'Phone', kind: 'phone', values: 1 },
      ],
      values: 3,
    });
  });

  it('leaves the field an upsert matches on as the file holds it', async () => {
    const points = await readCsvContactPoints({
      keep: false,
      objectApiName: 'Contact',
      describe: async () => ({
        fields: [
          { name: 'Email', createable: true, type: 'email', length: 80, externalId: true },
          { name: 'Phone', createable: true, type: 'phone', length: 40 },
        ],
      }),
      matchField: 'Email',
    });
    const rows: Record<string, unknown>[] = [{ Email: 'jane@acme.com', Phone: '0123456789' }];

    points.neutralize(rows);

    expect(rows[0].Email).toBe('jane@acme.com');
    expect(rows[0].Phone).not.toBe('0123456789');
  });

  it('keeps them as the file holds them when asked, reads no describe, and says so once it wrote', async () => {
    const { describe, read } = contactPoints({ keep: true });
    const points = await read;
    const rows: Record<string, unknown>[] = [{ Email: 'jane@acme.com', Phone: '0123456789' }];

    points.neutralize(rows);

    expect(describe).not.toHaveBeenCalled();
    expect(rows[0]).toEqual({ Email: 'jane@acme.com', Phone: '0123456789' });
    expect(points.report(true)).toEqual({ neutralized: false, fields: [], values: 0 });
    expect(points.report(false)).toBeUndefined();
  });

  it('says nothing of an import whose rows held no email address or phone number', async () => {
    const points = await contactPoints().read;
    points.neutralize([{ LastName: 'Doe' }]);

    expect(points.report(true)).toBeUndefined();
  });

  it('is refused under its own code when the target’s fields cannot be read, with the ways on', async () => {
    const refused = readCsvContactPoints({
      keep: false,
      objectApiName: 'Contact',
      describe: async () => {
        throw new Error('INVALID_SESSION_ID: Session expired or invalid');
      },
    });

    await expect(refused).rejects.toMatchObject({
      code: CSV_CONTACT_POINTS_UNREAD,
      message:
        'Which fields of Contact hold an email address or a phone number could not be read ' +
        '(INVALID_SESSION_ID: Session expired or invalid), and the import writes those ' +
        'unreachable. Nothing was written. Execute the import again, or tick Keep emails ' +
        'and phone numbers as they are to write them as the file holds them.',
    });
  });
});

describe('sendAgain', () => {
  it('sends a row a validation rule refused under .invalid again under .test, and counts it', async () => {
    const points = await contactPoints().read;
    const rows: Record<string, unknown>[] = [
      { LastName: 'Doe', Email: 'jane@acme.com' },
      { LastName: 'Roe', Email: 'john@acme.com' },
    ];
    points.neutralize(rows);
    const send = vi.fn(async (again: Record<string, unknown>[]) => again.map(() => TAKEN));

    const sent = await points.sendAgain(send, rows, [TAKEN, refusedOn('Email')]);

    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0][0]).toEqual([{ LastName: 'Roe', Email: 'john@acme.com.test' }]);
    expect(sent).toEqual({ outcomes: [TAKEN, TAKEN], cancelled: false });
    expect(points.report(true)?.refusedForms).toEqual([
      { objectApiName: 'Contact', field: 'Email', kind: 'email', otherForm: 1, withoutField: 0 },
    ]);
  });

  it('sends a refused phone number in its other layouts, then without the field once every one is refused', async () => {
    const points = await contactPoints().read;
    const rows: Record<string, unknown>[] = [{ LastName: 'Doe', Phone: '+33 1 23 45 67 89' }];
    points.neutralize(rows);
    const send = vi.fn(async (again: Record<string, unknown>[]) =>
      again.map((row) => ('Phone' in row ? refusedOn('Phone') : TAKEN)),
    );

    const sent = await points.sendAgain(send, rows, [refusedOn('Phone')]);

    // Three other layouts, then the row without its phone.
    expect(send).toHaveBeenCalledTimes(4);
    expect(send.mock.calls.map(([again]) => again[0].Phone)).toEqual([
      expect.stringMatching(/^\+33 \(0\)6 39 98/),
      expect.stringMatching(/^\+33\(0\)63998/),
      expect.stringMatching(/^\+3363998/),
      undefined,
    ]);
    expect(sent.outcomes).toEqual([TAKEN]);
    expect(points.report(true)?.refusedForms).toEqual([
      { objectApiName: 'Contact', field: 'Phone', kind: 'phone', otherForm: 0, withoutField: 1 },
    ]);
  });

  it('sends a row whose address the target takes in no form again without it at once, and says so', async () => {
    // The part the import adds makes no address of a value that was none.
    const points = await contactPoints().read;
    const rows: Record<string, unknown>[] = [{ LastName: 'Doe', Email: 'someone@expressl&t.net' }];
    points.neutralize(rows);
    const invalid: OperationOutcome = {
      success: false,
      errors: ['INVALID_EMAIL_ADDRESS: invalid email address'],
      errorDetails: [
        {
          statusCode: 'INVALID_EMAIL_ADDRESS',
          message: 'invalid email address',
          fields: ['Email'],
        },
      ],
    };
    const send = vi.fn(async (again: Record<string, unknown>[]) =>
      again.map((row) => ('Email' in row ? invalid : TAKEN)),
    );

    const sent = await points.sendAgain(send, rows, [invalid]);

    expect(send.mock.calls.map(([again]) => again)).toEqual([[{ LastName: 'Doe' }]]);
    expect(sent.outcomes).toEqual([TAKEN]);
    expect(points.report(true)?.refusedForms).toEqual([
      { objectApiName: 'Contact', field: 'Email', kind: 'email', otherForm: 0, withoutField: 1 },
    ]);
  });

  describe('a row a validation rule refuses without naming a field', () => {
    const rules = (formula: string): ValidationRulesOrg =>
      new ValidationRulesOrg([
        { object: 'Contact', name: 'Our_Way', message: 'Write it the way we do', formula },
      ]);
    const importing = async (
      points: Awaited<ReturnType<typeof readCsvContactPoints>>,
      takes: (row: Record<string, unknown>) => boolean,
    ) => {
      const rows = [{ LastName: 'Doe', Email: 'jane@acme.com', Phone: '+33 1 23 45 67 89' }];
      points.neutralize(rows);
      const answer = (row: Record<string, unknown>) => (takes(row) ? TAKEN : refusedOn());
      const sent: Record<string, unknown>[] = [];
      const again = await points.sendAgain(
        async (sending) => {
          sent.push(...sending.map((row) => ({ ...row })));
          return sending.map(answer);
        },
        rows,
        rows.map(answer),
      );
      return { sent, again };
    };

    it('goes again under .test when the rule reads the address, the number left as it was', async () => {
      const points = await contactPoints({
        reads: rules('CONTAINS(Email, ".invalid")').reads(),
      }).read;

      const { sent, again } = await importing(points, (row) =>
        String(row['Email']).endsWith('.test'),
      );

      expect(again.outcomes).toEqual([TAKEN]);
      expect(sent).toHaveLength(1);
      expect(sent[0]).toMatchObject({ Email: 'jane@acme.com.test' });
      expect(String(sent[0]['Phone'])).toMatch(/^\+33 6 39 98 \d\d \d\d$/);
      expect(points.report(true)?.refusedForms).toMatchObject([
        { field: 'Email', otherForm: 1, withoutField: 0 },
      ]);
    });

    it('stays refused, sent once, when the rule reads neither, and says which rule it was', async () => {
      const points = await contactPoints({ reads: rules('ISBLANK(LastName)').reads() }).read;

      const { sent, again } = await importing(points, () => false);

      expect(sent).toEqual([]);
      expect(again.outcomes[0].errors[0]).toMatch(
        /^FIELD_CUSTOM_VALIDATION_EXCEPTION: Write it the way we do — Validation rule Our_Way /,
      );
    });

    it('never goes without the address when the target requires it, nor on words of no rule read', async () => {
      const required = CONTACT.fields.map((field) =>
        field.name === 'Email' ? { ...field, nillable: false, defaultedOnCreate: false } : field,
      );
      const ruled = await contactPoints({
        reads: rules('CONTAINS(Email, ".invalid")').reads(),
        fields: required,
      }).read;
      const unread = await contactPoints({ reads: new ValidationRulesOrg([]).reads() }).read;

      for (const points of [ruled, unread]) {
        const { sent, again } = await importing(points, () => false);
        expect(sent.length).toBeGreaterThan(0);
        for (const row of sent) expect(row).toMatchObject({ Email: 'jane@acme.com.test' });
        for (const row of sent) expect(row['Phone']).toBeDefined();
        expect(again.outcomes[0].success).toBe(false);
      }
    });
  });

  it('leaves a row refused for anything but a field the import made unreachable as it was refused', async () => {
    const points = await contactPoints().read;
    const rows: Record<string, unknown>[] = [
      { LastName: 'Doe', Email: 'jane@acme.com' },
      { LastName: 'Roe', Email: 'john@acme.com' },
      { LastName: 'Poe', Email: 'joe@acme.com' },
    ];
    points.neutralize(rows);
    const tooLong: OperationOutcome = {
      success: false,
      errors: ['STRING_TOO_LONG: too long'],
      errorDetails: [{ statusCode: 'STRING_TOO_LONG', message: 'too long', fields: ['Email'] }],
    };
    const first = [refusedOn('LastName'), refusedOn('Email', 'LastName'), tooLong];
    const send = vi.fn();

    const sent = await points.sendAgain(send, rows, first);

    expect(send).not.toHaveBeenCalled();
    expect(sent.outcomes).toEqual(first);
  });

  it('sends nothing again for an import that keeps them as the file holds them', async () => {
    const points = await contactPoints({ keep: true }).read;
    const send = vi.fn();
    const first = [refusedOn('Email')];

    const sent = await points.sendAgain(send, [{ Email: 'jane@acme.com' }], first);

    expect(send).not.toHaveBeenCalled();
    expect(sent).toEqual({ outcomes: first, cancelled: false });
  });

  describe('a row the target refuses for several values, one a write', () => {
    const row = { LastName: 'Doe', ...VALUES_REFUSED_FOR_THEMSELVES };

    it.each(ordersOf(['list', 'address', 'sender']))(
      'goes in without each, named, refused for its %s',
      async (_, order) => {
        const answer = answersInTurn(order.map((each) => REFUSALS[each]));
        const points = await contactPoints({ keep: true }).read;
        const send = vi.fn(async (again: Record<string, unknown>[]) => again.map(answer));

        const sent = await points.sendAgain(send, [row], [answer(row)]);

        expect(send.mock.calls.map(([again]) => again).at(-1)).toEqual([{ LastName: 'Doe' }]);
        expect(send).toHaveBeenCalledTimes(3);
        expect(sent.outcomes).toMatchObject([{ success: true }]);
        expect(sent.written).toMatchObject({
          rows: 1,
          fields: order.map((each) => ({ field: REFUSALS[each].fields[0], rows: 1 })),
        });
      },
    );

    it('stays refused for one the target requires, or the import matches by', async () => {
      const answer = answersInTurn([REFUSALS.address, REFUSALS.list]);
      const required = await contactPoints({
        keep: true,
        fields: [{ name: 'Tier__c', createable: true, type: 'picklist', nillable: false }],
      }).read;
      const matched = await contactPoints({ keep: true, matchField: 'Tier__c' }).read;

      for (const points of [required, matched]) {
        const send = vi.fn(async (again: Record<string, unknown>[]) => again.map(answer));
        const sent = await points.sendAgain(send, [row], [answer(row)]);

        expect(send).toHaveBeenCalledTimes(1);
        expect(sent.outcomes[0].errors).toEqual([
          `${REFUSALS.list.statusCode}: ${REFUSALS.list.message}`,
        ]);
        expect(sent.written).toBeUndefined();
      }
    });

    it('goes no further when a write answers nothing of it', async () => {
      const points = await contactPoints({ keep: true }).read;
      const send = vi.fn(async () => []);
      const first = [answersInTurn([REFUSALS.list])(row)];

      const sent = await points.sendAgain(send, [row], first);

      expect(send).toHaveBeenCalledTimes(1);
      expect(sent).toEqual({ outcomes: first, cancelled: false });
    });
  });

  describe('an import that keeps them, of a row whose address the target takes for none', () => {
    const invalid = (address: string): OperationOutcome => ({
      success: false,
      errors: [`INVALID_EMAIL_ADDRESS: Email: invalid email address: ${address}`],
      errorDetails: [
        {
          statusCode: 'INVALID_EMAIL_ADDRESS',
          message: `Email: invalid email address: ${address}`,
          fields: ['Email'],
        },
      ],
    });
    const rows = [
      { LastName: 'Doe', Email: 'jane@acme.com' },
      { LastName: 'Roe', Email: 'someone@expressl&t.net' },
    ];
    const first = [TAKEN, invalid('someone@expressl&t.net')];

    it('sends the row again without it, and says which field, for how many rows, and not the address', async () => {
      const points = await contactPoints({ keep: true }).read;
      const send = vi.fn(async (again: Record<string, unknown>[]) => again.map(() => TAKEN));

      const sent = await points.sendAgain(send, rows, first);

      expect(send.mock.calls.map(([again]) => again)).toEqual([[{ LastName: 'Roe' }]]);
      expect(sent).toEqual({
        outcomes: [TAKEN, TAKEN],
        cancelled: false,
        written: {
          rows: 1,
          fields: [
            {
              field: 'Email',
              refusedBy: 'invalid-email',
              reason: 'INVALID_EMAIL_ADDRESS: Email: invalid email address: <value>',
              rows: 1,
            },
          ],
        },
      });
    });

    it('leaves refused, in the target’s words, one whose address the target requires', async () => {
      const { describe: described, read } = contactPoints({
        keep: true,
        fields: [{ name: 'Email', createable: true, type: 'email', length: 80, nillable: false }],
      });
      const send = vi.fn();

      const sent = await (await read).sendAgain(send, rows, first);

      expect(described).toHaveBeenCalledTimes(1);
      expect(send).not.toHaveBeenCalled();
      expect(sent).toEqual({ outcomes: first, cancelled: false });
    });

    it('sends it all the same when the target’s fields cannot be read, its last word kept', async () => {
      const points = await readCsvContactPoints({
        keep: true,
        objectApiName: 'Contact',
        describe: async () => {
          throw new Error('REQUEST_LIMIT_EXCEEDED');
        },
      });
      const missing: OperationOutcome = {
        success: false,
        errors: ['REQUIRED_FIELD_MISSING: Required fields are missing: [Email]'],
        errorDetails: [
          {
            statusCode: 'REQUIRED_FIELD_MISSING',
            message: 'Required fields are missing: [Email]',
            fields: ['Email'],
          },
        ],
      };

      const sent = await points.sendAgain(async () => [missing], rows, first);

      expect(sent).toEqual({ outcomes: [TAKEN, missing], cancelled: false });
    });
  });

  it('stops at a cancel, the rows sent before it counted as they came back', async () => {
    const points = await contactPoints().read;
    const rows: Record<string, unknown>[] = [
      { Email: 'jane@acme.com' },
      { Email: 'john@acme.com' },
    ];
    points.neutralize(rows);
    const stop = new WriteCancelledError('Contact', [TAKEN], ['why it stopped']);
    const send = vi.fn(async () => {
      throw stop;
    });

    const sent = await points.sendAgain(send, rows, [refusedOn('Email'), refusedOn('Email')]);

    expect(sent.cancelled).toBe(true);
    // Its notes are the import's to say: it ended without a word of why.
    expect(sent.stoppedBy).toBe(stop);
    expect(sent.outcomes[0]).toEqual(TAKEN);
    expect(sent.outcomes[1].success).toBe(false);
  });

  it('sends nothing again once the import was stopped', async () => {
    const points = await contactPoints().read;
    const rows: Record<string, unknown>[] = [{ Email: 'jane@acme.com' }];
    points.neutralize(rows);
    const send = vi.fn();

    await points.sendAgain(send, rows, [refusedOn('Email')], () => true);

    expect(send).not.toHaveBeenCalled();
  });

  it('leaves the rows refused when a write sent again fails, and says why in the log', async () => {
    const points = await contactPoints().read;
    const rows: Record<string, unknown>[] = [{ Email: 'jane@acme.com' }];
    points.neutralize(rows);
    const log = vi.fn();
    const first = [refusedOn('Email')];

    const sent = await points.sendAgain(
      async () => {
        throw new Error('REQUEST_LIMIT_EXCEEDED');
      },
      rows,
      first,
      () => false,
      log,
    );

    expect(sent).toEqual({ outcomes: first, cancelled: false });
    expect(log).toHaveBeenCalledWith(expect.stringContaining('REQUEST_LIMIT_EXCEEDED'));
  });
});
