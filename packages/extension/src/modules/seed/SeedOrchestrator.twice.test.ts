import { describe, it, expect, vi } from 'vitest';
import type { FieldRule, SeedObjectConfig, SeedRelation, SeedTemplate } from '@sandforge/shared';
import { SeedOrchestrator } from './SeedOrchestrator';
import type { InsertFn, InsertedRow, SeedOrchestratorDependencies } from './SeedOrchestrator';
import { SeedValidator } from './SeedValidator';
import { DataPlanBuilder } from './DataPlanBuilder';
import { FieldMapper } from './FieldMapper';
import { FakerFallback } from './FakerFallback';
import { AIDataGenerator } from './AIDataGenerator';
import { ReferenceLinker } from './ReferenceLinker';
import { SeedGrappeAdapter } from './SeedGrappeAdapter';

/*
 * A template that gives an object more than once: 250 probes of one kind and
 * 250 of another. The last entry alone was written, and the seed ended in
 * success on half of what it had announced.
 */

const ID_PREFIX: Record<string, string> = { Account: '001', Contact: '003', Case: '500' };

/** An org that answers each record it is sent, and refuses those `refuse` names a reason for. */
function org(refuse: (record: Record<string, unknown>) => string | undefined = () => undefined) {
  const held = new Map<string, { objectApiName: string; record: Record<string, unknown> }>();
  const calls: Array<{ objectApiName: string; rows: number }> = [];
  const insert = vi.fn<InsertFn>(async (_orgId, objectApiName, records) => {
    calls.push({ objectApiName, rows: records.length });
    const rows = records.map((record): InsertedRow => {
      const error = refuse(record);
      if (error !== undefined) return { error };
      const id = `${ID_PREFIX[objectApiName] ?? 'a0X'}${String(held.size + 1).padStart(15, '0')}`;
      held.set(id, { objectApiName, record: { ...record } });
      return { id };
    });
    return {
      successIds: rows.flatMap((row) => (row.id ? [row.id] : [])),
      errors: rows.flatMap((row) => (row.error ? [row.error] : [])),
      rows,
    };
  });
  const of = (objectApiName: string): Array<Record<string, unknown> & { Id: string }> =>
    [...held].flatMap(([id, one]) =>
      one.objectApiName === objectApiName ? [{ Id: id, ...one.record }] : [],
    );
  return { insert, calls, of };
}

function deps(
  insert: InsertFn,
  extra: Partial<SeedOrchestratorDependencies> = {},
): SeedOrchestratorDependencies {
  return {
    validator: new SeedValidator(),
    planBuilder: new DataPlanBuilder(),
    fieldMapper: new FieldMapper({
      aiGenerator: new AIDataGenerator(() => {
        throw new Error('no AI here');
      }),
      fakerFallback: new FakerFallback('en_US'),
    }),
    referenceLinker: new ReferenceLinker(),
    insert,
    generateId: () => 'op-1',
    now: () => '2026-12-29T00:00:00.000Z',
    ...extra,
  };
}

const typed = (fieldApiName: string, staticValue: string): FieldRule => ({
  fieldApiName,
  ruleType: 'static',
  config: { staticValue },
});

function entry(
  objectApiName: string,
  recordCount: number,
  fieldRules: FieldRule[],
  extra: Partial<SeedObjectConfig> = {},
): SeedObjectConfig {
  return {
    objectApiName,
    recordCount,
    fieldRules,
    excludedFields: [],
    insertOrder: 0,
    batchSize: 200,
    ...extra,
  };
}

function template(objects: SeedObjectConfig[], relations?: SeedRelation[]): SeedTemplate {
  return {
    id: 'tpl',
    name: 'twice',
    description: '',
    version: 1,
    strategy: 'template',
    objects: objects.map((object, insertOrder) => ({ ...object, insertOrder })),
    ...(relations ? { relations } : {}),
    tags: [],
    createdAt: '2026-12-29T00:00:00.000Z',
    updatedAt: '2026-12-29T00:00:00.000Z',
  };
}

const contactsOf = (distribution: SeedRelation['distribution']): SeedRelation => ({
  childObject: 'Contact',
  lookupField: 'AccountId',
  parentObject: 'Account',
  parents: { kind: 'generated' },
  distribution,
});

