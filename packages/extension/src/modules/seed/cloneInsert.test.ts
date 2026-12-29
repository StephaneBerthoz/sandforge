import { describe, expect, it, vi } from 'vitest';
import type { FieldInfo } from '../forge/ForgeExecutor.js';
import { ContactPointNeutralizer } from '../forge/stages/ContactPointNeutralizer.js';
import type { RefusalReads } from '../forge/stages/refusalReads.js';
import { RefusingRules } from '../forge/stages/refusingRules.js';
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
