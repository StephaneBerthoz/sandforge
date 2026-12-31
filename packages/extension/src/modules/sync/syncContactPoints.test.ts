import { describe, it, expect, vi } from 'vitest';
import type { SyncObjectConfig } from '@sandforge/shared';
import { ContactPointNeutralizer } from '../forge/stages/ContactPointNeutralizer.js';
import {
  contactPointsOfResult,
  contactPointsOfRun,
  countSyncRowsWritten,
  neutralizeSyncRows,
} from './syncContactPoints.js';
import { DataSync, type DataSyncDeps, type OperationOutcome } from './DataSync.js';
import { SyncRunLinks } from './syncRowPreparation.js';
import { WriteCancelledError } from './WriteCancelledError.js';
import { targetWriteFieldsOf } from './targetWriteFields.js';
import type { FieldInfo } from '../forge/ForgeExecutor.js';

/** The target's Contact: a name, an email, a phone, and an external id that holds an address. */
const CONTACT_FIELDS = [
  { name: 'LastName', createable: true, type: 'string', length: 80 },
  { name: 'Email', createable: true, type: 'email', length: 80 },
  { name: 'Phone', createable: true, type: 'phone', length: 40 },
  { name: 'Login_Email__c', createable: true, type: 'email', length: 80 },
];

const FIELDS: FieldInfo[] = targetWriteFieldsOf({ name: 'Contact', fields: CONTACT_FIELDS })
  .fields as FieldInfo[];

describe('contactPointsOfRun', () => {
  it('neutralizes by default, and keeps the contact points of a configuration that says so', () => {
    expect(contactPointsOfRun({})).toBeInstanceOf(ContactPointNeutralizer);
    expect(contactPointsOfRun({ keepContactPoints: false })).toBeInstanceOf(
      ContactPointNeutralizer,
    );
    expect(contactPointsOfRun({ keepContactPoints: true })).toBeUndefined();
    expect(contactPointsOfRun({ keepContactPoints: true }, 'salt')).toBeUndefined();
  });

  it('gives a number the same one in the next run of the same salt, and another in a run of its own', () => {
    const written = (salt?: string): unknown => {
      const rows = [{ LastName: 'Roe', Phone: '+1 415 555 7731' }];
      neutralizeSyncRows(contactPointsOfRun({}, salt)!, 'Contact', FIELDS, rows);
      return rows[0].Phone;
    };
    expect(written('a-salt-kept')).toBe(written('a-salt-kept'));
    expect(new Set([written(), written(), written(), written()]).size).toBeGreaterThan(1);
  });
});

describe('contactPointsOfResult', () => {
  it('says what the run neutralized, field by field, as a Forge run says it', () => {
    const neutralizer = new ContactPointNeutralizer('k');
    const rows = [
      { LastName: 'Doe', Email: 'jane@acme.com', Phone: '+1 415 555 0100' },
      { LastName: 'Roe', Email: 'john@acme.com' },
      { LastName: 'Poe', Email: 'ann@acme.com' },
    ];
    neutralizeSyncRows(neutralizer, 'Contact', FIELDS, rows);
    // The second refused, the third not reached before a stop.
    countSyncRowsWritten(neutralizer, 'Contact', rows, [{ success: true }, { success: false }]);

    expect(contactPointsOfResult(neutralizer, true)).toEqual({
      neutralized: true,
      fields: [
        { objectApiName: 'Contact', field: 'Email', kind: 'email', values: 1 },
        { objectApiName: 'Contact', field: 'Phone', kind: 'phone', values: 1 },
      ],
      values: 2,
    });
  });

  it('leaves every field of a key of fields as read, and neutralizes the others', () => {
    const neutralizer = new ContactPointNeutralizer('k');
    const row = { LastName: 'Doe', Email: 'jane@acme.com', Phone: '+1 415 555 0100' };

    neutralizeSyncRows(neutralizer, 'Contact', FIELDS, [row], ['LastName', 'Email']);

    expect(row.Email).toBe('jane@acme.com');
    expect(row.Phone).not.toBe('+1 415 555 0100');
  });

  it('says nothing of a run that neutralized no value', () => {
    expect(contactPointsOfResult(new ContactPointNeutralizer('k'), true)).toBeUndefined();
  });

  it('says the forms a rule of the target refused of addresses that reached no one already', () => {
    const neutralizer = new ContactPointNeutralizer('k');
    const row: Record<string, unknown> = { LastName: 'Doe', Email: 'jane@acme.com.invalid' };
    neutralizeSyncRows(neutralizer, 'Contact', FIELDS, [row]);
    neutralizer.wrote('Contact', row, {
      sent: { ...row, Email: 'jane@acme.com.test' },
      refused: [{ field: 'Email', kind: 'email', how: 'otherForm' }],
    });

    expect(contactPointsOfResult(neutralizer, true)).toEqual({
      neutralized: true,
      fields: [],
      values: 0,
      alreadyUnreachable: 1,
      refusedForms: [
        { objectApiName: 'Contact', field: 'Email', kind: 'email', otherForm: 1, withoutField: 0 },
      ],
    });
  });

  it('says a run that keeps them wrote them as read, once it wrote a record', () => {
    expect(contactPointsOfResult(undefined, true)).toEqual({
      neutralized: false,
      fields: [],
      values: 0,
    });
    expect(contactPointsOfResult(undefined, false)).toBeUndefined();
  });
});

