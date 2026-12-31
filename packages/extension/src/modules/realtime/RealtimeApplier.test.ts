import { describe, it, expect, vi } from 'vitest';
import type { ConflictStrategy, SyncObjectConfig } from '@sandforge/shared';
import {
  OwnWriteLedger,
  RealtimeApplier,
  parseSalesforceDate,
  type ApplierDeps,
  type ApplyPlan,
  type DescribedField,
  type OrgReader,
} from './RealtimeApplier';
import type { ChangeEvent } from './changeEvent';
import { DataSync, type OperationOutcome } from '../sync/DataSync';
import { targetWriteFieldsOf } from '../sync/targetWriteFields';
import { parseSoql, selectFrom } from '../../test/memorySoql';
import { sayIn } from '../../test/sayIn';

/** The fields of a Lead as a describe reports them, trimmed to what the tests use. */
const LEAD_FIELDS: DescribedField[] = [
  { name: 'Id', type: 'id', createable: false, updateable: false },
  { name: 'Ext__c', type: 'string', createable: true, updateable: true },
  { name: 'Website', type: 'url', createable: true, updateable: true },
  { name: 'LastName', type: 'string', createable: true, updateable: true },
  { name: 'Company', type: 'string', createable: true, updateable: true },
  { name: 'Title', type: 'string', createable: true, updateable: true },
  { name: 'NumberOfEmployees', type: 'int', createable: true, updateable: true },
  { name: 'IsConverted', type: 'boolean', createable: true, updateable: false },
  { name: 'LastModifiedDate', type: 'datetime', createable: false, updateable: false },
];

const COMMIT = Date.parse('2026-09-23T10:00:00.000Z');
const BEFORE = '2026-09-23T09:00:00.000+0000';
const AFTER = '2026-09-23T11:00:00.000+0000';

/**
 * An org held in memory, answering the one query shape the applier sends:
 * `SELECT … FROM Lead WHERE <field> IN (…)`.
 */
class MemoryOrg implements OrgReader {
  readonly queries: Array<{ soql: string; includeDeleted: boolean }> = [];

  constructor(
    readonly rows: Array<Record<string, unknown>>,
    readonly deleted: Array<Record<string, unknown>> = [],
    private readonly options: { caseInsensitive?: boolean } = {},
  ) {}

  async query(
    soql: string,
    options?: { includeDeleted?: boolean },
  ): Promise<Array<Record<string, unknown>>> {
    const includeDeleted = options?.includeDeleted === true;
    this.queries.push({ soql, includeDeleted });
    const match = /^SELECT (.+) FROM (\w+) WHERE (\w+) IN \((.*)\)(?: LIMIT \d+)?$/.exec(soql);
    if (!match) throw new Error(`unexpected query: ${soql}`);
    const [, select, , field, list] = match;
    const fold = (v: string): string => (this.options.caseInsensitive ? v.toLowerCase() : v);
    const values = list.split(', ').map((v) => fold(v.replace(/^'|'$/g, '')));
    const pool = includeDeleted ? [...this.rows, ...this.deleted] : this.rows;
    return pool
      .filter((row) => values.includes(fold(String(row[field]))))
      .map((row) =>
        select === 'FIELDS(ALL)'
          ? { attributes: { type: 'Lead' }, ...row }
          : Object.fromEntries(select.split(', ').map((f) => [f, row[f] ?? null])),
      );
  }

  async describe() {
    return { fields: LEAD_FIELDS };
  }
}

/**
 * Sync's write path, recorded: each call answers success unless told
 * otherwise, with the id the org gives the record — the target's own, for a
 * record the key found.
 */
function recordingWrite(
  refuse?: (record: Record<string, unknown>) => string | undefined,
  idOf: (record: Record<string, unknown>, index: number) => string = (record, i) =>
    String(record['Id'] ?? `00Q00000000NEW${i}AAA`),
) {
  const calls: Array<{ config: SyncObjectConfig; records: Record<string, unknown>[] }> = [];
  const write = vi.fn(async (config: SyncObjectConfig, records: Record<string, unknown>[]) => {
    calls.push({ config, records });
    const outcomes: OperationOutcome[] = records.map((record, i) => {
      const error = refuse?.(record);
      return error
        ? { success: false, errors: [error] }
        : { id: idOf(record, i), success: true, errors: [] };
    });
    return { outcomes, notes: [] };
  });
  return { write, calls };
}

function plan(overrides: Partial<ApplyPlan> = {}): ApplyPlan {
  return {
    objectApiName: 'Lead',
    keyField: 'Ext__c',
    keySource: 'Ext__c',
    fieldMappings: [],
    addOnFields: [],
    transformRules: [],
    applyDeletes: false,
    ...overrides,
  };
}

function event(overrides: Partial<ChangeEvent> = {}): ChangeEvent {
  return {
    channel: '/data/LeadChangeEvent',
    replayId: 10,
    objectApiName: 'Lead',
    changeType: 'UPDATE',
    recordIds: ['00QSOURCE0000001AA'],
    commitTimestamp: COMMIT,
    commitUser: '005000000000001AAA',
    transactionKey: 'txn',
    changeOrigin: '',
    changedFieldNames: ['Title'],
    values: { Title: 'Buyer' },
    ...overrides,
  };
}

function applier(
  source: MemoryOrg,
  target: OrgReader,
  write: ReturnType<typeof recordingWrite>['write'],
  options: {
    plan?: Partial<ApplyPlan>;
    strategy?: ConflictStrategy;
    ledger?: OwnWriteLedger;
    copiesLost?: ApplierDeps['copiesLost'];
    copied?: ApplierDeps['copied'];
  } = {},
) {
  return new RealtimeApplier(plan(options.plan), {
    source,
    target,
    write,
    conflictStrategy: options.strategy ?? 'source_wins',
    ownWrites: options.ledger ?? new OwnWriteLedger(),
    ...(options.copiesLost ? { copiesLost: options.copiesLost } : {}),
    ...(options.copied ? { copied: options.copied } : {}),
  });
}

const sourceLead = { Id: '00QSOURCE0000001AA', Ext__c: 'K1', LastName: 'Doe', Company: 'Acme' };
const targetTwin = {
  Id: '00QTARGET0000001AA',
  Ext__c: 'K1',
  Title: 'Old',
  LastModifiedDate: BEFORE,
};

