import { describe, it, expect } from 'vitest';
import type { ConflictStrategy, SyncObjectConfig } from '@sandforge/shared';
import {
  OwnWriteLedger,
  RealtimeApplier,
  type ApplyPlan,
  type DescribedField,
  type OrgReader,
} from './RealtimeApplier';
import type { ChangeEvent } from './changeEvent';
import type { OperationOutcome } from '../sync/DataSync';

/*
 * The changes of the relations between contacts and accounts, in an org with
 * Contacts to Multiple Accounts. The platform makes the direct relation of a
 * contact with its account as either org takes the contact, each its own: the
 * source's change found no record by its Id, or by its key, and the target
 * refused the one written for it — the role on it was never replicated.
 */

const RELATION = 'AccountContactRelation';
const SOURCE = '07kSOURCE0000001AA';
const TARGET = '07kTARGET0000001AA';
const ACCOUNT = '001000000000001AAA';
const CONTACT = '003000000000001AAA';
const ALREADY_RELATED =
  'DUPLICATE_VALUE: This contact already has a relationship with this account. [ContactId]';

const COMMIT = Date.parse('2026-12-27T10:00:00.000Z');
const MADE = '2026-12-27T10:00:05.000+0000';
const EDITED = '2026-12-27T11:00:00.000+0000';
const SESSION_USER = '005000000000002AAA';
const COLLEAGUE = '005000000000003AAA';

const field = (name: string, createable: boolean, updateable: boolean): DescribedField => ({
  name,
  type: 'string',
  createable,
  updateable,
});
const FIELDS: DescribedField[] = [
  field('Id', false, false),
  field('AccountId', true, false),
  field('ContactId', true, false),
  field('IsDirect', false, false),
  field('Roles', true, true),
  field('Key__c', true, true),
  field('CreatedDate', false, false),
  field('LastModifiedDate', false, false),
  field('LastModifiedById', false, false),
];

type Row = Record<string, unknown>;

/** An org that holds `rows`, and answers the reads by one list of ids or keys, `IsDirect = true` beside. */
class RelationsOrg implements OrgReader {
  readonly asked: string[] = [];

  constructor(readonly rows: Row[]) {}

  async query(soql: string): Promise<Row[]> {
    this.asked.push(soql);
    const read =
      /^SELECT (.+) FROM AccountContactRelation WHERE (IsDirect = true AND )?(\w+) IN \((.*)\)(?: LIMIT \d+)?$/.exec(
        soql,
      );
    if (!read) throw new Error(`unexpected query: ${soql}`);
    const [, select, direct, by, list] = read;
    const values = list.split(', ').map((value) => value.replace(/^'|'$/g, ''));
    return this.rows
      .filter((row) => direct === undefined || row.IsDirect === true)
      .filter((row) => values.includes(String(row[by])))
      .map((row) =>
        select === 'FIELDS(ALL)'
          ? { ...row }
          : Object.fromEntries(select.split(', ').map((name) => [name, row[name] ?? null])),
      );
  }

  async describe() {
    return { fields: FIELDS };
  }
}

/** The relation the platform made in the target with the contact, untouched since unless told. */
const platformMade = (more: Row = {}): Row => ({
  Id: TARGET,
  AccountId: ACCOUNT,
  ContactId: CONTACT,
  IsDirect: true,
  Roles: null,
  Key__c: null,
  CreatedDate: MADE,
  LastModifiedDate: MADE,
  ...more,
});

const sourceRelation = (more: Row = {}): Row => ({
  Id: SOURCE,
  AccountId: ACCOUNT,
  ContactId: CONTACT,
  IsDirect: true,
  Roles: 'Decision Maker',
  Key__c: 'R-1',
  ...more,
});

/** The target's writes: an update of what it holds, an insert refused for a pair it relates already. */
function writing(target: RelationsOrg) {
  const calls: Array<{ config: SyncObjectConfig; records: Row[] }> = [];
  const write = async (config: SyncObjectConfig, records: Row[]) => {
    calls.push({ config, records });
    const outcomes = records.map((record): OperationOutcome => {
      const key = config.operation === 'update' ? 'Id' : String(config.externalIdField);
      const found = target.rows.find((row) => row[key] === record[key]);
      if (found) {
        Object.assign(found, record, {
          LastModifiedDate: EDITED,
          LastModifiedById: SESSION_USER,
        });
        return { id: String(found.Id), success: true, errors: [] };
      }
      return { success: false, errors: [ALREADY_RELATED] };
    });
    return { outcomes, notes: [] };
  };
  return { write, calls };
}

function applierOf(
  source: RelationsOrg,
  target: RelationsOrg,
  write: ReturnType<typeof writing>['write'],
  keyField: 'Id' | 'Key__c',
  conflictStrategy: ConflictStrategy = 'manual',
) {
  const plan: ApplyPlan = {
    objectApiName: RELATION,
    keyField,
    keySource: keyField,
    fieldMappings: [],
    addOnFields: [],
    transformRules: [],
    applyDeletes: false,
  };
  return new RealtimeApplier(plan, {
    source,
    target,
    write,
    conflictStrategy,
    ownWrites: new OwnWriteLedger(),
    user: async () => SESSION_USER,
  });
}

const change = (changeType: string, values: Row): ChangeEvent => ({
  channel: '/data/AccountContactRelationChangeEvent',
  replayId: 10,
  objectApiName: RELATION,
  changeType,
  recordIds: [SOURCE],
  commitTimestamp: COMMIT,
  commitUser: '005000000000001AAA',
  transactionKey: 'txn',
  changeOrigin: '',
  changedFieldNames: Object.keys(values),
  values,
});

