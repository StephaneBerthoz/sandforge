import { describe, expect, it } from 'vitest';
import type { SyncConfig, SyncObjectConfig, SyncWriteCheck } from '@sandforge/shared';
import type { ConfigStore } from '../../core/storage/ConfigStore.js';
import { fakeId } from '../../test/sampleSource.js';
import { ConflictResolver } from './ConflictResolver.js';
import { DataSync, type OperationOutcome } from './DataSync.js';
import { relationsMadeAgainWords } from './deletionTies.js';
import { FieldMappingService } from './FieldMapping.js';
import { wentAlongWords, wouldGoAlongWords } from './goneAlong.js';
import { RUN_NOTES } from './runNotes.js';
import {
  scopeFingerprint,
  type SyncDeltaLoad,
  type SyncDeltaReads,
  type SyncDeltaStore,
  type SyncWatermark,
} from './SyncDelta.js';
import { SyncConfigStore } from './SyncConfigStore.js';
import { SyncOrchestrator, type SyncOrchestratorDeps } from './SyncOrchestrator.js';
import type { SyncCountedWrite, SyncWriteGate } from './SyncRunGate.js';
import { targetWriteFieldsOf } from './targetWriteFields.js';
import { TransformPipeline } from './TransformPipeline.js';
import { WriteCancelledError } from './WriteCancelledError.js';

/*
 * A delta run whose source moved a contact from one account to another, then
 * deleted the first, as a merge of accounts leaves it. The fake target deletes
 * an account's contacts with it, as the platform does.
 */

type Row = Record<string, unknown>;

const field = (name: string, type = 'string', more: object = {}) => ({
  name,
  type,
  createable: name !== 'Id',
  updateable: name !== 'Id',
  ...more,
});
const KEY = field('Ext_Id__c', 'string', { externalId: true, idLookup: true });
/** What an account's describe lists at it: its contacts go with it, a case keeps it. */
const UNDER_AN_ACCOUNT = [
  { childSObject: 'Contact', field: 'AccountId', cascadeDelete: true },
  { childSObject: 'Case', field: 'AccountId', restrictedDelete: true },
];
const DESCRIBES = {
  Account: targetWriteFieldsOf({
    name: 'Account',
    createable: true,
    updateable: true,
    fields: [field('Id', 'id'), KEY, field('Name')],
    childRelationships: UNDER_AN_ACCOUNT,
  }),
  Contact: targetWriteFieldsOf({
    name: 'Contact',
    createable: true,
    updateable: true,
    fields: [
      field('Id', 'id'),
      KEY,
      field('LastName'),
      field('AccountId', 'reference', { referenceTo: ['Account'] }),
    ],
  }),
  Case: targetWriteFieldsOf({
    name: 'Case',
    createable: true,
    updateable: true,
    fields: [field('Id', 'id'), KEY, field('AccountId', 'reference', { referenceTo: ['Account'] })],
  }),
};
type Name = keyof typeof DESCRIBES;
/** An org with Contacts to Multiple Accounts: a relation goes with its account as with its contact. */
const RELATION = 'AccountContactRelation';
const WITH_RELATIONS: Record<string, ReturnType<typeof targetWriteFieldsOf>> = {
  ...DESCRIBES,
  Account: targetWriteFieldsOf({
    name: 'Account',
    createable: true,
    updateable: true,
    fields: [field('Id', 'id'), KEY, field('Name')],
    childRelationships: [
      ...UNDER_AN_ACCOUNT,
      { childSObject: RELATION, field: 'AccountId', cascadeDelete: true },
    ],
  }),
  [RELATION]: targetWriteFieldsOf({
    name: RELATION,
    createable: true,
    updateable: true,
    undeletable: false,
    fields: [
      field('Id', 'id'),
      field('ContactId', 'reference', { referenceTo: ['Contact'] }),
      field('AccountId', 'reference', { referenceTo: ['Account'] }),
      field('Roles'),
    ],
  }),
};
/** The same org, whose tasks go with the account and with the contact they name. */
const WITH_TASKS: Record<string, ReturnType<typeof targetWriteFieldsOf>> = {
  ...WITH_RELATIONS,
  Account: targetWriteFieldsOf({
    name: 'Account',
    createable: true,
    updateable: true,
    fields: [field('Id', 'id'), KEY, field('Name')],
    childRelationships: [
      ...UNDER_AN_ACCOUNT,
      { childSObject: RELATION, field: 'AccountId', cascadeDelete: true },
      { childSObject: 'Task', field: 'WhatId', cascadeDelete: true },
    ],
  }),
  Contact: targetWriteFieldsOf({
    name: 'Contact',
    createable: true,
    updateable: true,
    fields: [
      field('Id', 'id'),
      KEY,
      field('LastName'),
      field('AccountId', 'reference', { referenceTo: ['Account'] }),
    ],
    childRelationships: [{ childSObject: 'Task', field: 'WhoId', cascadeDelete: true }],
  }),
  Task: targetWriteFieldsOf({ name: 'Task', fields: [field('Id', 'id')], childRelationships: [] }),
};
/** The same objects, an account naming its key contact: a cycle no order of the two breaks. */
const IN_A_CYCLE = {
  ...DESCRIBES,
  Account: targetWriteFieldsOf({
    name: 'Account',
    createable: true,
    updateable: true,
    fields: [
      field('Id', 'id'),
      KEY,
      field('Name'),
      field('Key_Contact__c', 'reference', { referenceTo: ['Contact'] }),
    ],
    childRelationships: UNDER_AN_ACCOUNT,
  }),
};

const [A, B, C] = [fakeId('001', 1), fakeId('001', 2), fakeId('003', 1)];
const [AT, BT, CT] = [fakeId('001', 901), fakeId('001', 902), fakeId('003', 901)];
const [K, KT] = [fakeId('500', 1), fakeId('500', 901)];
const FIRST = '2026-10-13T09:00:00.000Z';
/** Who the target says changed last a record the run wrote. */
const BY_THE_RUN = { LastModifiedById: fakeId('005', 1) };
const LATEST = '2026-10-13T12:00:00.000Z';

const object = (objectApiName: Name, insertOrder: number): SyncObjectConfig => ({
  objectApiName,
  operation: 'upsert',
  externalIdField: 'Ext_Id__c',
  fieldMappings: [],
  transformRules: [],
  excludedFields: [],
  addOnFields: [],
  batchSize: 200,
  insertOrder,
});

/** The contacts written before the accounts, which a cycle of the two alone allows. */
const CONTACTS_FIRST = [object('Contact', 0), object('Account', 1)];