describe('RealtimeApplier — writing a change', () => {
  it('writes a change without the encrypted fields the source user reads masked', async () => {
    // Read without View Encrypted Data, a value is its mask, which the
    // session wrote into the target as if it were the value.
    const source = new MemoryOrg([sourceLead]);
    const target = new MemoryOrg([targetTwin]);
    const { write, calls } = recordingWrite();
    const maskedSourceFields = vi.fn(async () => ['Title']);
    const applying = new RealtimeApplier(plan(), {
      source,
      target,
      write,
      conflictStrategy: 'source_wins',
      ownWrites: new OwnWriteLedger(),
      maskedSourceFields,
    });

    const { results } = await applying.apply([
      event({
        changedFieldNames: ['Title', 'Company'],
        values: { Title: '****1234', Company: 'Globex' },
      }),
    ]);

    expect(results).toEqual([{ outcome: 'applied' }]);
    expect(maskedSourceFields).toHaveBeenCalledWith('Lead');
    expect(calls[0].records).toEqual([{ Company: 'Globex', Ext__c: 'K1' }]);
  });

  it('writes what an update changed onto the record its external id finds', async () => {
    const source = new MemoryOrg([sourceLead]);
    const target = new MemoryOrg([targetTwin]);
    const { write, calls } = recordingWrite();

    const { results, held } = await applier(source, target, write).apply([
      event({ values: { Title: 'Buyer', LastModifiedDate: '2026-09-23T10:00:00.000Z' } }),
    ]);

    expect(results).toEqual([{ outcome: 'applied' }]);
    expect(held).toEqual([]);
    // The key was not in the change: it is read from the source record.
    expect(source.queries[0].soql).toBe(
      "SELECT Id, Ext__c FROM Lead WHERE Id IN ('00QSOURCE0000001AA')",
    );
    expect(calls).toHaveLength(1);
    expect(calls[0].config).toMatchObject({ operation: 'upsert', externalIdField: 'Ext__c' });
    // An audit field the target will not take is not sent.
    expect(calls[0].records).toEqual([{ Title: 'Buyer', Ext__c: 'K1' }]);
  });

  it('finds its record by a number key past 2,147,483,647, which the org refuses written bare', async () => {
    class NumberedOrg extends MemoryOrg {
      async query(soql: string) {
        return selectFrom(this.rows, parseSoql(soql)).map((row) => ({ ...row }));
      }
      async describe() {
        const legacy = { name: 'Legacy__c', type: 'double', createable: true, updateable: true };
        return { fields: [...LEAD_FIELDS, legacy] };
      }
    }
    const source = new NumberedOrg([{ ...sourceLead, Legacy__c: 900000000001 }]);
    const target = new NumberedOrg([{ ...targetTwin, Legacy__c: 900000000001 }]);
    const { write, calls } = recordingWrite();
    const byNumber = { plan: { keyField: 'Legacy__c', keySource: 'Legacy__c' } };

    const { results } = await applier(source, target, write, byNumber).apply([event()]);

    expect(results).toEqual([{ outcome: 'applied' }]);
    expect(calls[0].records).toEqual([{ Title: 'Buyer', Legacy__c: 900000000001 }]);
  });

  it('creates a record the target does not have yet from a creation', async () => {
    const source = new MemoryOrg([sourceLead]);
    const target = new MemoryOrg([]);
    const { write, calls } = recordingWrite();

    const { results } = await applier(source, target, write).apply([
      event({
        changeType: 'CREATE',
        changedFieldNames: [],
        values: { Ext__c: 'K1', LastName: 'Doe', Company: 'Acme', IsConverted: false },
      }),
    ]);

    expect(results).toEqual([{ outcome: 'applied' }]);
    expect(source.queries).toEqual([]);
    expect(calls[0].records).toEqual([
      { LastName: 'Doe', Company: 'Acme', IsConverted: false, Ext__c: 'K1' },
    ]);
  });

  it('fails the change of a record a Sync copied and whose key it anonymized, rather than writing a second one', async () => {
    const [copied, made] = [sourceLead.Id, '00QSOURCE0000002AA'];
    const source = new MemoryOrg([sourceLead, { ...sourceLead, Id: made, Ext__c: 'K2' }]);
    const { write, calls } = recordingWrite();
    const copiesLost = vi.fn(async () => new Set([copied]));

    const { results } = await applier(source, new MemoryOrg([]), write, { copiesLost }).apply([
      event(),
      event({ recordIds: [made], replayId: 11 }),
    ]);

    expect(results).toEqual([
      {
        outcome: 'failed',
        error:
          'A Sync run or an earlier session copied this record and anonymized its Ext__c, left it ' +
          'out, or made the email or phone number it holds unreachable, and the session finds the ' +
          'record by it: written, the change would make a second Lead record. Match Lead by an ' +
          'external id no run changes or leaves out, or delete what that run or session created, ' +
          'in History on the Sync page or under Earlier sessions below.',
      },
      { outcome: 'applied' },
    ]);
    // The other one, which no run copied, is created whole.
    expect(calls.flatMap((call) => call.records)).toEqual([
      { LastName: 'Doe', Company: 'Acme', Title: 'Buyer', Ext__c: 'K2' },
    ]);
    // Asked of what each change would write, under its record's id.
    expect(copiesLost).toHaveBeenCalledWith(
      expect.objectContaining({ objectApiName: 'Lead', externalIdField: 'Ext__c' }),
      [
        { Id: copied, LastName: 'Doe', Company: 'Acme', Title: 'Buyer', Ext__c: 'K1' },
        { Id: made, LastName: 'Doe', Company: 'Acme', Title: 'Buyer', Ext__c: 'K2' },
      ],
    );
  });

  it('asks for no such copy of a record the key finds, nor of one matched by its Id', async () => {
    const source = new MemoryOrg([sourceLead]);
    const { write } = recordingWrite();
    const copiesLost = vi.fn(async () => new Set([sourceLead.Id]));

    const found = applier(source, new MemoryOrg([targetTwin]), write, { copiesLost });
    expect((await found.apply([event()])).results).toEqual([{ outcome: 'applied' }]);
    const byId = applier(source, new MemoryOrg([]), write, {
      copiesLost,
      plan: { keyField: 'Id', keySource: 'Id' },
    });
    expect((await byId.apply([event()])).results[0].outcome).toBe('failed');

    expect(copiesLost).not.toHaveBeenCalled();
  });

  it.each(['source_wins', 'target_wins'] as const)(
    'tells the source record of each copy it writes of an object found by a key, created or found, and of none refused, under %s',
    async (strategy) => {
      const [made, refused] = ['00QSOURCE0000002AA', '00QSOURCE0000003AA'];
      const source = new MemoryOrg([
        sourceLead,
        { ...sourceLead, Id: made, Ext__c: 'K2' },
        { ...sourceLead, Id: refused, Ext__c: 'K3' },
      ]);
      const { write } = recordingWrite(
        (record) => (record.Ext__c === 'K3' ? 'REQUIRED_FIELD_MISSING' : undefined),
        (record) => (record.Ext__c === 'K2' ? '00QTARGET0000009AA' : targetTwin.Id),
      );
      const copied = vi.fn();

      const target = new MemoryOrg([targetTwin]);
      await applier(source, target, write, { copied, strategy }).apply([
        event(),
        event({ recordIds: [made], replayId: 11 }),
        event({ recordIds: [refused], replayId: 12 }),
      ]);

      expect(copied.mock.calls.every(([object]) => object === 'Lead')).toBe(true);
      // One found goes by its Id under target wins, in a call of its own.
      expect(new Map(copied.mock.calls.flatMap(([, pairs]) => pairs))).toEqual(
        new Map([
          [sourceLead.Id, targetTwin.Id],
          [made, '00QTARGET0000009AA'],
        ]),
      );
    },
  );

  it('tells no copy of a record someone edited before its write, which the target keeps', async () => {
    const copied = vi.fn();
    const subject = new RealtimeApplier(plan(), {
      source: new MemoryOrg([sourceLead]),
      target: new MemoryOrg([targetTwin]),
      write: async (_config, [record], _contactPoints, leaves) => {
        leaves?.(record, { ...targetTwin, Title: 'Typed', LastModifiedDate: AFTER });
        return { outcomes: [{ id: targetTwin.Id, success: true, errors: [] }], notes: [] };
      },
      conflictStrategy: 'target_wins',
      ownWrites: new OwnWriteLedger(),
      copied,
    });

    const { results } = await subject.apply([event()]);

    expect(results).toEqual([{ outcome: 'kept-target' }]);
    expect(copied).not.toHaveBeenCalled();
  });

  it('creates an email without the task the platform gives it, unless the email is on a case', async () => {
    // Sent with the task read from the source, the email is refused:
    // INSUFFICIENT_ACCESS_OR_READONLY, "you cannot modify this field".
    class EmailOrg extends MemoryOrg {
      async describe() {
        return {
          fields: [
            { name: 'Ext__c', type: 'string', createable: true, updateable: true },
            { name: 'Subject', type: 'string', createable: true, updateable: true },
            { name: 'ParentId', type: 'reference', createable: true, updateable: false },
            { name: 'RelatedToId', type: 'reference', createable: true, updateable: true },
            { name: 'ActivityId', type: 'reference', createable: true, updateable: false },
          ],
        };
      }
    }
    const { write, calls } = recordingWrite();
    const created = (recordId: string, values: Record<string, unknown>): ChangeEvent =>
      event({
        channel: '/data/EmailMessageChangeEvent',
        objectApiName: 'EmailMessage',
        changeType: 'CREATE',
        recordIds: [recordId],
        changedFieldNames: [],
        values,
      });

    const { results } = await applier(new EmailOrg([]), new EmailOrg([]), write, {
      plan: { objectApiName: 'EmailMessage', keyField: 'Ext__c', keySource: 'Ext__c' },
    }).apply([
      created('02sSOURCE0000001AA', {
        Ext__c: 'E1',
        Subject: 'Offer',
        RelatedToId: '0Q0SOURCE0000001AA',
        ActivityId: '00TSOURCE0000001AA',
      }),
      created('02sSOURCE0000002AA', {
        Ext__c: 'E2',
        Subject: 'Broken',
        ParentId: '500SOURCE0000001AA',
        ActivityId: '00TSOURCE0000002AA',
      }),
    ]);

    expect(results).toEqual([{ outcome: 'applied' }, { outcome: 'applied' }]);
    expect(calls[0].config).toMatchObject({ operation: 'upsert', externalIdField: 'Ext__c' });
    expect(calls[0].records).toEqual([
      { Subject: 'Offer', RelatedToId: '0Q0SOURCE0000001AA', Ext__c: 'E1' },
      {
        Subject: 'Broken',
        ParentId: '500SOURCE0000001AA',
        ActivityId: '00TSOURCE0000002AA',
        Ext__c: 'E2',
      },
    ]);
  });

  it('writes an email without the copy of its sender, which the target writes, as it is created and as it changes', async () => {
    // Sent beside the address the run neutralized, it is a second sender:
    // UNKNOWN_EXCEPTION, "An email can't have more than 1 sender."
    class EmailOrg extends MemoryOrg {
      async describe() {
        return {
          fields: ['Ext__c', 'Subject', 'FromAddress', 'ValidatedFromAddress'].map((name) => ({
            name,
            type: name === 'ValidatedFromAddress' ? 'picklist' : 'string',
            createable: true,
            updateable: true,
          })),
        };
      }
    }
    const SENDER = 'help@example.com';
    const EMAIL = '02sSOURCE0000001AA';
    const held = { Ext__c: 'E1', FromAddress: SENDER, ValidatedFromAddress: SENDER };
    const plan = { objectApiName: 'EmailMessage', keyField: 'Ext__c', keySource: 'Ext__c' };
    const change = (more: Partial<ChangeEvent>): ChangeEvent =>
      event({
        channel: '/data/EmailMessageChangeEvent',
        objectApiName: 'EmailMessage',
        recordIds: [EMAIL],
        ...more,
      });
    const { write, calls } = recordingWrite();

    const created = await applier(new EmailOrg([]), new EmailOrg([]), write, { plan }).apply([
      change({ changeType: 'CREATE', changedFieldNames: [], values: held }),
    ]);
    const updated = await applier(
      new EmailOrg([{ Id: EMAIL, ...held }]),
      new EmailOrg([{ Id: '02sTARGET0000001AA', ...held }]),
      write,
      { plan },
    ).apply([
      change({
        changeType: 'UPDATE',
        changedFieldNames: ['FromAddress', 'ValidatedFromAddress'],
        values: { FromAddress: SENDER, ValidatedFromAddress: SENDER },
      }),
    ]);

    expect([...created.results, ...updated.results]).toEqual([
      { outcome: 'applied' },
      { outcome: 'applied' },
    ]);
    expect(calls.map((call) => call.records)).toEqual([
      [{ FromAddress: SENDER, Ext__c: 'E1' }],
      [{ FromAddress: SENDER, Ext__c: 'E1' }],
    ]);
  });

  it('copies the whole source record when an update reaches a record the target lacks', async () => {
    // Written from the update alone, the target would get a record made of
    // one field, or none: the org refuses a Lead without its required fields.
    const source = new MemoryOrg([{ ...sourceLead, Title: 'Buyer' }]);
    const target = new MemoryOrg([]);
    const { write, calls } = recordingWrite();

    const { results } = await applier(source, target, write).apply([event()]);

    expect(results).toEqual([{ outcome: 'applied' }]);
    expect(source.queries.map((q) => q.soql)).toContain(
      "SELECT FIELDS(ALL) FROM Lead WHERE Id IN ('00QSOURCE0000001AA') LIMIT 200",
    );
    expect(calls[0].records).toEqual([
      { LastName: 'Doe', Company: 'Acme', Title: 'Buyer', Ext__c: 'K1' },
    ]);
  });

  it('does not send a field the target lets nobody update onto a record it already has', async () => {
    const source = new MemoryOrg([sourceLead]);
    const target = new MemoryOrg([targetTwin]);
    const { write, calls } = recordingWrite();

    await applier(source, target, write).apply([
      event({
        changeType: 'UNDELETE',
        values: { Ext__c: 'K1', LastName: 'Doe', IsConverted: false },
      }),
    ]);

    expect(calls[0].records).toEqual([{ LastName: 'Doe', Ext__c: 'K1' }]);
  });

  it('updates by Id when the orgs share record ids', async () => {
    const source = new MemoryOrg([]);
    const target = new MemoryOrg([
      { Id: '00QSOURCE0000001AA', Title: 'Old', LastModifiedDate: BEFORE },
    ]);
    const { write, calls } = recordingWrite();

    const { results } = await applier(source, target, write, {
      plan: { keyField: 'Id', keySource: 'Id' },
    }).apply([event()]);

    expect(results).toEqual([{ outcome: 'applied' }]);
    expect(calls[0].config.operation).toBe('update');
    expect(calls[0].records).toEqual([{ Title: 'Buyer', Id: '00QSOURCE0000001AA' }]);
  });

  it('says why a record made since the copy cannot be matched by Id', async () => {
    const { write } = recordingWrite();

    const { results } = await applier(new MemoryOrg([]), new MemoryOrg([]), write, {
      plan: { keyField: 'Id', keySource: 'Id' },
    }).apply([event({ changeType: 'CREATE', values: { LastName: 'Doe' } })]);

    expect(results[0].outcome).toBe('failed');
    expect(results[0].error).toContain('No record in the target has this Id');
    expect(write).not.toHaveBeenCalled();
  });

  it('says of a change it finds no record for that the saved configuration matches on fields, and what writes it', async () => {
    const { write } = recordingWrite();

    const { results } = await applier(new MemoryOrg([]), new MemoryOrg([]), write, {
      plan: { keyField: 'Id', keySource: 'Id', matchedOnFields: ['LastName', 'Company'] },
    }).apply([event()]);

    expect(results).toEqual([
      {
        outcome: 'failed',
        error:
          'No record in the target has this Id. The saved Sync configuration matches Lead on ' +
          'LastName, Company, which a Real-Time session does not: it finds a record by its Id ' +
          'or by an external id. Run the configuration from the Sync page to write this record, ' +
          'or match Lead by an external id.',
      },
    ]);
    expect(write).not.toHaveBeenCalled();
  });

  it('writes through the mapping of a saved configuration, key included', async () => {
    const source = new MemoryOrg([{ ...sourceLead, Website: 'W-9' }]);
    const target = new MemoryOrg([
      { Id: '00QTARGET0000009AA', Ext__c: 'W-9', LastModifiedDate: BEFORE },
    ]);
    const { write, calls } = recordingWrite();

    const { results } = await applier(source, target, write, {
      plan: {
        keyField: 'Ext__c',
        keySource: 'Website',
        fieldMappings: [
          { sourceField: 'Website', targetField: 'Ext__c', type: 'rename' },
          { sourceField: 'Title', targetField: 'Company', type: 'rename' },
        ],
      },
    }).apply([event()]);

    expect(results).toEqual([{ outcome: 'applied' }]);
    expect(target.queries[0].soql).toContain("WHERE Ext__c IN ('W-9')");
    expect(calls[0].records).toEqual([{ Company: 'Buyer', Ext__c: 'W-9' }]);
  });

  it('writes what a change carries that no mapping names as it changed, and leaves out what the configuration excludes', async () => {
    // A mapping renames its field: one rename kept every other field the
    // change carried out of the target.
    const source = new MemoryOrg([{ ...sourceLead, Website: 'W-9' }]);
    const target = new MemoryOrg([
      { Id: '00QTARGET0000009AA', Ext__c: 'W-9', LastModifiedDate: BEFORE },
    ]);
    const { write, calls } = recordingWrite();

    const { results } = await applier(source, target, write, {
      plan: {
        keyField: 'Ext__c',
        keySource: 'Website',
        fieldMappings: [{ sourceField: 'Website', targetField: 'Ext__c', type: 'rename' }],
        excludedFields: ['NumberOfEmployees'],
      },
    }).apply([
      event({
        changedFieldNames: ['Title', 'Company', 'NumberOfEmployees'],
        values: { Title: 'Buyer', Company: 'Acme 2', NumberOfEmployees: 12 },
      }),
    ]);

    expect(results).toEqual([{ outcome: 'applied' }]);
    expect(calls[0].records).toEqual([{ Title: 'Buyer', Company: 'Acme 2', Ext__c: 'W-9' }]);
  });

  it('reports the refusal the target gave, record by record', async () => {
    const source = new MemoryOrg([sourceLead]);
    const target = new MemoryOrg([targetTwin]);
    const { write } = recordingWrite(() => 'FIELD_CUSTOM_VALIDATION_EXCEPTION: Title is locked');

    const { results } = await applier(source, target, write).apply([event()]);

    expect(results).toEqual([
      { outcome: 'failed', error: 'FIELD_CUSTOM_VALIDATION_EXCEPTION: Title is locked' },
    ]);
  });

  it('refuses to guess between two target records carrying the same key', async () => {
    const source = new MemoryOrg([sourceLead]);
    const target = new MemoryOrg([targetTwin, { ...targetTwin, Id: '00QTARGET0000002AA' }]);
    const { write } = recordingWrite();

    const { results } = await applier(source, target, write).apply([event()]);

    expect(results[0]).toEqual({
      outcome: 'failed',
      error: '2 records of Lead in the target have Ext__c = K1.',
    });
    expect(write).not.toHaveBeenCalled();
  });

  it('reports an overflow notice instead of a change as not applied', async () => {
    const { write } = recordingWrite();

    const { results } = await applier(new MemoryOrg([]), new MemoryOrg([]), write).apply([
      event({ changeType: 'GAP_OVERFLOW', values: {} }),
    ]);

    expect(results[0].outcome).toBe('failed');
    expect(results[0].error).toContain('overflow');
  });

  it('writes a record changed twice in one flush once, with its latest values', async () => {
    const source = new MemoryOrg([sourceLead]);
    const target = new MemoryOrg([targetTwin]);
    const { write, calls } = recordingWrite();

    const { results } = await applier(source, target, write).apply([
      event({ replayId: 10, values: { Title: 'First' } }),
      event({ replayId: 11, values: { Title: 'Second', Company: 'Acme 2' } }),
    ]);

    expect(results).toEqual([{ outcome: 'applied' }, { outcome: 'applied' }]);
    expect(calls).toHaveLength(1);
    expect(calls[0].records).toEqual([{ Title: 'Second', Company: 'Acme 2', Ext__c: 'K1' }]);
  });
});

