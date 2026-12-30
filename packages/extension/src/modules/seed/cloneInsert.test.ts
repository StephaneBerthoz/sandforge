import { describe, expect, it, vi } from 'vitest';
import type { FieldInfo } from '../forge/ForgeExecutor.js';
import { ContactPointNeutralizer } from '../forge/stages/ContactPointNeutralizer.js';
import type { RefusalReads } from '../forge/stages/refusalReads.js';
import { RefusingRules } from '../forge/stages/refusingRules.js';
import {
  REFUSALS,
  VALUES_REFUSED_FOR_THEMSELVES,
  answersInTurn,
  ordersOf,
} from '../../test/refusesInTurn.js';
import { RequiredLists } from '../forge/stages/requiredLists.js';
import { ValidationRulesOrg } from '../../test/validationRulesOrg.js';
import type { WriterCalls } from '../sync/BulkDataWriter.js';
import type { OperationOutcome } from '../sync/DataSync.js';
import { neutralizeSyncRows } from '../sync/syncContactPoints.js';
import { WriteCancelledError } from '../sync/WriteCancelledError.js';
import { insertCopies } from './cloneInsert.js';

type Row = Record<string, unknown>;

const HELD = '003000000000009AAA';

const field = (name: string, type = 'string', length = 80): FieldInfo => ({
  name,
  queryable: true,
  createable: true,
  isReference: false,
  type,
  length,
});

const FIELDS: readonly FieldInfo[] = [
  field('LastName'),
  field('Email', 'email'),
  field('Phone', 'phone', 40),
];

const READ: Row[] = [
  { Id: '003S00000000001AAA', LastName: 'Doe', Email: 'jane@acme.com' },
  { Id: '003S00000000002AAA', LastName: 'Roe', Email: 'john@acme.com' },
];

const TAKEN: OperationOutcome = { success: true, id: '003000000000001AAA', errors: [] };

/** A refusal of a validation rule that names `fields`. */
const refusedOn = (...fields: string[]): OperationOutcome => ({
  success: false,
  errors: ['FIELD_CUSTOM_VALIDATION_EXCEPTION: Write it the way we do'],
  errorDetails: [
    {
      statusCode: 'FIELD_CUSTOM_VALIDATION_EXCEPTION',
      message: 'Write it the way we do',
      fields,
    },
  ],
});

/** Insert `READ` as a copy does, `answer` saying what the target does of each row of each call. */
async function insert(
  answer: (row: Row, call: number) => OperationOutcome,
  over: { keep?: boolean; stopped?: () => boolean; reads?: RefusalReads } = {},
) {
  const neutralizer = over.keep ? undefined : new ContactPointNeutralizer();
  const rows = READ.map(({ Id: _id, ...row }): Row => ({ ...row }));
  if (neutralizer) neutralizeSyncRows(neutralizer, 'Contact', FIELDS, rows);
  const calls: Row[][] = [];
  const inserted = await insertCopies({
    objectApiName: 'Contact',
    rows,
    read: READ,
    fields: FIELDS,
    neutralizer,
    rules: new RefusingRules(over.reads),
    lists: new RequiredLists(),
    insert: async (sent) => {
      calls.push(sent.map((row) => ({ ...row })));
      return sent.map((row) => answer(row, calls.length));
    },
    stopped: over.stopped ?? (() => false),
    log: vi.fn(),
  });
  return { ...inserted, calls, report: neutralizer?.report() };
}