const PATHS: Array<[string, Partial<SeedOrchestratorDependencies>]> = [
  ['one object after another', {}],
  [
    'in partitions',
    {
      grappeAdapter: new SeedGrappeAdapter(() => 'gid', 2),
      grappeConfig: {
        enabled: true,
        autoActivateThreshold: 1,
        grappeSize: 2,
      } as SeedOrchestratorDependencies['grappeConfig'],
    },
  ],
];

describe('a template that gives an object twice', () => {
  it.each(PATHS)('writes both entries, each with its own rules and count, %s', async (_, path) => {
    const target = org();

    const result = await new SeedOrchestrator(deps(target.insert, path)).execute(
      template([
        entry('Account', 3, [typed('Name', 'Customer'), typed('Type', 'Customer')]),
        entry('Account', 5, [typed('Name', 'Partner')]),
      ]),
      'org-1',
    );

    expect(target.of('Account').map((account) => account['Name'])).toEqual([
      ...Array<string>(3).fill('Customer'),
      ...Array<string>(5).fill('Partner'),
    ]);
    expect(target.of('Account').filter((account) => 'Type' in account)).toHaveLength(3);
    expect(result).toMatchObject({
      status: 'success',
      totalRecordsCreated: 8,
      objectResults: [{ objectApiName: 'Account', recordsCreated: 8, recordsFailed: 0 }],
    });
    expect(result.objectResults[0].createdIds).toEqual(
      target.of('Account').map((account) => account.Id),
    );
  });

  it.each(PATHS)('points its children at the records of both entries, %s', async (_, path) => {
    const target = org();

    await new SeedOrchestrator(deps(target.insert, path)).execute(
      template(
        [
          entry('Contact', 4, [typed('LastName', 'Doe')]),
          entry('Account', 1, [typed('Name', 'Customer')]),
          entry('Case', 40, [
            {
              fieldApiName: 'AccountId',
              ruleType: 'reference',
              config: { referenceObject: 'Account' },
            },
          ]),
          entry('Account', 1, [typed('Name', 'Partner')]),
        ],
        [contactsOf({ mode: 'perParent', count: 2 })],
      ),
      'org-1',
    );

    const accounts = target.of('Account').map((account) => account.Id);
    expect(accounts).toHaveLength(2);
    expect(target.of('Contact').map((contact) => contact['AccountId'])).toEqual([
      accounts[0],
      accounts[0],
      accounts[1],
      accounts[1],
    ]);
    expect(new Set(target.of('Case').map((one) => one['AccountId']))).toEqual(new Set(accounts));
  });

  it('spreads one relation over both entries of its child, two contacts an account in all', async () => {
    const target = org();

    const result = await new SeedOrchestrator(deps(target.insert)).execute(
      template(
        [
          entry('Account', 5, [typed('Name', 'Customer')]),
          entry('Contact', 6, [typed('LastName', 'Buyer')]),
          entry('Contact', 4, [typed('LastName', 'User')]),
        ],
        [contactsOf({ mode: 'perParent', count: 2 })],
      ),
      'org-1',
    );

    const byAccount = target.of('Account').map((account) =>
      target
        .of('Contact')
        .filter((contact) => contact['AccountId'] === account.Id)
        .map((contact) => contact['LastName']),
    );
    expect(byAccount).toEqual([
      ['Buyer', 'Buyer'],
      ['Buyer', 'Buyer'],
      ['Buyer', 'Buyer'],
      ['User', 'User'],
      ['User', 'User'],
    ]);
    expect(result.status).toBe('success');
  });

  it('gives each entry its part of a relation with fewer places than both ask for', async () => {
    const target = org();

    const result = await new SeedOrchestrator(deps(target.insert)).execute(
      template(
        [
          entry('Account', 2, [typed('Name', 'Customer')]),
          entry('Contact', 4, [typed('LastName', 'Buyer')]),
          entry('Contact', 4, [typed('LastName', 'User')]),
        ],
        [contactsOf({ mode: 'perParent', count: 2 })],
      ),
      'org-1',
    );

    expect(target.of('Contact').map((contact) => contact['LastName'])).toEqual([
      'Buyer',
      'Buyer',
      'User',
      'User',
    ]);
    expect(result.status).toBe('success');
  });

  it('says once, of both entries, that the relation gives more than they ask for', async () => {
    const target = org();

    const result = await new SeedOrchestrator(deps(target.insert)).execute(
      template(
        [
          entry('Account', 5, [typed('Name', 'Customer')]),
          entry('Contact', 3, [typed('LastName', 'Buyer')]),
          entry('Contact', 4, [typed('LastName', 'User')]),
        ],
        [contactsOf({ mode: 'perParent', count: 2 })],
      ),
      'org-1',
    );

    expect(target.of('Contact')).toHaveLength(7);
    expect(result.objectResults[1].notes).toEqual([
      'Stopped at 7 Contact records, the most the template asks for: the relation spreads 10 ' +
        'over 5 Account records.',
    ]);
  });

  it('says so of an entry the relation has no parent left for, and ends partial', async () => {
    const target = org();

    const result = await new SeedOrchestrator(deps(target.insert)).execute(
      template(
        [
          entry('Account', 1, [typed('Name', 'Customer')]),
          entry('Contact', 4, [typed('LastName', 'Buyer')]),
          entry('Contact', 3, [typed('LastName', 'User')]),
        ],
        [contactsOf({ mode: 'perParent', count: 1 })],
      ),
      'org-1',
    );

    expect(target.of('Contact')).toHaveLength(1);
    expect(result.status).toBe('partial');
    expect(result.objectResults[1]).toMatchObject({ objectApiName: 'Contact', recordsCreated: 1 });
    expect(result.objectResults[1].errors).toEqual([
      'Skipped: the relation has 1 place(s) for Contact under 1 Account record(s), which the ' +
        'entries of Contact before this one took: raise how many each Account receives, or ' +
        'write more Account records.',
    ]);
  });

  it('places keyed rows of both child entries under the parent rows of both entries', async () => {
    const target = org();
    const row = (key: string, values: Record<string, string>, parentKey?: string) => ({
      key,
      values,
      ...(parentKey !== undefined ? { parentKey } : {}),
    });

    const result = await new SeedOrchestrator(deps(target.insert)).execute(
      template(
        [
          entry('Account', 1, [], { rows: [row('a1', { Name: 'One' })] }),
          entry('Account', 1, [], { rows: [row('a2', { Name: 'Two' })] }),
          entry('Contact', 1, [], { rows: [row('c1', { LastName: 'Of two' }, 'a2')] }),
          entry('Contact', 1, [], { rows: [row('c2', { LastName: 'Of one' }, 'a1')] }),
        ],
        [contactsOf({ mode: 'byKey' })],
      ),
      'org-1',
    );

    const [one, two] = target.of('Account');
    expect(target.of('Contact').map((c) => [c['LastName'], c['AccountId']])).toEqual([
      ['Of two', two.Id],
      ['Of one', one.Id],
    ]);
    expect(result.status).toBe('success');
  });

  it('writes the children of an object one entry of which wrote nothing', async () => {
    const target = org((record) =>
      record['Name'] === 'Refused' ? 'REQUIRED: Industry' : undefined,
    );

    const result = await new SeedOrchestrator(deps(target.insert)).execute(
      template(
        [
          entry('Account', 2, [typed('Name', 'Taken')]),
          entry('Account', 2, [typed('Name', 'Refused')]),
          entry('Contact', 2, [typed('LastName', 'Doe')]),
        ],
        [contactsOf({ mode: 'perParent', count: 1 })],
      ),
      'org-1',
    );

    expect(target.of('Contact')).toHaveLength(2);
    expect(result).toMatchObject({
      status: 'partial',
      totalRecordsCreated: 4,
      totalRecordsFailed: 2,
      objectResults: [
        { objectApiName: 'Account', recordsCreated: 2, recordsFailed: 2 },
        { objectApiName: 'Contact', recordsCreated: 2, recordsFailed: 0 },
      ],
    });
  });

  it('ends partial when one entry could not be written at all, the other written', async () => {
    const target = org();

    const result = await new SeedOrchestrator(
      deps(target.insert, { describeCreateableFields: async () => new Set(['Name']) }),
    ).execute(
      template([
        entry('Account', 2, [typed('Name', 'Taken')]),
        entry('Account', 2, [typed('Region__c', 'EMEA')]),
      ]),
      'org-1',
    );

    expect(target.of('Account')).toHaveLength(2);
    expect(result.status).toBe('partial');
    expect(result.objectResults).toHaveLength(1);
    expect(result.objectResults[0].errors.join()).toContain('Region__c');
  });

  it('plans, counts and samples each entry, the parents of both before their children', () => {
    const plan = new DataPlanBuilder().build(
      template(
        [
          entry('Contact', 4, [typed('LastName', 'Doe')]),
          entry('Account', 3, [typed('Name', 'Customer')]),
          entry('Account', 5, [typed('Name', 'Partner')]),
        ],
        [contactsOf({ mode: 'perParent', count: 1 })],
      ),
    );

    expect(plan.objects.map((o) => [o.objectApiName, o.recordCount, o.sampleRecords[0]])).toEqual([
      ['Account', 3, { Name: 'Customer' }],
      ['Account', 5, { Name: 'Partner' }],
      ['Contact', 4, { LastName: 'Doe' }],
    ]);
    expect(plan.totalRecords).toBe(12);
  });
});