/** What a test sets of the configuration, and of its contacts. */
interface Set {
  /** The filter of the contacts, of which the reads of the source return what it keeps. */
  contactsWhere?: string;
  contacts?: Partial<SyncObjectConfig>;
  run?: Partial<SyncConfig>;
}

const config = ({ contactsWhere, contacts, run }: Set = {}): SyncConfig => ({
  id: 'cfg-deletes',
  name: 'Accounts and contacts',
  description: '',
  sourceOrgId: 'src-org',
  targetOrgId: 'tgt-org',
  direction: 'source_to_target',
  mode: 'delta',
  propagateDeletes: true,
  objects: [
    object('Account', 0),
    { ...object('Contact', 1), ...(contactsWhere ? { where: contactsWhere } : {}), ...contacts },
  ],
  conflictStrategy: 'source_wins',
  enableRollback: false,
  createdAt: '2026-10-01T00:00:00.000Z',
  updatedAt: '2026-10-01T00:00:00.000Z',
  ...run,
});

/** The two orgs once the source moved the contact and deleted its first account, a run before. */
function orgs(
  given: Set & {
    refuse?: Name;
    /** The object whose deletes the target refuses. */
    refuseDelete?: Name;
    cut?: Name;
    /** Whether a higher bound would have the read cut short read more. */
    raisable?: boolean;
    cancelDeletes?: boolean;
    describes?: boolean;
    /** Whether an account names its key contact too. */
    cycle?: boolean;
    /** Whether the target relates contacts to several accounts. */
    related?: boolean;
    /** Whether the target's tasks go with what they name, and the run is told its objects. */
    tasks?: boolean;
    /** What is told of what the run deletes, as its file is. */
    creations?: SyncOrchestratorDeps['creations'];
    /** What keeps what the relations taken hold. */
    keepRelations?: SyncOrchestratorDeps['keepRelations'];
    /** Whether the live account carries no key, for which a run holds it back. */
    keyless?: boolean;
    /** Whether the target refuses the reads of its contacts. */
    refuseReads?: boolean;
    /** Whether it refuses to say which account each contact to delete is under. */
    refuseLookups?: boolean;
    /** The gate the run is held to before its first write. */
    writeGate?: SyncWriteGate;
    /** Where the run keeps its watermarks, in place of {@link orgs}' own. */
    deltaStore?: SyncDeltaStore;
  } = {},
) {
  const source: Record<Name, Row[]> = {
    Account: [{ Id: B, Ext_Id__c: given.keyless ? null : 'B', Name: 'B' }],
    Contact: [{ Id: C, Ext_Id__c: 'C', LastName: 'C', AccountId: B }],
    Case: [],
  };
  const deleted: Record<Name, Row[]> = {
    Account: [{ Id: A, Ext_Id__c: 'A', Name: 'A' }],
    Contact: [],
    Case: [],
  };
  const target = new Map<string, Row & { type: Name }>([
    [AT, { Id: AT, Ext_Id__c: 'A', Name: 'A', type: 'Account' }],
    [BT, { Id: BT, Ext_Id__c: 'B', Name: 'B', type: 'Account' }],
    [
      CT,
      { Id: CT, Ext_Id__c: 'C', LastName: 'C', AccountId: AT, Kept__c: 'by hand', type: 'Contact' },
    ],
  ]);
  const calls: string[] = [];
  const stop = new AbortController();
  /** Each object's watermark, as the run before recorded it. */
  const marks = new Map<string, SyncWatermark>(
    config(given).objects.map((one) => [
      one.objectApiName,
      {
        sourceOrgId: 'src-org',
        targetOrgId: 'tgt-org',
        objectApiName: one.objectApiName,
        watermark: FIRST,
        fingerprint: scopeFingerprint(config(given), one),
        recordedAt: FIRST,
      },
    ]),
  );
  const held = (name: Name, key: string, value: unknown) =>
    [...target.values()].filter((row) => row.type === name && row[key] === value);

  const deltaReads: SyncDeltaReads = {
    latestModstamp: async () => LATEST,
    deletedRows: async (name) => ({ records: deleted[name as Name], truncated: false }),
    heldInSource: async (name, key, values) =>
      new Set(
        source[name as Name]
          .map((row) => String(row[key]).toLowerCase())
          .filter((value) => values.map((v) => String(v).toLowerCase()).includes(value)),
      ),
    targetIdsByKey: async (name, key, keys) =>
      new Map(
        keys.map((value) => [
          String(value).toLowerCase(),
          held(name as Name, key, value).map((row) => String(row.Id)),
        ]),
      ),
  };
  const describeTargetFields = async (name: string) =>
    (given.tasks
      ? WITH_TASKS
      : given.related
        ? WITH_RELATIONS
        : given.cycle
          ? IN_A_CYCLE
          : DESCRIBES
    )[name as Name];
  const dataSync = new DataSync({
    insert: async () => {
      throw new Error('a delta configuration never inserts');
    },
    update: async (name, rows) => {
      calls.push(`update ${name}`);
      return rows.map((row) => {
        if (typeof row.AccountId === 'string' && !target.has(row.AccountId)) {
          return { success: false, errors: ['INVALID_CROSS_REFERENCE_KEY: invalid id'] };
        }
        Object.assign(target.get(String(row.Id)) ?? {}, row, BY_THE_RUN);
        return { id: String(row.Id), success: true, errors: [] };
      });
    },
    upsert: async (name, key, rows) => {
      calls.push(`upsert ${name}`);
      return rows.map((row): OperationOutcome => {
        if (given.refuse === name) {
          return { success: false, errors: ['FIELD_CUSTOM_VALIDATION_EXCEPTION: No'] };
        }
        const [found] = held(name as Name, key, row[key]);
        if (found) {
          Object.assign(found, row, BY_THE_RUN);
          return { id: String(found.Id), success: true, errors: [], created: false };
        }
        const id = fakeId(name === 'Account' ? '001' : '003', 950 + target.size);
        target.set(id, { ...row, Id: id, type: name as Name });
        return { id, success: true, errors: [], created: true };
      });
    },
    delete: async (name, ids) => {
      calls.push(`delete ${name}`);
      if (given.cancelDeletes) {
        stop.abort();
        throw new WriteCancelledError(name, []);
      }
      return ids.map((id) => {
        if (given.refuseDelete === name) {
          return { success: false, errors: ['FIELD_CUSTOM_VALIDATION_EXCEPTION: No'] };
        }
        if (!target.has(id)) return { success: false, errors: ['ENTITY_IS_DELETED: gone'] };
        if (held('Case', 'AccountId', id).length > 0) {
          return { success: false, errors: ['DELETE_FAILED: associated with the following cases'] };
        }
        const [theirs] = [...target.values()].filter(
          (row) =>
            row.ContactId !== undefined && target.get(String(row.ContactId))?.AccountId === id,
        );
        if (theirs) {
          return { success: false, errors: ['DELETE_FAILED: a contact is related to another'] };
        }
        target.delete(id);
        // The platform deletes an account's contacts with it, and their relations.
        for (const [child, row] of target) {
          if (row.AccountId === id || row.ContactId === id || row.WhatId === id) {
            target.delete(child);
          }
        }
        return { id, success: true, errors: [] };
      });
    },
    describeTargetFields,
  });
  /** What the target answers of the contacts under the accounts a statement names. */
  const queryTargetRows = async (soql: string) => {
    calls.push(soql);
    if (given.refuseReads || (given.refuseLookups && soql.includes('WHERE Id IN'))) {
      throw new Error('INSUFFICIENT_ACCESS: no read of Contact');
    }
    const [, fields, name, lookup, ids] =
      /^SELECT (.+) FROM (\w+) WHERE (?:IsDirect = false AND )?(\w+) IN \((.+)\)$/.exec(soql) ?? [];
    return [...target.values()]
      .filter((row) => row.type === name && ids.includes(`'${String(row[lookup])}'`))
      .map((row) => Object.fromEntries(fields.split(', ').map((f) => [f, row[f] ?? null])));
  };
  const orchestrator = () => {
    calls.length = 0;
    return new SyncOrchestrator({
      dataSync,
      conflictResolver: new ConflictResolver(),
      fieldMapping: new FieldMappingService(),
      transformPipeline: new TransformPipeline(),
      querySource: async (_org, { objectApiName }, asked) => {
        if (given.cut === objectApiName) {
          asked?.onBoundReached?.(given.raisable === true);
          return [];
        }
        return source[objectApiName as Name].map((row) => ({ ...row }));
      },
      queryTarget: async (_org, { objectApiName }) =>
        [...target.values()]
          .filter((row) => row.type === objectApiName)
          .map(({ type: _type, ...row }) => row),
      queryTargetRows,
      runningUser: async () => BY_THE_RUN.LastModifiedById,
      findInTarget: async (_org, { objectApiName }, key, keys) =>
        new Map(
          keys.flatMap((value) => {
            const found = held(objectApiName as Name, key, value).length;
            return found > 0 ? [[String(value).toLowerCase(), found] as const] : [];
          }),
        ),
      ...(given.describes === false ? {} : { describeTargetFields }),
      signal: stop.signal,
      ...(given.keepRelations ? { keepRelations: given.keepRelations } : {}),
      ...(given.tasks
        ? { targetObjects: async () => new Set(['Account', 'Contact', 'Task', RELATION]) }
        : {}),
      ...(given.creations ? { creations: given.creations } : {}),
      deltaReads,
      ...(given.writeGate
        ? {
            writeGate: given.writeGate,
            countSource: async (_org, { objectApiName }) => source[objectApiName as Name].length,
          }
        : {}),
      deltaStore: given.deltaStore ?? {
        load: (): SyncDeltaLoad => ({
          kind: 'stored',
          state: { version: 1, entries: [...marks.values()] },
        }),
        record: (_id, mark) => void marks.set(mark.objectApiName, mark),
      },
    });
  };
  const run = async () => orchestrator().execute(config(given));
  const simulate = async () => orchestrator().simulate(config(given));
  /** What the last run wrote and deleted, in turn. */
  const writes = () => calls.filter((call) => !call.startsWith('SELECT'));
  return { source, deleted, target, calls, writes, marks, run, simulate };
}