describe('neutralizeSyncRows', () => {
  it('puts every address under .invalid and every number in the fictional range, and counts each once its row is written', () => {
    const rows: Record<string, unknown>[] = [
      { LastName: 'Doe', Email: 'jane@acme.com', Phone: '+1 415 555 0100' },
      { LastName: 'Roe', Email: 'john@acme.com' },
    ];
    const neutralizer = new ContactPointNeutralizer('k');

    neutralizeSyncRows(neutralizer, 'Contact', FIELDS, rows);

    expect(rows[0].Email).toBe('jane@acme.com.invalid');
    expect(rows[1].Email).toBe('john@acme.com.invalid');
    // In the layout of the number it replaces.
    expect(String(rows[0].Phone)).toMatch(/^\+3 363 998 \d{4}$/);
    expect(rows[0].LastName).toBe('Doe');
    expect(neutralizer.report().values).toBe(0);
    countSyncRowsWritten(neutralizer, 'Contact', rows, [{ success: true }, { success: true }]);
    expect(neutralizer.report().values).toBe(3);
  });

  it('writes each number as a Forge run writes it: in its own layout, and one already fictional as read', () => {
    // Run against a target whose rule wants +33 X XX XX XX XX, the numbers
    // the rule refused were those the source held in another layout: written
    // as read, the same rows were refused for the same field. What a source
    // number meets of a format rule, its neutralized one meets.
    const phones = [
      '+33 6 39 98 77 01',
      '06 39 98 77 02',
      '+33639987703',
      '+33 1 99 00 77 04',
      '01 99 00 77 05',
    ];
    const rows: Record<string, unknown>[] = phones.map((Phone) => ({ Phone }));
    const asForge: Record<string, unknown>[] = phones.map((Phone) => ({ Phone }));

    neutralizeSyncRows(new ContactPointNeutralizer('k'), 'Contact', FIELDS, rows);
    const forge = new ContactPointNeutralizer('k').forObject('Contact', FIELDS);
    for (const row of asForge) forge?.(row);

    expect(rows).toEqual(asForge);
    expect(rows.slice(0, 3).map((row) => row.Phone)).toEqual(phones.slice(0, 3));
    expect(String(rows[3].Phone)).toMatch(/^\+33 6 39 98 \d{2} \d{2}$/);
    expect(String(rows[4].Phone)).toMatch(/^06 39 98 \d{2} \d{2}$/);
  });

  it('leaves the field the write matches on as read, so an upsert finds the copy an earlier run wrote', () => {
    const rows: Record<string, unknown>[] = [
      { Login_Email__c: 'jane@acme.com', Email: 'jane@acme.com' },
    ];

    neutralizeSyncRows(new ContactPointNeutralizer('k'), 'Contact', FIELDS, rows, 'Login_Email__c');

    expect(rows[0]).toEqual({
      Login_Email__c: 'jane@acme.com',
      Email: 'jane@acme.com.invalid',
    });
  });

  it('counts nothing of an object with no contact point, or of values already unreachable', () => {
    const neutralizer = new ContactPointNeutralizer('k');
    const rows: Record<string, unknown>[] = [{ LastName: 'Doe', Email: 'jane@acme.com.invalid' }];
    neutralizeSyncRows(neutralizer, 'Contact', FIELDS, rows);
    neutralizeSyncRows(
      neutralizer,
      'Account',
      [{ name: 'Name', type: 'string', queryable: true, createable: true, isReference: false }],
      [{ Name: 'Acme' }],
    );

    expect(rows[0].Email).toBe('jane@acme.com.invalid');
    expect(neutralizer.report().values).toBe(0);
  });
});