describe('insertCopies', () => {
  it('sends a record a rule refuses under .invalid again under .test, in its place, and counts the form', async () => {
    const run = await insert((row) =>
      row['LastName'] === 'Roe' && String(row['Email']).endsWith('.invalid')
        ? refusedOn('Email')
        : TAKEN,
    );

    expect(run.outcomes.map((outcome) => outcome.success)).toEqual([true, true]);
    expect(run.calls).toEqual([
      [
        { LastName: 'Doe', Email: 'jane@acme.com.invalid' },
        { LastName: 'Roe', Email: 'john@acme.com.invalid' },
      ],
      [{ LastName: 'Roe', Email: 'john@acme.com.test' }],
    ]);
    expect(run.report?.values).toBe(2);
    expect(run.report?.refusedForms).toEqual([
      expect.objectContaining({ objectApiName: 'Contact', field: 'Email', otherForm: 1 }),
    ]);
  });

  it('sends it without the field once every form is refused', async () => {
    const run = await insert((row) => ('Email' in row ? refusedOn('Email') : TAKEN));

    expect(run.outcomes.map((outcome) => outcome.success)).toEqual([true, true]);
    expect(run.calls.at(-1)).toEqual([{ LastName: 'Doe' }, { LastName: 'Roe' }]);
  });

  it('sends a record a rule refuses at the top of the page, or on another field, again in the form of what the rule reads', async () => {
    const org = new ValidationRulesOrg([
      {
        object: 'Contact',
        name: 'No_Invalid',
        message: 'Write it the way we do',
        formula: 'CONTAINS(Email, ".invalid")',
      },
    ]);
    for (const shownOn of [[], ['LastName']]) {
      const run = await insert(
        (row) => (String(row['Email']).endsWith('.invalid') ? refusedOn(...shownOn) : TAKEN),
        { reads: org.reads() },
      );

      expect(run.outcomes.map((outcome) => outcome.success)).toEqual([true, true]);
      expect(run.calls.at(-1)).toEqual([
        { LastName: 'Doe', Email: 'jane@acme.com.test' },
        { LastName: 'Roe', Email: 'john@acme.com.test' },
      ]);
    }
  });

  it('leaves refused a record a rule refuses on a field the copy wrote as read, and every one when it keeps them', async () => {
    const onItsName = await insert(() => refusedOn('LastName'));
    const kept = await insert(() => refusedOn('Email'), { keep: true });

    for (const run of [onItsName, kept]) {
      expect(run.calls).toHaveLength(1);
      expect(run.outcomes.every((outcome) => !outcome.success)).toBe(true);
    }
    // Refused, no address of theirs is counted among those written.
    expect(onItsName.report?.values).toBe(0);
  });

  it('sends a record whose address the target takes for none again without it, and counts it when it was kept as read', async () => {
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
    const answer = (row: Row): OperationOutcome =>
      row['LastName'] === 'Roe' && 'Email' in row ? invalid : TAKEN;

    const kept = await insert(answer, { keep: true });
    const unreachable = await insert(answer);

    for (const run of [kept, unreachable]) {
      expect(run.calls.slice(1)).toEqual([[{ LastName: 'Roe' }]]);
      expect(run.outcomes.map((outcome) => outcome.success)).toEqual([true, true]);
    }
    expect(kept.writtenWithoutFields).toMatchObject({
      rows: 1,
      fields: [{ field: 'Email', refusedBy: 'invalid-email', rows: 1 }],
    });
    // Said with the contact points, where the copy made it unreachable.
    expect(unreachable.writtenWithoutFields).toBeUndefined();
    expect(unreachable.report?.refusedForms).toMatchObject([{ field: 'Email', withoutField: 1 }]);
  });

  it('links a record the target holds that a rule names once it went in its other form', async () => {
    const run = await insert((row, call) => {
      if (row['LastName'] === 'Doe') return TAKEN;
      if (call === 1) return refusedOn('Email');
      return {
        success: false,
        errors: [
          `DUPLICATE_VALUE: duplicate value found: LastName duplicates value on record with id: ${HELD}`,
        ],
        existingId: HELD,
      };
    });

    expect(run.outcomes[1]).toMatchObject({ success: false, existingId: HELD });
    // Linked, nothing of it was written.
    expect(run.report?.values).toBe(1);
  });

  it('sends nothing again once the cancel came, and hands back what a stopped write wrote', async () => {
    const cancelled = await insert(() => refusedOn('Email'), { stopped: () => true });
    expect(cancelled.calls).toHaveLength(1);
    expect(cancelled.stoppedBy).toBeUndefined();

    const stop = new WriteCancelledError('Contact', [TAKEN]);
    const stopped = await insertCopies({
      objectApiName: 'Contact',
      rows: [{ LastName: 'Doe' }, { LastName: 'Roe' }],
      read: READ,
      fields: FIELDS,
      neutralizer: undefined,
      rules: new RefusingRules(),
      lists: new RequiredLists(),
      insert: async (_rows: Row[], _calls: WriterCalls) => {
        throw stop;
      },
      stopped: () => false,
      log: vi.fn(),
    });
    expect(stopped).toEqual({ outcomes: [TAKEN], stoppedBy: stop });
  });

  it('fails as the write did on anything but a cancel', async () => {
    await expect(
      insert(() => {
        throw new Error('ECONNRESET');
      }),
    ).rejects.toThrow('ECONNRESET');
  });
});