describe('RealtimeApplier — what the target refused of a change', () => {
  /** Lead's fields with a restricted picklist and a lookup. */
  const FIELDS: DescribedField[] = [
    ...LEAD_FIELDS,
    { name: 'Status', type: 'picklist', createable: true, updateable: true },
    { name: 'Partner__c', type: 'reference', createable: true, updateable: true },
  ];
  const described = (rows: Array<Record<string, unknown>>) =>
    Object.assign(new MemoryOrg(rows), { describe: async () => ({ fields: FIELDS }) });

  /**
   * Sync's real write path over a target that refuses a row holding `Status`
   * on the picklist, and one holding `Partner__c` on a record it does not have.
   */
  function refusingTarget() {
    const sent: Array<Record<string, unknown>[]> = [];
    const answer = async (rows: Record<string, unknown>[]): Promise<OperationOutcome[]> => {
      sent.push(rows);
      return rows.map((row) =>
        'Status' in row
          ? {
              success: false,
              errors: ['INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST: bad value'],
              errorDetails: [
                {
                  statusCode: 'INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST',
                  message: 'bad value',
                  fields: ['Status'],
                },
              ],
            }
          : 'Partner__c' in row
            ? {
                success: false,
                errors: ['INVALID_CROSS_REFERENCE_KEY: invalid cross reference id'],
              }
            : { id: '00QTARGET0000001AA', success: true, errors: [] },
      );
    };
    const sync = new DataSync({
      insert: async (_o, rows) => answer(rows),
      update: async (_o, rows) => answer(rows),
      upsert: async (_o, _k, rows) => answer(rows),
      delete: async () => [],
      describeTargetFields: async () => targetWriteFieldsOf({ name: 'Lead', fields: FIELDS }),
    });
    return {
      sent,
      write: (config: SyncObjectConfig, rows: Record<string, unknown>[]) =>
        sync.write(config, rows),
    };
  }

  it('says a change not written when the target refused the only field it changed', async () => {
    const { sent, write } = refusingTarget();
    const applying = new RealtimeApplier(plan(), {
      source: described([sourceLead]),
      target: described([targetTwin]),
      write,
      conflictStrategy: 'source_wins',
      ownWrites: new OwnWriteLedger(),
    });

    const { results } = await applying.apply([
      event({ changedFieldNames: ['Status'], values: { Status: 'New one' } }),
    ]);

    // Sent again without the field, the write carried the key alone.
    expect(sent).toEqual([[{ Status: 'New one', Ext__c: 'K1' }], [{ Ext__c: 'K1' }]]);
    expect(results).toEqual([
      {
        outcome: 'failed',
        error:
          'The target refused every field of this change: Status ' +
          '(INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST: bad value).',
        leftOut: [
          { field: 'Status', reason: 'INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST: bad value' },
        ],
      },
    ]);
  });

  it('says why a change was not written in the language it is given', async () => {
    const { write } = refusingTarget();
    const applying = new RealtimeApplier(plan(), {
      source: described([sourceLead]),
      target: described([targetTwin]),
      write,
      conflictStrategy: 'source_wins',
      ownWrites: new OwnWriteLedger(),
      say: sayIn('fr'),
    });

    const { results } = await applying.apply([
      event({ changeType: 'GAP_OVERFLOW', recordIds: [] }),
      event({ recordIds: [] }),
      event({ changedFieldNames: ['Status'], values: { Status: 'New one' } }),
    ]);

    expect(results.map((result) => result.error)).toEqual([
      expect.stringMatching(/^L'org a envoyé un avis de dépassement/),
      'La modification ne nommait aucun enregistrement.',
      expect.stringMatching(/^La cible a refusé tous les champs de cette modification : Status/),
    ]);
  });

  it('names the fields a change written in part went without', async () => {
    const { write } = refusingTarget();
    const applying = new RealtimeApplier(plan(), {
      source: described([sourceLead]),
      target: described([targetTwin]),
      write,
      conflictStrategy: 'source_wins',
      ownWrites: new OwnWriteLedger(),
    });

    const { results } = await applying.apply([
      event({
        changedFieldNames: ['Status', 'Title'],
        values: { Status: 'New one', Title: 'Buyer' },
      }),
    ]);

    expect(results).toEqual([
      {
        outcome: 'applied',
        leftOut: [
          { field: 'Status', reason: 'INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST: bad value' },
        ],
      },
    ]);
  });

  it('names the lookup a record created went without, its record not in the target', async () => {
    const { sent, write } = refusingTarget();
    const applying = new RealtimeApplier(plan(), {
      source: described([sourceLead]),
      target: described([]),
      write,
      conflictStrategy: 'source_wins',
      ownWrites: new OwnWriteLedger(),
    });

    const { results } = await applying.apply([
      event({
        changeType: 'CREATE',
        changedFieldNames: [],
        values: { Ext__c: 'K1', LastName: 'Doe', Partner__c: '001SOURCE0000001AA' },
      }),
    ]);

    expect(sent[1]).toEqual([{ LastName: 'Doe', Ext__c: 'K1' }]);
    expect(results).toEqual([{ outcome: 'applied', leftOut: [{ field: 'Partner__c' }] }]);
  });

  // The record was in the target, under its key, and the feed said the change
  // was not written: read there, it called for nothing to be cleaned up.
  it('says a record created with its key alone written, and names the fields it went without', async () => {
    const { sent, write } = refusingTarget();
    const applying = new RealtimeApplier(plan(), {
      source: described([sourceLead]),
      target: described([]),
      write,
      conflictStrategy: 'source_wins',
      ownWrites: new OwnWriteLedger(),
    });

    const { results } = await applying.apply([
      event({
        changeType: 'CREATE',
        changedFieldNames: [],
        values: { Ext__c: 'K1', Partner__c: '001SOURCE0000001AA' },
      }),
    ]);

    expect(sent.at(-1)).toEqual([{ Ext__c: 'K1' }]);
    expect(results).toEqual([{ outcome: 'applied', leftOut: [{ field: 'Partner__c' }] }]);
  });

  it('says a decision not applied when the target refused every field it picked', async () => {
    const { write } = refusingTarget();
    const applying = new RealtimeApplier(plan(), {
      source: described([sourceLead]),
      target: described([targetTwin]),
      write,
      conflictStrategy: 'manual',
      ownWrites: new OwnWriteLedger(),
    });
    const change = {
      conflictId: 'Lead:00QSOURCE0000001AA:10',
      objectApiName: 'Lead',
      recordId: '00QSOURCE0000001AA',
      replayId: 10,
      changeType: 'UPDATE',
      kind: 'upsert' as const,
      record: { Status: 'New one', Title: 'Buyer', Ext__c: 'K1' },
      targetId: '00QTARGET0000001AA',
      targetValues: { Status: 'Open', Title: 'Old' },
      targetLastModified: AFTER,
    };

    const only = await applying.resolve(change, 'manual', {
      Status: { value: 'New one', source: 'source' },
    });
    const both = await applying.resolve(change, 'source_wins');

    expect(only).toEqual({
      success: false,
      resolvedValues: {},
      error:
        'The target refused every field of this change: Status ' +
        '(INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST: bad value).',
    });
    // What was written is what the target took.
    expect(both.success).toBe(true);
    expect(both.resolvedValues).toEqual({ Title: 'Buyer', Ext__c: 'K1' });
  });
});

describe('RealtimeApplier — deciding a held deletion', () => {
  const heldDeletion = {
    conflictId: 'Lead:00QSOURCE0000001AA:7',
    objectApiName: 'Lead',
    recordId: '00QSOURCE0000001AA',
    replayId: 7,
    changeType: 'DELETE',
    kind: 'delete' as const,
    record: { Ext__c: 'K1' },
    targetId: '00QTARGET0000001AA',
    targetValues: {},
    targetLastModified: AFTER,
  };

  it.each(['manual', 'merge'] as const)(
    'refuses a %s decision, which neither deletes nor keeps the record',
    async (resolution) => {
      const { write } = recordingWrite();
      const deciding = applier(new MemoryOrg([]), new MemoryOrg([targetTwin]), write, {
        strategy: 'manual',
      });

      const decided = await deciding.resolve(heldDeletion, resolution, {});

      expect(decided).toEqual({
        success: false,
        resolvedValues: {},
        error: 'A deletion is decided whole: delete the record in the target, or keep it there.',
      });
      expect(write).not.toHaveBeenCalled();
    },
  );
});

describe('RealtimeApplier — a long text sent as a difference', () => {
  const FIELDS: DescribedField[] = [
    ...LEAD_FIELDS,
    { name: 'Description', type: 'textarea', createable: true, updateable: true },
  ];
  const described = (rows: Array<Record<string, unknown>>) =>
    Object.assign(new MemoryOrg(rows), { describe: async () => ({ fields: FIELDS }) });

  it('reads the text whole from the source and writes it', async () => {
    const source = described([{ ...sourceLead, Description: 'full new text' }]);
    const { write, calls } = recordingWrite();
    const applying = new RealtimeApplier(plan(), {
      source,
      target: described([targetTwin]),
      write,
      conflictStrategy: 'source_wins',
      ownWrites: new OwnWriteLedger(),
    });

    const { results } = await applying.apply([
      event({ changedFieldNames: ['Description', 'Title'], diffFields: ['Description'] }),
    ]);

    expect(results).toEqual([{ outcome: 'applied' }]);
    expect(source.queries.map((q) => q.soql)).toContain(
      "SELECT Id, Description FROM Lead WHERE Id IN ('00QSOURCE0000001AA')",
    );
    expect(calls[0].records).toEqual([
      { Title: 'Buyer', Description: 'full new text', Ext__c: 'K1' },
    ]);
  });

  it('says the change not written when the text cannot be read whole', async () => {
    const { write, calls } = recordingWrite();
    const applying = new RealtimeApplier(plan(), {
      source: described([]),
      target: described([targetTwin]),
      write,
      conflictStrategy: 'source_wins',
      ownWrites: new OwnWriteLedger(),
    });

    const { results } = await applying.apply([
      event({
        changedFieldNames: ['Description'],
        values: { Ext__c: 'K1' },
        diffFields: ['Description'],
      }),
    ]);

    expect(results).toEqual([
      {
        outcome: 'failed',
        error: 'The source record could not be read back: it was deleted since.',
      },
    ]);
    expect(calls).toEqual([]);
  });
});

describe('RealtimeApplier — a target edited after the change', () => {
  const editedTwin = { ...targetTwin, LastModifiedDate: AFTER };

  it.each([
    ['source_wins', 'applied', true],
    ['target_wins', 'kept-target', false],
    ['newest_wins', 'kept-target', false],
  ] as const)('with %s the change is %s', async (strategy, outcome, written) => {
    const { write } = recordingWrite();

    const { results, held } = await applier(
      new MemoryOrg([sourceLead]),
      new MemoryOrg([editedTwin]),
      write,
      {
        strategy,
      },
    ).apply([event()]);

    expect(results).toEqual([{ outcome }]);
    expect(held).toEqual([]);
    expect(write).toHaveBeenCalledTimes(written ? 1 : 0);
  });

  it('with merge only what the source did not clear is written', async () => {
    const { write, calls } = recordingWrite();

    await applier(new MemoryOrg([sourceLead]), new MemoryOrg([editedTwin]), write, {
      strategy: 'merge',
    }).apply([event({ values: { Title: null, Company: 'Acme 2' } })]);

    expect(calls[0].records).toEqual([{ Company: 'Acme 2', Id: '00QTARGET0000001AA' }]);
  });

  it('with manual the change is held, with both sides, and nothing is written', async () => {
    const { write } = recordingWrite();

    const { results, held } = await applier(
      new MemoryOrg([sourceLead]),
      new MemoryOrg([editedTwin]),
      write,
      {
        strategy: 'manual',
      },
    ).apply([event({ replayId: 77 })]);

    expect(results).toEqual([{ outcome: 'held' }]);
    expect(write).not.toHaveBeenCalled();
    expect(held).toEqual([
      {
        conflictId: 'Lead:00QSOURCE0000001AA:77',
        objectApiName: 'Lead',
        recordId: '00QSOURCE0000001AA',
        replayId: 77,
        changeType: 'UPDATE',
        kind: 'upsert',
        record: { Title: 'Buyer', Ext__c: 'K1' },
        targetId: '00QTARGET0000001AA',
        targetValues: { Title: 'Old' },
        targetLastModified: '2026-09-23T11:00:00.000Z',
      },
    ]);
  });

  it.each([
    ['is named in', { ...editedTwin, Name: 'Jane Doe' }, 'Jane Doe'],
    ['does not name', editedTwin, undefined],
  ])('holds a change of a record the target %s with that name', async (_, twin, name) => {
    const target = new MemoryOrg([twin]);
    target.describe = async () => ({ fields: [...LEAD_FIELDS, { name: 'Name', nameField: true }] });

    const { held } = await applier(new MemoryOrg([sourceLead]), target, recordingWrite().write, {
      strategy: 'manual',
    }).apply([event({ replayId: 77 })]);

    expect(held.map((change) => change.recordName)).toEqual([name]);
    // The name is not among the values the change would write over.
    expect(held[0]?.targetValues).toEqual({ Title: 'Old' });
  });

  it('finds the target record whose key differs only in case, as the org does', async () => {
    // The org compares a text external id without regard to case: the upsert
    // would land on this record, so the collision check has to see it too.
    const { write } = recordingWrite();

    const { results } = await applier(
      new MemoryOrg([sourceLead]),
      new MemoryOrg([{ ...editedTwin, Ext__c: 'k1' }], [], { caseInsensitive: true }),
      write,
      { strategy: 'target_wins' },
    ).apply([event()]);

    expect(results).toEqual([{ outcome: 'kept-target' }]);
    expect(write).not.toHaveBeenCalled();
  });

  it('does not take the session’s own earlier write for a collision', async () => {
    const ledger = new OwnWriteLedger();
    ledger.record('00QTARGET0000001AA', Date.parse('2026-09-23T11:00:00.000Z'));
    const { write } = recordingWrite();

    const { results } = await applier(
      new MemoryOrg([sourceLead]),
      new MemoryOrg([editedTwin]),
      write,
      {
        strategy: 'manual',
        ledger,
      },
    ).apply([event()]);

    expect(results).toEqual([{ outcome: 'applied' }]);
  });

  // Sent with its key alone, it changed no value but the record's date and who
  // edited it last; held, there was nothing to decide.
  it.each(['source_wins', 'manual'] as const)(
    'sends nothing of a change of fields the target lacks or lets no one write, under %s',
    async (strategy) => {
      const { write } = recordingWrite();
      const target = new MemoryOrg([{ ...targetTwin, LastModifiedDate: AFTER }]);

      const { results, held } = await applier(new MemoryOrg([sourceLead]), target, write, {
        strategy,
      }).apply([event({ values: { OnlyInTheSource__c: 'x', IsConverted: true } })]);

      expect(results).toEqual([{ outcome: 'nothing-to-write' }]);
      expect(held).toEqual([]);
      expect(write).not.toHaveBeenCalled();
    },
  );

  it('remembers the edit its own write left, so the next change to the record is no collision', async () => {
    const ledger = new OwnWriteLedger();
    const row = { ...targetTwin };
    const target = new MemoryOrg([row]);
    const { write } = recordingWrite(undefined, () => {
      row.LastModifiedDate = AFTER;
      return row.Id;
    });
    const subject = applier(new MemoryOrg([sourceLead]), target, write, {
      strategy: 'source_wins',
      ledger,
    });

    await subject.apply([event()]);

    const left = Date.parse('2026-09-23T11:00:00.000Z');
    expect(ledger.editedAt('00QTARGET0000001AA', left)).toBe(
      Date.parse('2026-09-23T09:00:00.000Z'),
    );
    // Dated otherwise since, it is someone's edit.
    expect(ledger.editedAt('00QTARGET0000001AA', left + 1_000)).toBe(left + 1_000);
  });
});

describe('RealtimeApplier — a change that names several records', () => {
  const letters = ['A', 'B', 'C', 'D', 'E'] as const;
  const sourceId = (letter: string): string => `00QSOURCE000000${letter}AA`;
  const targetId = (letter: string): string => `00QTARGET000000${letter}AA`;
  const [A, B, C, D, E] = letters.map(sourceId);
  const source = (): MemoryOrg =>
    new MemoryOrg(
      letters.map((l) => ({ Id: sourceId(l), Ext__c: l })),
      letters.map((l) => ({ Id: sourceId(l), Ext__c: l })),
    );
  /** The twins of the five, those named edited in the target after the change. */
  const target = (...edited: string[]): MemoryOrg =>
    new MemoryOrg(
      letters.map((l) => ({
        Id: targetId(l),
        Ext__c: l,
        Title: 'Old',
        LastModifiedDate: edited.includes(l) ? AFTER : BEFORE,
      })),
    );
  const all = event({ recordIds: [A, B, C, D, E] });

  it('says of each whether it was written, kept or refused, and why', async () => {
    const { write } = recordingWrite((record) =>
      record['Ext__c'] === 'D' || record['Id'] === targetId('D')
        ? 'ENTITY_IS_LOCKED: locked'
        : undefined,
    );

    const { results, written } = await applier(source(), target('B', 'C'), write, {
      strategy: 'target_wins',
    }).apply([all]);

    expect(results).toEqual([
      {
        outcome: 'in-part',
        parts: [
          { outcome: 'applied', recordIds: [A, E] },
          { outcome: 'kept-target', recordIds: [B, C] },
          { outcome: 'failed', recordIds: [D], error: expect.stringContaining('locked') },
        ],
      },
    ]);
    expect(written.map(({ recordId }) => recordId)).toEqual([A, E]);
  });

  it('holds those edited in the target, and says the others written', async () => {
    const { write } = recordingWrite();

    const { results, held } = await applier(source(), target('B', 'C'), write, {
      strategy: 'manual',
    }).apply([all]);

    expect(results).toEqual([
      {
        outcome: 'in-part',
        parts: [
          { outcome: 'applied', recordIds: [A, D, E] },
          { outcome: 'held', recordIds: [B, C] },
        ],
      },
    ]);
    expect(held.map(({ recordId }) => recordId)).toEqual([B, C]);
  });

  it('says of each of those it deletes whether it went, was kept, or was gone already', async () => {
    const { write } = recordingWrite();
    const org = target('B');
    org.rows.splice(2, 1);

    const { results, written } = await applier(source(), org, write, {
      strategy: 'target_wins',
      plan: { applyDeletes: true },
    }).apply([event({ recordIds: [A, B, C, D, E], changeType: 'DELETE', values: {} })]);

    expect(results).toEqual([
      {
        outcome: 'in-part',
        parts: [
          { outcome: 'applied', recordIds: [A, D, E] },
          { outcome: 'kept-target', recordIds: [B] },
          { outcome: 'nothing-to-write', recordIds: [C] },
        ],
      },
    ]);
    expect(written.filter(({ did }) => did === 'deleted').map((w) => w.recordId)).toEqual([
      A,
      D,
      E,
    ]);
  });

  it('leaves held those it held when the write of the others broke', async () => {
    const write = vi.fn(async () => Promise.reject(new Error('socket hang up')));

    const { results, held } = await applier(source(), target('B'), write, {
      strategy: 'manual',
    }).apply([event({ recordIds: [A, B] })]);

    expect(results).toEqual([
      {
        outcome: 'in-part',
        parts: [
          { outcome: 'failed', recordIds: [A], error: 'socket hang up' },
          { outcome: 'held', recordIds: [B] },
        ],
      },
    ]);
    expect(held.map(({ recordId }) => recordId)).toEqual([B]);
  });

  it('names the earlier changes a held one stands for', async () => {
    const { write } = recordingWrite();

    const { held } = await applier(source(), target('A'), write, { strategy: 'manual' }).apply([
      event({ recordIds: [A], replayId: 10 }),
      event({ recordIds: [A, B], replayId: 11, values: { Company: 'Globex' } }),
      event({ recordIds: [A], replayId: 12, values: { Title: 'Chief' } }),
    ]);

    expect(held).toMatchObject([{ recordId: A, replayId: 12, earlierReplayIds: [10, 11] }]);
  });
});

describe('RealtimeApplier — deletions', () => {
  const deletedSource = { ...sourceLead, IsDeleted: true };

  it('deletes the twin of a record deleted in the source, found through the recycle bin', async () => {
    const source = new MemoryOrg([], [deletedSource]);
    const target = new MemoryOrg([targetTwin]);
    const { write, calls } = recordingWrite();

    const { results } = await applier(source, target, write, {
      plan: { applyDeletes: true },
    }).apply([event({ changeType: 'DELETE', values: {}, changedFieldNames: [] })]);

    expect(results).toEqual([{ outcome: 'applied' }]);
    expect(source.queries[0]).toEqual({
      soql: "SELECT Id, Ext__c FROM Lead WHERE Id IN ('00QSOURCE0000001AA')",
      includeDeleted: true,
    });
    expect(calls[0].config.operation).toBe('delete');
    expect(calls[0].records).toEqual([{ Id: '00QTARGET0000001AA' }]);
  });

  // What a held change of the record can no longer write, once this one went.
  it('says which fields it wrote of each record, those the target refused included, and none for a deletion', async () => {
    const target = new MemoryOrg([targetTwin]);
    const { write } = recordingWrite((record) =>
      record['Title'] === 'Refused' ? 'ENTITY_IS_LOCKED: locked' : undefined,
    );
    const subject = applier(new MemoryOrg([sourceLead], [sourceLead]), target, write, {
      plan: { applyDeletes: true },
    });

    const updated = await subject.apply([
      event({ replayId: 10 }),
      event({ replayId: 11, changedFieldNames: ['Company'], values: { Company: 'Beta' } }),
    ]);
    expect(updated.written).toEqual([
      {
        recordId: '00QSOURCE0000001AA',
        replayId: 11,
        fields: ['Title', 'Company'],
        did: 'updated',
      },
    ]);

    const refused = await subject.apply([event({ replayId: 12, values: { Title: 'Refused' } })]);
    expect(refused.written).toEqual([]);

    const deleted = await subject.apply([
      event({ replayId: 13, changeType: 'DELETE', values: {} }),
    ]);
    expect(deleted.written).toEqual([
      { recordId: '00QSOURCE0000001AA', replayId: 13, did: 'deleted' },
    ]);
  });

  it('never says applied a deletion whose copy the saved configuration matched on fields, under another Id', async () => {
    const { write } = recordingWrite();
    const plan = { applyDeletes: true, keyField: 'Id', keySource: 'Id' };
    const deletion = event({ changeType: 'DELETE', values: {} });

    const matched = await applier(new MemoryOrg([]), new MemoryOrg([targetTwin]), write, {
      plan: { ...plan, matchedOnFields: ['LastName'] },
    }).apply([deletion]);
    expect(matched.results).toEqual([
      {
        outcome: 'failed',
        error:
          'No record in the target has this Id. The saved Sync configuration matches Lead on ' +
          'LastName, which a Real-Time session does not: it finds a record by its Id or by an ' +
          'external id. If a run copied this record, delete its copy in the target yourself, or ' +
          'match Lead by an external id.',
      },
    ]);
    expect(matched.written).toEqual([]);

    // Matched by Id, a record the target has none of has no copy left there.
    const byId = await applier(new MemoryOrg([]), new MemoryOrg([targetTwin]), write, {
      plan,
    }).apply([deletion]);
    expect(byId.results).toEqual([{ outcome: 'nothing-to-write' }]);
    expect(write).not.toHaveBeenCalled();
  });

  it('leaves the target alone when deletes are not applied', async () => {
    const { write } = recordingWrite();

    const { results } = await applier(new MemoryOrg([]), new MemoryOrg([targetTwin]), write).apply([
      event({ changeType: 'DELETE', values: {} }),
    ]);

    expect(results).toEqual([{ outcome: 'deletes-off' }]);
    expect(write).not.toHaveBeenCalled();
  });

  it('says so of a batch’s deletions too, an object the target would not describe included', async () => {
    const { write } = recordingWrite();
    const target = new MemoryOrg([targetTwin]);
    vi.spyOn(target, 'describe').mockRejectedValue(new Error('INVALID_TYPE'));

    const found = await applier(new MemoryOrg([]), target, write).deletions([
      event({ changeType: 'DELETE', values: {} }),
    ]);

    expect(found.ids).toEqual([]);
    const settled = await found.settle({
      any: false,
      answerOf: () => ({ success: false, errors: [] }),
      editedAt: () => undefined,
    });
    expect(settled.results).toEqual([{ outcome: 'deletes-off' }]);
  });

  it('says why when the deleted record is no longer in the recycle bin', async () => {
    const { write } = recordingWrite();

    const { results } = await applier(new MemoryOrg([]), new MemoryOrg([targetTwin]), write, {
      plan: { applyDeletes: true },
    }).apply([event({ changeType: 'DELETE', values: {} })]);

    expect(results[0].outcome).toBe('failed');
    expect(results[0].error).toContain('recycle bin');
  });

  it('holds a deletion of a record the target edited since, when asked to', async () => {
    const { write } = recordingWrite();

    const { results, held } = await applier(
      new MemoryOrg([], [deletedSource]),
      new MemoryOrg([{ ...targetTwin, LastModifiedDate: AFTER }]),
      write,
      { plan: { applyDeletes: true }, strategy: 'manual' },
    ).apply([event({ changeType: 'DELETE', values: {} })]);

    expect(results).toEqual([{ outcome: 'held' }]);
    expect(held[0]).toMatchObject({ kind: 'delete', targetId: '00QTARGET0000001AA' });
    expect(write).not.toHaveBeenCalled();
  });

  it('counts what the target would delete along with a record whose deletion is held', async () => {
    const { write } = recordingWrite();
    const leads = new MemoryOrg([{ ...targetTwin, LastModifiedDate: AFTER }]);
    const target: OrgReader = {
      query: async (soql) =>
        soql.includes('FROM Task')
          ? [{ Id: '00TTARGET0000001AA', WhoId: '00QTARGET0000001AA' }]
          : leads.query(soql),
      describe: async (name) => ({
        fields: LEAD_FIELDS,
        childRelationships:
          name === 'Lead' ? [{ childSObject: 'Task', field: 'WhoId', cascadeDelete: true }] : [],
      }),
      workedObjects: async () => new Set(['Lead', 'Task']),
    };

    const { held } = await applier(new MemoryOrg([], [deletedSource]), target, write, {
      plan: { applyDeletes: true },
      strategy: 'manual',
    }).apply([event({ changeType: 'DELETE', values: {} })]);

    expect(held[0]).toMatchObject({
      kind: 'delete',
      goesAlong: [{ objectApiName: 'Task', records: 1 }],
    });
    expect(write).not.toHaveBeenCalled();
  });

  it('does not let a creation overtake a deletion made before it in the same flush', async () => {
    const source = new MemoryOrg([sourceLead], [deletedSource]);
    const target = new MemoryOrg([targetTwin]);
    const { write, calls } = recordingWrite();

    await applier(source, target, write, { plan: { applyDeletes: true } }).apply([
      event({ changeType: 'DELETE', values: {}, recordIds: ['00QSOURCE0000001AA'] }),
      event({
        changeType: 'UNDELETE',
        values: { Ext__c: 'K1', LastName: 'Doe', Company: 'Acme' },
        recordIds: ['00QSOURCE0000001AA'],
      }),
    ]);

    expect(calls.map((c) => c.config.operation)).toEqual(['delete', 'upsert']);
  });
});

describe('RealtimeApplier — deciding a held change', () => {
  async function heldChange(
    strategyTarget = new MemoryOrg([{ ...targetTwin, LastModifiedDate: AFTER }]),
  ) {
    const { write, calls } = recordingWrite(undefined, () => targetTwin.Id);
    const copied = vi.fn();
    const subject = applier(new MemoryOrg([sourceLead]), strategyTarget, write, {
      strategy: 'manual',
      copied,
    });
    const { held } = await subject.apply([
      event({ values: { Title: 'Buyer', NumberOfEmployees: 5 } }),
    ]);
    return { subject, change: held[0], write, calls, copied };
  }

  it('writes the change as it came when the source wins', async () => {
    const { subject, change, calls, copied } = await heldChange();
    expect(copied).not.toHaveBeenCalled();

    const resolution = await subject.resolve(change, 'source_wins');

    expect(resolution.success).toBe(true);
    expect(resolution.resolvedValues).toEqual({
      Title: 'Buyer',
      NumberOfEmployees: 5,
      Ext__c: 'K1',
    });
    // Its copy told, as that of a change written at once.
    expect(copied).toHaveBeenCalledWith('Lead', [[sourceLead.Id, targetTwin.Id]]);
    expect(calls[0].records).toEqual([
      { Title: 'Buyer', NumberOfEmployees: 5, Id: '00QTARGET0000001AA' },
    ]);
  });

  it('writes the values picked field by field, typed as the target field holds them', async () => {
    const { subject, change, calls } = await heldChange();

    const resolution = await subject.resolve(change, 'manual', {
      NumberOfEmployees: { value: '12', source: 'manual' },
    });

    expect(resolution.success).toBe(true);
    expect(calls[0].records).toEqual([{ NumberOfEmployees: 12, Id: '00QTARGET0000001AA' }]);
  });

  // Sent, the value the target already held fired its automation, moved its
  // modification date and counted among the records written over.
  it('leaves out the fields picked from the target, and sends nothing when no other is picked', async () => {
    const { subject, change, write, calls } = await heldChange();

    expect(
      await subject.resolve(change, 'manual', {
        Title: { value: 'Old', source: 'target' },
        NumberOfEmployees: { value: 3, source: 'target' },
      }),
    ).toEqual({ success: true, resolvedValues: {} });
    expect(write).not.toHaveBeenCalled();

    const mixed = await subject.resolve(change, 'manual', {
      Title: { value: 'Buyer', source: 'source' },
      NumberOfEmployees: { value: 3, source: 'target' },
    });
    expect(mixed.success).toBe(true);
    expect(mixed.resolvedValues).toEqual({ Title: 'Buyer', Ext__c: 'K1' });
    expect(calls.map((call) => call.records)).toEqual([
      [{ Title: 'Buyer', Id: '00QTARGET0000001AA' }],
    ]);
  });

  it('writes nothing when the target wins', async () => {
    const { subject, change, write } = await heldChange();

    const resolution = await subject.resolve(change, 'target_wins');

    expect(resolution).toEqual({ success: true, resolvedValues: {} });
    expect(write).not.toHaveBeenCalled();
  });

  it('says so when the target refuses the decided change', async () => {
    const target = new MemoryOrg([{ ...targetTwin, LastModifiedDate: AFTER }]);
    const write = vi.fn(async () => ({
      outcomes: [{ success: false, errors: ['ENTITY_IS_LOCKED: locked'] }],
      notes: [],
    }));
    const subject = new RealtimeApplier(plan(), {
      source: new MemoryOrg([sourceLead]),
      target,
      write,
      conflictStrategy: 'manual',
      ownWrites: new OwnWriteLedger(),
    });
    const { held } = await subject.apply([event()]);

    const resolution = await subject.resolve(held[0], 'source_wins');

    expect(resolution).toEqual({
      success: false,
      resolvedValues: {},
      error: 'ENTITY_IS_LOCKED: locked',
    });
  });
});

describe('parseSalesforceDate', () => {
  it('reads the offset REST writes without a colon', () => {
    expect(parseSalesforceDate('2026-09-23T11:00:00.000+0000')).toBe(
      Date.parse('2026-09-23T11:00:00.000Z'),
    );
    expect(parseSalesforceDate('2026-09-23T11:00:00.000Z')).toBe(
      Date.parse('2026-09-23T11:00:00.000Z'),
    );
    expect(parseSalesforceDate('soon')).toBeNull();
    expect(parseSalesforceDate(undefined)).toBeNull();
  });
});