describe('a Sync write', () => {
  function objectConfig(overrides?: Partial<SyncObjectConfig>): SyncObjectConfig {
    return {
      objectApiName: 'Contact',
      operation: 'insert',
      fieldMappings: [],
      transformRules: [],
      excludedFields: [],
      addOnFields: [],
      batchSize: 200,
      insertOrder: 1,
      ...overrides,
    };
  }

  function deps(insert: DataSyncDeps['insert']): DataSyncDeps {
    const unused = vi.fn().mockResolvedValue([]);
    return {
      insert,
      update: unused,
      upsert: unused,
      delete: unused,
      describeTargetFields: async () =>
        targetWriteFieldsOf({ name: 'Contact', fields: CONTACT_FIELDS }),
    };
  }

  it('sends neutralized emails and phone numbers when the run neutralizes, counted by the run, not among its errors', async () => {
    const insert = vi
      .fn()
      .mockResolvedValue([{ id: '003000000000901AAA', success: true, errors: [] }]);
    const rows = [{ Id: '003000000000001AAA', LastName: 'Doe', Email: 'jane@acme.com' }];
    const contactPoints = new ContactPointNeutralizer('k');

    const result = await new DataSync(deps(insert)).sync(objectConfig(), rows, {
      links: new SyncRunLinks(),
      sources: rows,
      contactPoints,
    });

    const sent = insert.mock.calls[0][1] as Array<Record<string, unknown>>;
    expect(sent[0].Email).toBe('jane@acme.com.invalid');
    // The run's result says it once: among the object's errors, every Sync of
    // contacts showed it in red, in English.
    expect(contactPoints.report().fields).toEqual([
      { objectApiName: 'Contact', field: 'Email', kind: 'email', values: 1 },
    ]);
    expect(result.errors).toEqual([]);
  });

  describe('and what it counts of a write the target did not take whole', () => {
    const TAKEN: OperationOutcome = { id: '003000000000901AAA', success: true, errors: [] };
    const LOCKED: OperationOutcome = {
      success: false,
      errors: ['STRING_TOO_LONG: Title: data value too large'],
    };
    const people = (count: number) =>
      Array.from({ length: count }, (_, n) => ({
        Id: `00300000000000${n}AAA`,
        LastName: `Doe ${n}`,
        Email: `jane${n}@acme.com`,
      }));

    it('counts the emails of the records it wrote, and none of a record refused', async () => {
      const rows = people(3);
      const insert = vi.fn().mockResolvedValue([TAKEN, LOCKED, TAKEN]);
      const contactPoints = new ContactPointNeutralizer('k');

      const result = await new DataSync(deps(insert)).sync(objectConfig(), rows, {
        links: new SyncRunLinks(),
        sources: rows,
        contactPoints,
      });

      expect(result).toMatchObject({ success: 2, failed: 1 });
      expect(contactPoints.report().values).toBe(2);
    });

    it('counts those written before a cancel', async () => {
      const rows = people(3);
      const insert = vi.fn().mockRejectedValue(new WriteCancelledError('Contact', [TAKEN]));
      const contactPoints = new ContactPointNeutralizer('k');

      await expect(
        new DataSync(deps(insert)).sync(objectConfig(), rows, {
          links: new SyncRunLinks(),
          sources: rows,
          contactPoints,
        }),
      ).rejects.toBeInstanceOf(WriteCancelledError);

      expect(contactPoints.report().values).toBe(1);
    });

    it('counts no address an update leaves out, the target taking it only as a record is created', async () => {
      // Of an upsert by an external id, the first record is in the target
      // already: an update, which refuses a field set at the creation alone.
      const rows = people(2).map((row, n) => ({ ...row, Ext_Id__c: `E${n}` }));
      const fields = [
        { name: 'LastName', createable: true, updateable: true, type: 'string', length: 80 },
        { name: 'Email', createable: true, updateable: false, type: 'email', length: 80 },
        {
          name: 'Ext_Id__c',
          createable: true,
          updateable: true,
          type: 'string',
          externalId: true,
          length: 20,
        },
      ];
      const sent: Array<Array<Record<string, unknown>>> = [];
      const upsert = vi.fn(
        async (_object: string, _key: string, records: Record<string, unknown>[]) => {
          sent.push(records.map((record) => ({ ...record })));
          return records.map((record): OperationOutcome =>
            record['Ext_Id__c'] === 'E0' && 'Email' in record
              ? {
                  success: false,
                  errors: [
                    'INVALID_FIELD_FOR_INSERT_UPDATE: Unable to create/update fields: Email',
                  ],
                }
              : { ...TAKEN, created: record['Ext_Id__c'] !== 'E0' },
          );
        },
      );
      const contactPoints = new ContactPointNeutralizer('k');

      const result = await new DataSync({
        ...deps(vi.fn()),
        upsert,
        describeTargetFields: async () => targetWriteFieldsOf({ name: 'Contact', fields }),
      }).sync(objectConfig({ operation: 'upsert', externalIdField: 'Ext_Id__c' }), rows, {
        links: new SyncRunLinks(),
        sources: rows,
        contactPoints,
      });

      expect(result).toMatchObject({ success: 2, failed: 0 });
      expect(sent.at(-1)).toEqual([{ LastName: 'Doe 0', Ext_Id__c: 'E0' }]);
      expect(contactPoints.report().values).toBe(1);
    });
  });

  it('sends them as read for a run that keeps them', async () => {
    const insert = vi
      .fn()
      .mockResolvedValue([{ id: '003000000000901AAA', success: true, errors: [] }]);
    const rows = [{ Id: '003000000000001AAA', LastName: 'Doe', Email: 'jane@acme.com' }];

    await new DataSync(deps(insert)).write(objectConfig(), rows, {
      links: new SyncRunLinks(),
      sources: rows,
    });

    const sent = insert.mock.calls[0][1] as Array<Record<string, unknown>>;
    expect(sent[0].Email).toBe('jane@acme.com');
  });

  it("neutralizes a write made without a run, Real-time's, with the neutralizer it was given", async () => {
    // Real-time writes through here with no run, and copied a contact's
    // email and phone as read whatever the configuration said.
    const upsert = vi
      .fn()
      .mockResolvedValue([{ id: '003000000000901AAA', success: true, errors: [] }]);
    const rows = [{ LastName: 'Doe', Email: 'jane@acme.com', Login_Email__c: 'jane@acme.com' }];
    const config = objectConfig({ operation: 'upsert', externalIdField: 'Login_Email__c' });

    await new DataSync({
      ...deps(vi.fn()),
      upsert,
      contactPoints: new ContactPointNeutralizer('k'),
    }).write(config, rows);
    await new DataSync({ ...deps(vi.fn()), upsert }).write(config, rows);

    const neutralized = upsert.mock.calls[0][2] as Array<Record<string, unknown>>;
    expect(neutralized[0].Email).toBe('jane@acme.com.invalid');
    // The key the upsert finds the copy by is left as read.
    expect(neutralized[0].Login_Email__c).toBe('jane@acme.com');
    const asRead = upsert.mock.calls[1][2] as Array<Record<string, unknown>>;
    expect(asRead[0].Email).toBe('jane@acme.com');
  });
});