describe('insertCopies — a value a restricted picklist of the target refuses', () => {
  const LISTS: readonly FieldInfo[] = [
    ...FIELDS,
    field('LeadSource', 'picklist'),
    { ...field('Level__c', 'picklist'), nillable: false },
  ];

  /** The target refuses `LeadSource`, then `Level__c`, then an address under `.invalid`. */
  const answered = (row: Row): OperationOutcome => {
    for (const name of ['LeadSource', 'Level__c']) {
      if (name in row) {
        const message = `${name}: bad value for restricted picklist field: ${row[name]}`;
        const statusCode = 'INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST';
        return {
          success: false,
          errors: [`${statusCode}: ${message}`],
          errorDetails: [{ statusCode, message, fields: [name] }],
        };
      }
    }
    return String(row['Email']).endsWith('.invalid') ? refusedOn('Email') : TAKEN;
  };

  /** Copy rows as a run does, their addresses unreachable unless it keeps them, and note each call. */
  async function copy(
    rows: Row[],
    insertRows: (sent: Row[], call: number) => OperationOutcome[] = (sent) => sent.map(answered),
    stopped: () => boolean = () => false,
    keep = false,
    { lists = new RequiredLists(), fields = LISTS } = {},
  ) {
    const neutralizer = keep ? undefined : new ContactPointNeutralizer();
    const read = rows.map((row) => ({ ...row }));
    if (neutralizer) neutralizeSyncRows(neutralizer, 'Contact', LISTS, rows);
    const calls: Row[][] = [];
    const log = vi.fn();
    const inserted = await insertCopies({
      objectApiName: 'Contact',
      rows,
      read,
      fields,
      neutralizer,
      rules: new RefusingRules(),
      lists,
      insert: async (sent) => {
        calls.push(sent.map((row) => ({ ...row })));
        return insertRows(sent, calls.length);
      },
      stopped,
      log,
    });
    return { ...inserted, calls, log, report: neutralizer?.report() };
  }

  it('writes the record without it, then in the other form of its address, and says the field', async () => {
    const run = await copy([
      { LastName: 'Doe', Email: 'jane@acme.com', LeadSource: 'Fair' },
      { LastName: 'Roe' },
    ]);

    expect(run.calls).toEqual([
      [
        { LastName: 'Doe', Email: 'jane@acme.com.invalid', LeadSource: 'Fair' },
        { LastName: 'Roe' },
      ],
      [{ LastName: 'Doe', Email: 'jane@acme.com.invalid' }],
      [{ LastName: 'Doe', Email: 'jane@acme.com.test' }],
    ]);
    expect(run.outcomes.map(({ success }) => success)).toEqual([true, true]);
    expect(run.writtenWithoutFields).toEqual({
      rows: 1,
      fields: [
        expect.objectContaining({
          field: 'LeadSource',
          refusedBy: 'restricted-picklist',
          rows: 1,
        }),
      ],
    });
    expect(run.report?.values).toBe(1);
  });

  it('counts once a record written without it and without an address kept as read, which the target takes for none', async () => {
    const statusCode = 'INVALID_EMAIL_ADDRESS';
    const message = 'Email: invalid email address: jane@acme';
    const run = await copy(
      [{ LastName: 'Doe', Email: 'jane@acme', LeadSource: 'Fair' }, { LastName: 'Roe' }],
      (sent) =>
        sent.map((row) =>
          'Email' in row && !('LeadSource' in row)
            ? {
                success: false,
                errors: [`${statusCode}: ${message}`],
                errorDetails: [{ statusCode, message, fields: ['Email'] }],
              }
            : answered(row),
        ),
      undefined,
      true,
    );

    expect(run.calls.slice(1)).toEqual([
      [{ LastName: 'Doe', Email: 'jane@acme' }],
      [{ LastName: 'Doe' }],
    ]);
    expect(run.outcomes.map(({ success }) => success)).toEqual([true, true]);
    expect(run.writtenWithoutFields).toMatchObject({
      rows: 1,
      fields: [
        { field: 'LeadSource', refusedBy: 'restricted-picklist', rows: 1 },
        { field: 'Email', refusedBy: 'invalid-email', rows: 1 },
      ],
    });
  });

  it.each(ordersOf(['list', 'address', 'sender']))(
    'writes a record refused for its %s, each named, whatever the order',
    async (_, order) => {
      const answer = answersInTurn(order.map((each) => REFUSALS[each]));
      const run = await copy(
        [{ LastName: 'Doe', ...VALUES_REFUSED_FOR_THEMSELVES }],
        (sent) => sent.map(answer),
        undefined,
        true,
      );

      expect(run.calls).toHaveLength(4);
      expect(run.calls[3]).toEqual([{ LastName: 'Doe' }]);
      expect(run.outcomes).toMatchObject([{ success: true }]);
      expect(run.writtenWithoutFields).toMatchObject({
        rows: 1,
        fields: order.map((each) => ({ field: REFUSALS[each].fields[0], rows: 1 })),
      });
    },
  );

  it('writes a record a rule refuses for its address first, then a list for its value', async () => {
    const run = await copy([{ LastName: 'Doe', Email: 'jane@acme.com', Tier__c: 'Gold' }], (sent) =>
      sent.map((row) =>
        String(row['Email']).endsWith('.invalid')
          ? refusedOn('Email')
          : answersInTurn([REFUSALS.list])(row),
      ),
    );

    expect(run.calls.slice(1)).toEqual([
      [{ LastName: 'Doe', Email: 'jane@acme.com.test', Tier__c: 'Gold' }],
      [{ LastName: 'Doe', Email: 'jane@acme.com.test' }],
    ]);
    expect(run.outcomes).toMatchObject([{ success: true }]);
    expect(run.writtenWithoutFields).toMatchObject({ rows: 1, fields: [{ field: 'Tier__c' }] });
    expect(run.report?.refusedForms).toMatchObject([{ field: 'Email', otherForm: 1 }]);
  });

  it('leaves refused a record the target takes no other way, and says nothing went without', async () => {
    const run = await copy([{ LastName: 'Doe', Level__c: 'Gold' }]);

    expect(run.calls).toHaveLength(1);
    expect(run.outcomes[0]?.success).toBe(false);
    expect(run.writtenWithoutFields).toBeUndefined();
  });

  describe('in a field the target requires', () => {
    const RETAIL = '012000000000101AAA';
    /** The list of the field, `Low` first; a retail record takes `Mid` or `High`. */
    const fields = [
      ...FIELDS,
      field('LeadSource', 'picklist'),
      { ...field('Level__c', 'picklist'), nillable: false, picklistValues: ['Low', 'Mid', 'High'] },
    ];
    const lists = (values = ['Mid', 'High']) =>
      new RequiredLists({
        recordTypePicklists: async () => new Map([['Level__c', { values, defaultValue: null }]]),
      });
    /** The target takes of a level what `takes` says, and no lead source. */
    const taking =
      (...takes: string[]) =>
      (sent: Row[]) =>
        sent.map((row) => (takes.includes(String(row['Level__c'])) ? TAKEN : answered(row)));

    it('writes the record with the first value its record type takes, and says which', async () => {
      const rows = [{ LastName: 'Doe', RecordTypeId: RETAIL, Level__c: 'Low' }];
      const run = await copy(rows, taking('Mid', 'High'), undefined, false, {
        lists: lists(),
        fields,
      });

      expect(run.calls.slice(1)).toEqual([
        [{ LastName: 'Doe', RecordTypeId: RETAIL, Level__c: 'Mid' }],
      ]);
      expect(run.outcomes[0]?.success).toBe(true);
      expect(run.writtenWithoutFields).toEqual({
        rows: 1,
        fields: [
          expect.objectContaining({
            field: 'Level__c',
            refusedBy: 'restricted-picklist',
            replacedWith: 'Mid',
            rows: 1,
          }),
        ],
      });
    });

    it('gives it one whether the target refuses its list or its address first', async () => {
      for (const addressFirst of [true, false]) {
        const rows = [
          { LastName: 'Doe', RecordTypeId: RETAIL, Email: 'jane@acme.com', Level__c: 'Low' },
        ];
        const answer = (row: Row): OperationOutcome => {
          const byRule = String(row['Email']).endsWith('.invalid') && refusedOn('Email');
          const byList = row['Level__c'] === 'Low' && answered({ Level__c: 'Low' });
          return (addressFirst ? byRule || byList : byList || byRule) || TAKEN;
        };
        const run = await copy(rows, (sent) => sent.map(answer), undefined, false, {
          lists: lists(),
          fields,
        });

        expect(run.calls).toHaveLength(3);
        expect(run.calls[2]).toEqual([
          { LastName: 'Doe', RecordTypeId: RETAIL, Email: 'jane@acme.com.test', Level__c: 'Mid' },
        ]);
        expect(run.outcomes).toMatchObject([{ success: true }]);
        expect(run.writtenWithoutFields).toMatchObject({
          rows: 1,
          fields: [{ field: 'Level__c', replacedWith: 'Mid', rows: 1 }],
        });
        expect(run.report?.refusedForms).toMatchObject([{ field: 'Email', otherForm: 1 }]);
      }
    });

    it('gives it one alone: refused with that too, the record keeps its refusal', async () => {
      const rows = [{ LastName: 'Doe', RecordTypeId: RETAIL, Level__c: 'Low' }];
      const run = await copy(rows, taking('High'), undefined, false, { lists: lists(), fields });

      expect(run.calls).toHaveLength(2);
      expect(run.outcomes[0]?.success).toBe(false);
      expect(run.writtenWithoutFields).toBeUndefined();
    });
  });

  it('sends nothing again once the cancel came, and keeps what a stop left of the second call', async () => {
    const rows = (): Row[] => [
      { LastName: 'Doe', LeadSource: 'Fair' },
      { LastName: 'Roe', LeadSource: 'Fair' },
    ];
    const cancelled = await copy(rows(), undefined, () => true);
    expect(cancelled.calls).toHaveLength(1);

    const stop = new WriteCancelledError('Contact', [TAKEN]);
    const stopped = await copy(rows(), (sent, call) => {
      if (call > 1) throw stop;
      return sent.map(answered);
    });
    expect(stopped.stoppedBy).toBe(stop);
    expect(stopped.outcomes.map(({ success }) => success)).toEqual([true, false]);
    expect(stopped.writtenWithoutFields?.rows).toBe(1);
    expect(stopped.calls).toHaveLength(2);
  });

  it('keeps the refusals, and says why, when the second call fails', async () => {
    const run = await copy([{ LastName: 'Doe', LeadSource: 'Fair' }], (sent, call) => {
      if (call > 1) throw new Error('ECONNRESET');
      return sent.map(answered);
    });

    expect(run.outcomes[0]?.success).toBe(false);
    expect(run.writtenWithoutFields).toBeUndefined();
    expect(run.log).toHaveBeenCalledWith(expect.stringContaining('ECONNRESET'));
  });
});