describe('the deletions of a delta run', () => {
  it('go once every object is written: a contact moved to another account outlives the first', async () => {
    const pair = orgs();

    const result = await pair.run();

    // The account went first: the target deleted the contact with it, and the
    // contact came back under another id, without what was typed in the target.
    expect(pair.writes()).toEqual(['upsert Account', 'upsert Contact', 'delete Account']);
    expect(pair.target.has(AT)).toBe(false);
    expect(pair.target.get(CT)).toMatchObject({ AccountId: BT, Kept__c: 'by hand' });
    expect(result.status).toBe('success');
    expect(result.objectResults.map((r) => r.delta)).toEqual([
      expect.objectContaining({ deletionsChecked: true, deleted: 1, recorded: LATEST }),
      expect.objectContaining({ deletionsChecked: true, deleted: 0, recorded: LATEST }),
    ]);
  });

  it('leave a contact to go with its account, which the removal of the run brings back with it', async () => {
    const pair = orgs();
    pair.source.Contact = [];
    pair.deleted.Contact = [{ Id: C, Ext_Id__c: 'C' }];

    const result = await pair.run();

    // Deleted on its own first, the contact stayed in the recycle bin for good.
    expect(pair.writes()).toEqual(['upsert Account', 'delete Account']);
    expect(pair.target.has(CT)).toBe(false);
    expect(result.status).toBe('success');
    expect(result.objectResults.map((r) => r.delta?.deleted)).toEqual([1, 1]);
    expect(pair.marks.get('Contact')?.watermark).toBe(LATEST);
  });

  /** The pair once the source deleted the account, its contact and a case of it, the case written too. */
  const withACase = (more: Parameters<typeof orgs>[0] = {}) => {
    const pair = orgs({
      run: { objects: [object('Account', 0), object('Contact', 1), object('Case', 2)] },
      ...more,
    });
    pair.source.Contact = [];
    pair.deleted.Contact = [{ Id: C, Ext_Id__c: 'C' }];
    pair.deleted.Case = [{ Id: K, Ext_Id__c: 'K' }];
    pair.target.set(KT, { Id: KT, Ext_Id__c: 'K', AccountId: AT, type: 'Case' });
    return pair;
  };

  it('are told by a dry run with those the removal of the run could not bring back', async () => {
    const [accounts, contacts, cases] = (await withACase().simulate()).objects;

    expect(cases).toMatchObject({ delete: 1, delta: { deleted: 1, notComingBack: 1 } });
    expect(cases.notes).toEqual([
      'Up to 1 record(s) of Case would be deleted before a record they hang from or name, which ' +
        'the run would delete too: Salesforce restores none of those from the recycle bin, so ' +
        'the removal of the run could not bring them back. Export them first to keep them.',
    ]);
    for (const { delta, notes } of [accounts, contacts]) {
      expect(delta).toMatchObject({ deleted: 1 });
      expect(delta).not.toHaveProperty('notComingBack');
      expect(notes).toEqual([]);
    }
  });

  it('count none lost of a case whose account the run keeps', async () => {
    const pair = withACase();
    // A contact only the target holds keeps the account.
    const DT = fakeId('003', 902);
    pair.target.set(DT, { Id: DT, LastName: 'By hand', AccountId: AT, type: 'Contact' });

    const [accounts, , cases] = (await pair.simulate()).objects;

    expect(accounts.delta).toMatchObject({ deleted: 0 });
    expect(cases.delta).toMatchObject({ deleted: 1 });
    expect(cases.delta).not.toHaveProperty('notComingBack');
  });

  it('are asked about before the first write when some would never come back, of a run someone answers for', async () => {
    const holds: SyncCountedWrite[] = [];
    const gateThat = (asks: boolean): SyncWriteGate => ({
      asks,
      measure: async () => {
        throw new Error('a run is held, never measured');
      },
      hold: async (counted) => {
        holds.push(counted);
        return {
          check: { objects: [], total: 0, alreadyCopied: 0 } as unknown as SyncWriteCheck,
          answer: { go: false, code: 'SYNC_WRITE_DECLINED', message: 'Nothing was written.' },
        };
      },
    });
    const asked = withACase({ writeGate: gateThat(true) });
    await expect(asked.run()).rejects.toThrow('Nothing was written.');
    expect(holds[0].deletions).toEqual({
      records: 3,
      notComingBack: [{ objectApiName: 'Case', rows: 1 }],
    });
    expect(asked.writes()).toEqual([]);

    // Every record would come back, or no one answers for the run: nothing is said.
    const back = withACase({ writeGate: gateThat(true) });
    back.deleted.Case = [];
    back.target.delete(KT);
    await expect(back.run()).rejects.toThrow('Nothing was written.');
    await expect(withACase({ writeGate: gateThat(false) }).run()).rejects.toThrow();
    expect(holds.slice(1).map(({ deletions }) => deletions)).toEqual([undefined, undefined]);
  });

  describe('with a contact a person related to another account', () => {
    const [D, DT, RT] = [fakeId('001', 3), fakeId('001', 903), fakeId('07k', 901)];

    /** The pair once the source deleted the account of the contact, related by hand to a third. */
    const related = (more: Parameters<typeof orgs>[0] = {}) => {
      const pair = orgs({ related: true, ...more });
      pair.source.Account.push({ Id: D, Ext_Id__c: 'D', Name: 'D' });
      pair.source.Contact = [];
      pair.deleted.Contact = [{ Id: C, Ext_Id__c: 'C' }];
      pair.target.set(DT, { Id: DT, Ext_Id__c: 'D', Name: 'D', type: 'Account' });
      const held = { ContactId: CT, AccountId: DT, Roles: 'Influencer' };
      pair.target.set(RT, { Id: RT, ...held, type: RELATION as Name });
      return pair;
    };

    it('are foreseen with the relation, which no object of the run writes', async () => {
      const pair = related();

      const [accounts, contacts] = (await pair.simulate()).objects;

      expect(accounts.delta).toMatchObject({ deleted: 1, relationsNotComingBack: 1 });
      expect(accounts.delta).not.toHaveProperty('notComingBack');
      expect(accounts.notes).toEqual([relationsMadeAgainWords(1)]);
      expect(contacts.notes).toEqual([]);
      expect(pair.target.has(RT)).toBe(true);
    });

    /** What a run of the pair asks about before its first write, which is declined. */
    const askedOf = async (
      more: Parameters<typeof orgs>[0],
      also: (pair: ReturnType<typeof orgs>) => void = () => undefined,
    ) => {
      const holds: SyncCountedWrite[] = [];
      const pair = related({
        ...more,
        writeGate: {
          asks: true,
          measure: async () => {
            throw new Error('a run is held, never measured');
          },
          hold: async (counted) => {
            holds.push(counted);
            return {
              check: { objects: [], total: 0, alreadyCopied: 0 } as unknown as SyncWriteCheck,
              answer: { go: false, code: 'SYNC_WRITE_DECLINED', message: 'Nothing was written.' },
            };
          },
        },
      });
      also(pair);
      await expect(pair.run()).rejects.toThrow('Nothing was written.');
      expect(pair.writes()).toEqual([]);
      expect(holds).toMatchObject([{ carriesDeletions: true }]);
      return holds.map(({ deletions }) => deletions);
    };

    it('are asked about with the relation, before the first write', async () => {
      expect(await askedOf({})).toEqual([{ records: 2, notComingBack: [], relationsMadeAgain: 1 }]);
    });

    it('are said to be out of what the requests of a run and of its dry run are counted at, and of no other', async () => {
      const said: unknown[] = [];
      const writeGate: SyncWriteGate = {
        asks: false,
        measure: async (counted) => {
          said.push(counted.carriesDeletions);
          return { objects: [], total: 0, alreadyCopied: 0 } as unknown as SyncWriteCheck;
        },
        hold: async (counted) => {
          said.push(counted.carriesDeletions);
          return {
            check: { objects: [], total: 0, alreadyCopied: 0 } as unknown as SyncWriteCheck,
            answer: { go: false, code: 'SYNC_WRITE_DECLINED', message: 'Nothing was written.' },
          };
        },
      };
      const ofEach = async (more: Parameters<typeof orgs>[0]): Promise<unknown[]> => {
        const pair = related({ ...more, writeGate });
        await pair.simulate();
        await expect(pair.run()).rejects.toThrow('Nothing was written.');
        return said.splice(0);
      };

      expect(await ofEach({})).toEqual([true, true]);
      expect(await ofEach({ run: { propagateDeletes: false } })).toEqual([undefined, undefined]);
    });

    it('are asked about when the relations could not be read, with why, though nothing else is lost', async () => {
      const why = 'INSUFFICIENT_ACCESS: no read of Contact';
      expect(await askedOf({ refuseReads: true })).toEqual([
        { records: 2, notComingBack: [], relationsUnread: why },
      ]);

      // In an org that relates a contact to its own account alone, nothing is there to read.
      expect(await askedOf({ refuseReads: true, related: false })).toEqual([undefined]);
    });

    describe('of a configuration of accounts alone, the source having deleted both', () => {
      const alone = { run: { objects: [object('Account', 0)] } };
      const bothDeleted = (pair: ReturnType<typeof orgs>): void => {
        pair.source.Account = pair.source.Account.filter(({ Id }) => Id !== D);
        pair.deleted.Account.push({ Id: D, Ext_Id__c: 'D', Name: 'D' });
      };

      it('are foreseen with the relation, as the run then takes it', async () => {
        const pair = related(alone);
        bothDeleted(pair);

        const [foreseen] = (await pair.simulate()).objects;

        expect(foreseen.delta).toMatchObject({ deleted: 2, relationsNotComingBack: 1 });
        expect(foreseen.notes).toEqual([relationsMadeAgainWords(1)]);

        const [ran] = (await pair.run()).objectResults;
        expect(ran.delta).toMatchObject({ deleted: 2, relationsNotComingBack: 1 });
        expect(pair.target.has(RT)).toBe(false);
      });

      it('are asked about with the relation', async () => {
        expect(await askedOf(alone, bothDeleted)).toEqual([
          { records: 2, notComingBack: [], relationsMadeAgain: 1 },
        ]);
      });
    });

    it('keep what the relation holds before it goes, and count it with those the run took', async () => {
      const kept: unknown[] = [];
      const pair = related({
        keepRelations: async (records) => {
          expect(pair.target.has(RT)).toBe(true);
          kept.push(...records);
        },
      });

      const result = await pair.run();

      expect(kept).toEqual([{ Id: RT, ContactId: CT, AccountId: DT, Roles: 'Influencer' }]);
      expect([AT, CT, RT].map((id) => pair.target.has(id))).toEqual([false, false, false]);
      expect(result.status).toBe('success');
      const [accounts] = result.objectResults;
      expect(accounts.delta).toMatchObject({ deleted: 1, relationsNotComingBack: 1 });
      expect(accounts.errors).toEqual([RUN_NOTES.relationsMadeAgain(1)]);
    });
  });

  describe('with a task and a relation a person made in the target', () => {
    const [D, DT, RT] = [fakeId('001', 3), fakeId('001', 903), fakeId('07k', 901)];
    const [UNDER_ACCOUNT, OF_CONTACT] = [fakeId('00T', 901), fakeId('00T', 902)];

    /** The pair once the source deleted the account and its contact, with what a person hung from them. */
    const byHand = (more: Parameters<typeof orgs>[0] = {}) => {
      const pair = orgs({ tasks: true, ...more });
      pair.source.Account.push({ Id: D, Ext_Id__c: 'D', Name: 'D' });
      pair.source.Contact = [];
      pair.deleted.Contact = [{ Id: C, Ext_Id__c: 'C' }];
      pair.target.set(DT, { Id: DT, Ext_Id__c: 'D', Name: 'D', type: 'Account' });
      // A contact of another account, related to the one that goes.
      const [E, held] = [fakeId('003', 903), { AccountId: AT, Roles: 'Other' }];
      pair.target.set(E, { Id: E, LastName: 'E', AccountId: DT, type: 'Contact' });
      pair.target.set(RT, { Id: RT, ContactId: E, ...held, type: RELATION as Name });
      pair.target.set(UNDER_ACCOUNT, { Id: UNDER_ACCOUNT, WhatId: AT, type: 'Task' as Name });
      pair.target.set(OF_CONTACT, { Id: OF_CONTACT, WhoId: CT, type: 'Task' as Name });
      return pair;
    };
    const WITH_THE_CONTACT = [{ objectApiName: 'Task', records: 1 }];
    const WITH_THE_ACCOUNT = [
      { objectApiName: RELATION, records: 1 },
      { objectApiName: 'Task', records: 1 },
    ];

    it('are foreseen with what the target deletes along with them, by object', async () => {
      const [accounts, contacts] = (await byHand().simulate()).objects;

      expect(accounts).toMatchObject({ delete: 1, delta: { goneAlong: WITH_THE_ACCOUNT } });
      expect(accounts.notes).toContain(wouldGoAlongWords(1, 'Account', WITH_THE_ACCOUNT));
      expect(contacts).toMatchObject({ delete: 1, delta: { goneAlong: WITH_THE_CONTACT } });
      expect(contacts.notes).toEqual([wouldGoAlongWords(1, 'Contact', WITH_THE_CONTACT)]);
    });

    it('are asked about with it before the first write, though each of them would come back', async () => {
      const holds: SyncCountedWrite[] = [];
      const pair = byHand({
        writeGate: {
          asks: true,
          measure: async () => {
            throw new Error('a run is held, never measured');
          },
          hold: async (counted) => {
            holds.push(counted);
            return {
              check: { objects: [], total: 0, alreadyCopied: 0 } as unknown as SyncWriteCheck,
              answer: { go: false, code: 'SYNC_WRITE_DECLINED', message: 'Nothing was written.' },
            };
          },
        },
      });

      await expect(pair.run()).rejects.toThrow('Nothing was written.');

      expect(holds[0].deletions).toMatchObject({
        records: 2,
        notComingBack: [],
        goneAlong: expect.arrayContaining([
          { objectApiName: 'Task', records: 2 },
          { objectApiName: RELATION, records: 1 },
        ]),
      });
      expect(pair.writes()).toEqual([]);
    });

    it('are said once done with what went along with them, which the file of the run names', async () => {
      const wentAlong: unknown[] = [];
      const pair = byHand({
        creations: {
          note: () => undefined,
          flush: async () => undefined,
          wentAlong: (name: string, rows: unknown) => void wentAlong.push([name, rows]),
        } as unknown as NonNullable<SyncOrchestratorDeps['creations']>,
      });

      const result = await pair.run();
      const [accounts, contacts] = result.objectResults;
      expect(result.status).toBe('success');

      expect(accounts.delta).toMatchObject({ deleted: 1, goneAlong: WITH_THE_ACCOUNT });
      expect(accounts.errors).toContain(wentAlongWords(1, 'Account', WITH_THE_ACCOUNT));
      expect(contacts.delta).toMatchObject({ deleted: 1, goneAlong: WITH_THE_CONTACT });
      expect(contacts.errors).toEqual([wentAlongWords(1, 'Contact', WITH_THE_CONTACT)]);
      expect(pair.target.has(UNDER_ACCOUNT)).toBe(false);
      expect(wentAlong).toEqual(
        expect.arrayContaining([
          ['Task', [{ id: UNDER_ACCOUNT, under: AT }]],
          [RELATION, [{ id: RT, under: AT }]],
          ['Task', [{ id: OF_CONTACT, under: CT }]],
        ]),
      );
    });

    it('say nothing went along with a record the target refused to delete', async () => {
      const pair = byHand({ refuseDelete: 'Account' });

      const [accounts] = (await pair.run()).objectResults;

      expect(accounts.delta).toMatchObject({ deleted: 0, deleteFailed: 1 });
      expect(accounts.delta).not.toHaveProperty('goneAlong');
      expect(pair.target.has(UNDER_ACCOUNT)).toBe(true);
    });
  });

  it('delete a case before its account, which it keeps, and count it as one the removal of the run cannot bring back', async () => {
    const pair = withACase();

    const result = await pair.run();

    expect(pair.writes()).toEqual(['upsert Account', 'delete Case', 'delete Account']);
    expect(result.status).toBe('success');
    const [accounts, contacts, cases] = result.objectResults;
    expect(cases.delta).toMatchObject({ deleted: 1, notComingBack: 1, recorded: LATEST });
    expect(cases.errors).toEqual([
      '1 record(s) of Case were deleted before a record they hang from or name, which the run ' +
        'deleted too: Salesforce restores none of those from the recycle bin, so the removal of ' +
        'the run cannot bring them back.',
    ]);
    // The contact went with its account: it comes back with it, and nothing is said of either.
    for (const { delta, errors } of [accounts, contacts]) {
      expect(delta).toMatchObject({ deleted: 1 });
      expect(delta).not.toHaveProperty('notComingBack');
      expect(errors).toEqual([]);
    }
  });

  it('take the contacts of an account the target refuses to delete, and the account once more', async () => {
    const pair = orgs({ refuseDelete: 'Account' });
    pair.source.Contact = [];
    pair.deleted.Contact = [{ Id: C, Ext_Id__c: 'C' }];

    const result = await pair.run();

    expect(pair.writes()).toEqual([
      'upsert Account',
      'delete Account',
      'delete Contact',
      'delete Account',
    ]);
    const [accounts, contacts] = result.objectResults;
    expect(accounts.delta).toMatchObject({ deleted: 0, deleteFailed: 1 });
    expect(contacts.delta).toMatchObject({ deleted: 1, deleteFailed: 0, recorded: LATEST });
    // The contact is not looked for again, the account is.
    expect(pair.marks.get('Account')?.watermark).toBe(FIRST);
    expect(result.status).toBe('partial');
  });

  it('leave a contact to go with its account when a cycle of lookups has the contacts written first', async () => {
    const pair = orgs({ cycle: true, run: { objects: CONTACTS_FIRST } });
    pair.source.Contact = [];
    pair.deleted.Contact = [{ Id: C, Ext_Id__c: 'C' }];

    expect((await pair.simulate()).objects.map((o) => o.delete)).toEqual([1, 1]);
    const result = await pair.run();

    expect(pair.writes()).toEqual(['upsert Account', 'delete Account']);
    expect(result.status).toBe('success');
    expect(result.objectResults.map((r) => r.delta?.deleted)).toEqual([1, 1]);
  });

  it.each([true, false])(
    'keep an account some contact of which was refused, which would go with it (target described: %s)',
    async (describes) => {
      const given: Parameters<typeof orgs>[0] = { refuse: 'Contact', describes };
      const pair = orgs(given);

      const result = await pair.run();

      expect(pair.calls).not.toContain('delete Account');
      expect(pair.target.get(CT)).toMatchObject({ AccountId: AT });
      expect(result.status).toBe('partial');
      const [accounts] = result.objectResults;
      expect(accounts.delta?.deletionError).toMatch(
        /^1 record\(s\) of Account the source deleted are kept in the target: records of Contact were not all written/,
      );
      // Looked for again from the same point.
      expect(accounts.delta?.recorded).toBeUndefined();
      expect(pair.marks.get('Account')?.watermark).toBe(FIRST);

      // The contacts accepted, by a target that says what hangs from what, the next run carries them.
      Object.assign(given, { refuse: undefined, describes: true });
      await pair.run();
      expect(pair.target.has(AT)).toBe(false);
      expect(pair.target.get(CT)).toMatchObject({ AccountId: BT, Kept__c: 'by hand' });
    },
  );

  it('keep an account while the read of the contacts stopped at its bound', async () => {
    const pair = orgs({ cut: 'Contact' });

    const result = await pair.run();

    expect(pair.calls).not.toContain('delete Account');
    expect(pair.target.has(CT)).toBe(true);
    expect(result.status).toBe('partial');
    expect(pair.marks.get('Account')?.watermark).toBe(FIRST);
    // Nothing was refused, and no setting reads more: neither is offered.
    const said = result.objectResults[0].delta?.deletionError;
    expect(said).toContain('the read of Contact stopped at the most a run reads of an object');
    expect(said).not.toContain('refused');
    expect(said).not.toContain('maxRecordsPerObject');
  });

  it('kept below the most a run reads name the bound to raise, and raised, the next run carries them', async () => {
    const given: Parameters<typeof orgs>[0] = { cut: 'Contact', raisable: true };
    const pair = orgs(given);

    const [accounts] = (await pair.run()).objectResults;

    expect(accounts.delta?.deletionError).toContain('Raise that bound');
    expect(pair.target.has(AT)).toBe(true);

    given.cut = undefined;
    await pair.run();
    expect(pair.target.has(AT)).toBe(false);
    expect(pair.target.get(CT)).toMatchObject({ AccountId: BT, Kept__c: 'by hand' });
  });

  it('go on under an object that names none of them: a refused account holds no contact back', async () => {
    const pair = orgs({ refuse: 'Account' });
    pair.deleted.Account = [];
    pair.source.Contact = [];
    pair.deleted.Contact = [{ Id: C, Ext_Id__c: 'C' }];

    const result = await pair.run();

    expect(pair.target.has(CT)).toBe(false);
    expect(result.objectResults[1].delta).toMatchObject({ deleted: 1, recorded: LATEST });
  });

  describe('under an object with a filter', () => {
    const FILTER = "LastName = 'C'";
    const [A2, A2T, DT] = [fakeId('001', 3), fakeId('001', 903), fakeId('003', 902)];

    /** A second account the source deleted, under which the target holds a contact the filter leaves out. */
    const withOneLeftOut = (more: Parameters<typeof orgs>[0] = {}) => {
      const pair = orgs({ contactsWhere: FILTER, ...more });
      pair.deleted.Account.push({ Id: A2, Ext_Id__c: 'A2', Name: 'A2' });
      pair.target.set(A2T, { Id: A2T, Ext_Id__c: 'A2', Name: 'A2', type: 'Account' });
      pair.target.set(DT, {
        Id: DT,
        Ext_Id__c: 'D',
        LastName: 'D',
        AccountId: A2T,
        type: 'Contact',
      });
      return pair;
    };

    it('keep the account a contact left out still hangs from, delete the others, and say it', async () => {
      const pair = withOneLeftOut();

      const [accounts] = (await pair.run()).objectResults;

      // The contact the filter leaves out went with its account, without a word.
      expect(pair.target.has(DT)).toBe(true);
      expect(pair.target.has(A2T)).toBe(true);
      expect(pair.target.has(AT)).toBe(false);
      expect(pair.target.get(CT)).toMatchObject({ AccountId: BT, Kept__c: 'by hand' });
      expect(accounts.delta).toMatchObject({ deleted: 1, deleteFailed: 0 });
      expect(accounts.delta?.deletionError).toBe(
        '1 record(s) of Account the source deleted are kept in the target: 1 record(s) of ' +
          'Contact still hang from them there and would be deleted with them. The filter of ' +
          'Contact leaves them out, only the target holds them, someone moved them there, or the ' +
          'run does not write that lookup or leaves it to the target. Move or delete those ' +
          'records of Contact there, or widen the filter of Contact so that the run reads them; ' +
          'or delete those records of Account there by hand, with what hangs from them: each run ' +
          'looks for them again until then.',
      );
      expect(accounts.errors).toContain(accounts.delta?.deletionError);
      // Looked for again from the same point.
      expect(pair.marks.get('Account')?.watermark).toBe(FIRST);
    });

    it('go through once the account kept is deleted by hand', async () => {
      const pair = withOneLeftOut();
      await pair.run();

      pair.target.delete(A2T);
      pair.target.delete(DT);
      const result = await pair.run();

      expect(result.status).toBe('success');
      expect(pair.marks.get('Account')?.watermark).toBe(LATEST);
    });

    it('go through once the filter keeps the contact left out', async () => {
      const given: Parameters<typeof orgs>[0] = {};
      const pair = withOneLeftOut(given);
      await pair.run();

      // Read again whole, the contact comes with the account the source has it under.
      pair.source.Contact.push({
        Id: fakeId('003', 2),
        Ext_Id__c: 'D',
        LastName: 'D',
        AccountId: B,
      });
      const marks = pair.marks;
      const wider = orgs({
        deltaStore: {
          load: () => ({ kind: 'stored', state: { version: 1, entries: [...marks.values()] } }),
          record: (_id, mark) => void marks.set(mark.objectApiName, mark),
        },
      });
      wider.source.Contact = pair.source.Contact;
      wider.deleted.Account = pair.deleted.Account;
      wider.target.clear();
      for (const [id, row] of pair.target) wider.target.set(id, row);
      const result = await wider.run();

      expect(result.status).toBe('success');
      expect(wider.target.has(A2T)).toBe(false);
      expect(wider.target.get(DT)).toMatchObject({ AccountId: BT });
    });

    it('are all kept when the target does not say what hangs from them', async () => {
      const pair = withOneLeftOut({ refuseReads: true });

      const [accounts] = (await pair.run()).objectResults;

      expect(pair.calls).not.toContain('delete Account');
      expect(accounts.delta?.deletionError).toContain(
        'the target did not say which records of Contact hang from them there ' +
          '(INSUFFICIENT_ACCESS: no read of Contact)',
      );
    });

    it('are counted the same by a dry run, which moved no contact yet', async () => {
      const pair = withOneLeftOut();
      const before = [...pair.target.keys()];

      const { objects } = await pair.simulate();
      const said = objects[0].delta?.deletionError;
      const [run] = (await pair.run()).objectResults;

      expect(objects[0]).toMatchObject({ delete: 1, delta: { deleted: 1 } });
      expect(said).toBe(run.delta?.deletionError);
      expect(objects[0].notes).toContain(said);
      expect(before).toContain(AT);
    });

    it('go with a contact of the filter the source deleted too, in a run and its dry run', async () => {
      const pair = orgs({ contactsWhere: FILTER });
      pair.source.Contact = [];
      pair.deleted.Contact = [{ Id: C, Ext_Id__c: 'C' }];

      expect((await pair.simulate()).objects.map((o) => o.delete)).toEqual([1, 1]);
      expect((await pair.run()).objectResults.map((r) => r.delta?.deleted)).toEqual([1, 1]);
    });
  });

  describe('under an object without a filter', () => {
    const LEFT_TO_THE_TARGET: Set = {
      run: { direction: 'bidirectional', conflictStrategy: 'target_wins' },
    };
    const NOT_WRITTEN: Set = { contacts: { excludedFields: ['AccountId'] } };

    it.each([
      ['is left to the target', LEFT_TO_THE_TARGET],
      ['is left out of the write', NOT_WRITTEN],
    ])(
      'keep the account of a contact the source moved, when that lookup %s',
      async (_why, given) => {
        const pair = orgs(given);

        const [foreseen] = (await pair.simulate()).objects;
        const result = await pair.run();

        // The contact went with its old account, though the source holds it.
        expect(pair.target.get(CT)).toMatchObject({ AccountId: AT, Kept__c: 'by hand' });
        expect(pair.target.has(AT)).toBe(true);
        expect(result.status).toBe('partial');
        const [accounts] = result.objectResults;
        expect(accounts.delta).toMatchObject({ deleted: 0, deleteFailed: 0 });
        expect(accounts.delta?.deletionError).toBe(
          '1 record(s) of Account the source deleted are kept in the target: 1 record(s) of ' +
            'Contact still hang from them there and would be deleted with them. Only the target ' +
            'holds them, someone moved them there, or the run does not write that lookup or ' +
            'leaves it to the target. Move or delete those records of Contact there; or delete ' +
            'those records of Account there by hand, with what hangs from them: each run looks ' +
            'for them again until then.',
        );
        expect(pair.marks.get('Account')?.watermark).toBe(FIRST);
        expect(foreseen).toMatchObject({ delete: 0, delta: { deleted: 0 } });
        expect(foreseen.delta?.deletionError).toBe(accounts.delta?.deletionError);

        // Moved there by hand, the contact holds nothing back.
        Object.assign(pair.target.get(CT) ?? {}, { AccountId: BT });
        expect((await pair.run()).status).toBe('success');
        expect(pair.target.has(AT)).toBe(false);
        expect(pair.target.has(CT)).toBe(true);
      },
    );

    it('keep the account of a contact only the target holds, and delete the others', async () => {
      const [A2, A2T, DT] = [fakeId('001', 3), fakeId('001', 903), fakeId('003', 902)];
      const pair = orgs();
      pair.deleted.Account.push({ Id: A2, Ext_Id__c: 'A2', Name: 'A2' });
      pair.target.set(A2T, { Id: A2T, Ext_Id__c: 'A2', Name: 'A2', type: 'Account' });
      pair.target.set(DT, { Id: DT, LastName: 'By hand', AccountId: A2T, type: 'Contact' });

      const [foreseen] = (await pair.simulate()).objects;
      const [accounts] = (await pair.run()).objectResults;

      expect([AT, A2T, DT].map((id) => pair.target.has(id))).toEqual([false, true, true]);
      expect(accounts.delta?.deleted).toBe(1);
      expect(foreseen.delta).toMatchObject({
        deleted: 1,
        deletionError: accounts.delta?.deletionError,
      });
    });
  });

  it.each([
    ['with a filter', "LastName = 'C'"],
    ['without one', undefined],
  ])(
    'keep the account of a contact the target refuses to delete on its own, an object %s, and send to that refusal',
    async (_which, contactsWhere) => {
      const given: Parameters<typeof orgs>[0] = {
        refuseDelete: 'Contact',
        refuseLookups: true,
        ...(contactsWhere ? { contactsWhere } : {}),
      };
      const pair = orgs(given);
      pair.source.Contact = [];
      pair.deleted.Contact = [{ Id: C, Ext_Id__c: 'C' }];

      const result = await pair.run();
      const [accounts, contacts] = result.objectResults;

      expect(result.status).toBe('partial');
      expect([AT, CT].map((id) => pair.target.has(id))).toEqual([true, true]);
      expect(contacts.delta).toMatchObject({ deleted: 0, deleteFailed: 1 });
      expect(contacts.errors.join()).toContain('FIELD_CUSTOM_VALIDATION_EXCEPTION');
      expect(contacts.errors.join()).toContain('each was sent on its own');
      expect(accounts.delta?.deletionError).toBe(
        '1 record(s) of Account the source deleted are kept in the target: 1 record(s) of ' +
          'Contact the run keeps in the target still hang from them there and would be deleted ' +
          'with them. Settle what the lines of Contact say of those it keeps; or delete those ' +
          'records of Account there by hand, with what hangs from them: each run looks for them ' +
          'again until then.',
      );

      // What refused it settled, the next run carries both.
      given.refuseDelete = undefined;
      expect((await pair.run()).objectResults.map((r) => r.delta?.deleted)).toEqual([1, 1]);
    },
  );

  describe('under contacts written before their accounts, which a cycle of lookups allows', () => {
    const written = { cycle: true, run: { objects: CONTACTS_FIRST } };

    it('are counted by a dry run as the run carries them, the account of each contact set last', async () => {
      const pair = orgs(written);

      const foreseen = (await pair.simulate()).objects;
      const result = await pair.run();

      expect(pair.writes()).toEqual([
        'upsert Contact',
        'upsert Account',
        'update Contact',
        'delete Account',
      ]);
      expect(result.objectResults.map((r) => r.delta?.deleted)).toEqual([0, 1]);
      expect(result.status).toBe('success');
      // It took the contact for one still under the account the source deleted.
      expect(foreseen.map((o) => o.delete)).toEqual([0, 1]);
      expect(foreseen[1].delta?.deletionError).toBeUndefined();
    });

    it.each([
      ['the target holds no such account', false],
      ['that account is refused', true],
    ])('are kept, by a dry run as by the run, when %s', async (_why, refused) => {
      const pair = orgs({ ...written, ...(refused ? { keyless: true } : {}) });
      if (!refused) Object.assign(pair.source.Contact[0], { AccountId: fakeId('001', 77) });

      const [, foreseen] = (await pair.simulate()).objects;
      const result = await pair.run();
      const [, accounts] = result.objectResults;

      expect(result.status).toBe('partial');
      expect(pair.target.get(CT)).toMatchObject({ AccountId: AT, Kept__c: 'by hand' });
      expect(pair.target.has(AT)).toBe(true);
      expect(foreseen).toMatchObject({ delete: 0, delta: { deleted: 0 } });
      expect(accounts.delta?.deletionError).toContain('records of Contact went without a lookup');
      expect(foreseen.delta?.deletionError).toBe(accounts.delta?.deletionError);
    });
  });

  it('are foreseen kept by a dry run whose read of the contacts stopped at its bound', async () => {
    const pair = orgs({ cut: 'Contact', raisable: true });

    const [accounts] = (await pair.simulate()).objects;

    expect(accounts).toMatchObject({ delete: 0, delta: { deleted: 0 } });
    expect(accounts.delta?.deletionError).toContain('the read of Contact stopped at the bound');
  });

  it('reach what the source deleted before the first run after a refresh of the target', async () => {
    // The sandbox was refreshed from the source while it still held A, then
    // the source deleted A: its copy stayed in the target for good.
    const kept = new Map<string, unknown>();
    const store = new SyncConfigStore({
      get: (key: string) => kept.get(key),
      set: (key: string, value: unknown) => void kept.set(key, value),
      getByCategory: () => ({ config: config() }),
    } as unknown as ConfigStore);
    store.save(config());
    const pair = orgs({ deltaStore: store.deltaStore() });
    for (const mark of pair.marks.values()) store.recordWatermark(config().id, mark);

    store.forgetOrg('tgt-org');
    const result = await pair.run();

    expect(result.objectResults.map((r) => r.delta)).toEqual([
      expect.objectContaining({ read: 'full', reason: 'target_refreshed', deleted: 1 }),
      expect.objectContaining({ read: 'full', reason: 'target_refreshed', deleted: 0 }),
    ]);
    expect(pair.target.has(AT)).toBe(false);
    expect(pair.target.get(CT)).toMatchObject({ AccountId: BT, Kept__c: 'by hand' });
    // The next run reads what changed since this one.
    const [again] = (await pair.run()).objectResults;
    expect(again.delta).toMatchObject({ read: 'delta', since: LATEST });
  });

  it('stopped by a cancel leave the watermark where it was, and the run says so', async () => {
    const pair = orgs({ cancelDeletes: true });

    const result = await pair.run();

    expect(result.cancelled).toBe(true);
    expect(result.error).toBe(
      'Cancelled while the records the source deleted were deleted in the target: the next run ' +
        'looks for those left.',
    );
    expect(pair.marks.get('Account')?.watermark).toBe(FIRST);
    expect(pair.target.has(AT)).toBe(true);
  });
});