describe('a template whose entries of one object cannot be told apart', () => {
  it('is refused before the org is called when a child is placed by a key two rows have', async () => {
    const target = org();

    const result = await new SeedOrchestrator(deps(target.insert)).execute(
      template(
        [
          entry('Account', 1, [], { rows: [{ key: 'a1', values: { Name: 'One' } }] }),
          entry('Account', 1, [], { rows: [{ key: 'a1', values: { Name: 'Two' } }] }),
          entry('Contact', 1, [], {
            rows: [{ key: 'c1', values: { LastName: 'Doe' }, parentKey: 'a1' }],
          }),
        ],
        [contactsOf({ mode: 'byKey' })],
      ),
      'org-1',
    );

    expect(target.insert).not.toHaveBeenCalled();
    expect(result.status).toBe('failure');
    expect(result.objectResults[0].errors).toEqual([
      'The key "a1" names a row in two entries of Account, and Contact is placed by key under ' +
        'them: name each Account row once',
    ]);
  });

  it('is refused when either entry points at what waits for it', async () => {
    const target = org();
    const pointsAt = (fieldApiName: string, referenceObject: string): FieldRule => ({
      fieldApiName,
      ruleType: 'reference',
      config: { referenceObject },
    });

    const result = await new SeedOrchestrator(deps(target.insert)).execute(
      template([
        entry('Account', 1, [typed('Name', 'One'), pointsAt('Main__c', 'Contact')]),
        entry('Account', 1, [typed('Name', 'Two')]),
        entry('Contact', 1, [typed('LastName', 'Doe'), pointsAt('AccountId', 'Account')]),
      ]),
      'org-1',
    );

    expect(target.insert).not.toHaveBeenCalled();
    expect(result.objectResults[0].errors.join()).toContain('Circular dependency');
  });

  it('writes sub-accounts as the refusal says: in another run, under the accounts of the first', async () => {
    const target = org();
    const subAccounts = entry('Account', 2, [typed('Name', 'Branch')]);
    const orchestrator = new SeedOrchestrator(
      deps(target.insert, {
        readExistingParentIds: async () => target.of('Account').map(({ Id }) => Id),
      }),
    );
    const parentRule: FieldRule = {
      fieldApiName: 'ParentId',
      ruleType: 'reference',
      config: { referenceObject: 'Account' },
    };

    const together = await orchestrator.execute(
      template([
        entry('Account', 2, [typed('Name', 'Head office')]),
        { ...subAccounts, fieldRules: [...subAccounts.fieldRules, parentRule] },
      ]),
      'org-1',
    );
    expect(target.insert).not.toHaveBeenCalled();
    expect(together.objectResults[0].errors.join()).toContain(
      'with a relation on Account.ParentId to Account records already in the org',
    );

    await orchestrator.execute(
      template([entry('Account', 2, [typed('Name', 'Head office')])]),
      'org-1',
    );
    const parents = target.of('Account').map(({ Id }) => Id);
    const second = await orchestrator.execute(
      template(
        [subAccounts],
        [
          {
            childObject: 'Account',
            lookupField: 'ParentId',
            parentObject: 'Account',
            parents: { kind: 'existing', limit: 10 },
            distribution: { mode: 'perParent', count: 1 },
          },
        ],
      ),
      'org-1',
    );

    expect(second.status).toBe('success');
    expect(target.of('Account').map(({ Name, ParentId }) => [Name, ParentId])).toEqual([
      ['Head office', undefined],
      ['Head office', undefined],
      ['Branch', parents[0]],
      ['Branch', parents[1]],
    ]);
  });
});