const CREATED = change('CREATE', {
  AccountId: ACCOUNT,
  ContactId: CONTACT,
  IsDirect: true,
  Roles: 'Decision Maker',
  Key__c: 'R-1',
});

describe('RealtimeApplier — the relation the platform makes with a contact and its account', () => {
  it.each(['Id', 'Key__c'] as const)(
    'gives the target’s own the source’s role, found by its contact and account where %s finds none',
    async (keyField) => {
      const target = new RelationsOrg([platformMade()]);
      const { write, calls } = writing(target);

      const { results, held, written } = await applierOf(
        new RelationsOrg([sourceRelation()]),
        target,
        write,
        keyField,
      ).apply([CREATED]);

      expect(results).toEqual([{ outcome: 'applied' }]);
      // Made by the platform after the change, and touched by no one since: no collision.
      expect(held).toEqual([]);
      expect(calls).toHaveLength(1);
      expect(calls[0].config).toMatchObject({ operation: 'update', externalIdField: 'Id' });
      expect(calls[0].records).toEqual([{ Id: TARGET, Roles: 'Decision Maker', Key__c: 'R-1' }]);
      expect(target.rows).toEqual([
        platformMade({
          Roles: 'Decision Maker',
          Key__c: 'R-1',
          LastModifiedDate: EDITED,
          LastModifiedById: SESSION_USER,
        }),
      ]);
      expect(written).toEqual([
        {
          recordId: SOURCE,
          replayId: 10,
          fields: keyField === 'Id' ? ['Roles', 'Key__c'] : ['Roles'],
          did: 'updated',
        },
      ]);
    },
  );

  it('finds it for a later change, which names neither the contact nor the account, read back from the source', async () => {
    const target = new RelationsOrg([platformMade()]);
    const { write, calls } = writing(target);
    const source = new RelationsOrg([sourceRelation({ Roles: 'Influencer' })]);

    const { results } = await applierOf(source, target, write, 'Id').apply([
      change('UPDATE', { Roles: 'Influencer' }),
    ]);

    expect(results).toEqual([{ outcome: 'applied' }]);
    expect(source.asked).toEqual([
      `SELECT Id, ContactId, AccountId FROM ${RELATION} WHERE Id IN ('${SOURCE}')`,
    ]);
    expect(calls[0].records).toEqual([{ Id: TARGET, Roles: 'Influencer' }]);
  });

  it('holds the change when someone edited that relation since the platform made it, and writes it onto it once decided', async () => {
    const target = new RelationsOrg([
      platformMade({ Roles: 'Executive Sponsor', LastModifiedDate: EDITED }),
    ]);
    const { write, calls } = writing(target);
    const applier = applierOf(new RelationsOrg([sourceRelation()]), target, write, 'Key__c');

    const { results, held } = await applier.apply([CREATED]);

    expect(results).toEqual([{ outcome: 'held' }]);
    expect(calls).toEqual([]);
    expect(held[0]).toMatchObject({
      targetId: TARGET,
      targetValues: { Roles: 'Executive Sponsor' },
    });

    expect(await applier.resolve(held[0], 'source_wins')).toMatchObject({ success: true });
    expect(calls[0].config.operation).toBe('update');
    expect(target.rows[0]).toMatchObject({ Id: TARGET, Roles: 'Decision Maker', Key__c: 'R-1' });
  });

  it('keeps what a colleague edited of it in the second of the session’s write', async () => {
    const target = new RelationsOrg([platformMade()]);
    const { write, calls } = writing(target);
    const source = new RelationsOrg([sourceRelation()]);
    const applier = applierOf(source, target, write, 'Id', 'target_wins');
    await applier.apply([change('UPDATE', { Roles: 'Influencer' })]);
    // The session's own next write of it is no collision with the first.
    const again = await applier.apply([change('UPDATE', { Roles: 'Evaluator' })]);
    expect(again.results).toEqual([{ outcome: 'applied' }]);
    Object.assign(target.rows[0], { Roles: 'Executive Sponsor', LastModifiedById: COLLEAGUE });

    const { results } = await applier.apply([change('UPDATE', { Roles: 'Decision Maker' })]);

    expect(results).toEqual([{ outcome: 'kept-target' }]);
    expect(calls).toHaveLength(2);
    expect(target.rows[0]).toMatchObject({ Roles: 'Executive Sponsor' });
  });

  it('writes as before a relation the target holds none of, and one its key finds', async () => {
    const none = new RelationsOrg([]);
    const first = writing(none);
    const applier = applierOf(new RelationsOrg([sourceRelation()]), none, first.write, 'Key__c');
    await applier.apply([CREATED]);
    expect(first.calls[0].config).toMatchObject({ operation: 'upsert', externalIdField: 'Key__c' });

    const known = new RelationsOrg([platformMade({ Key__c: 'R-1' })]);
    const second = writing(known);
    await applierOf(
      new RelationsOrg([sourceRelation()]),
      known,
      second.write,
      'Key__c',
      'source_wins',
    ).apply([CREATED]);
    expect(second.calls[0].config.operation).toBe('upsert');
    expect(known.asked).toHaveLength(2);
  });

  it('says what the target answered when it would not list its relations', async () => {
    const target = new RelationsOrg([]);
    const query = target.query.bind(target);
    target.query = async (soql) => {
      if (soql.includes('IsDirect = true')) throw new Error('QUERY_TIMEOUT: too long');
      return query(soql);
    };
    const { write, calls } = writing(target);

    const { results } = await applierOf(
      new RelationsOrg([sourceRelation()]),
      target,
      write,
      'Key__c',
    ).apply([CREATED]);

    expect(results).toEqual([{ outcome: 'failed', error: 'QUERY_TIMEOUT: too long' }]);
    expect(calls).toEqual([]);
  });
});
