/**
 * What a load gives the relation the platform makes of a contact with its own
 * account, in an org with Contacts to Multiple Accounts: a target that makes
 * it with the contact, active and with no role, as a real org does, and
 * refuses the relation sent beside it.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { ProductionGuard } from '../../core/precheck/ProductionGuard.js';
import type { OperationOutcome } from '../sync/DataSync.js';
import {
  FrozenDatasetLoader,
  loadPlanRecords,
  type FrozenDatasetLoaderDeps,
  type FrozenLoadOptions,
} from './FrozenDatasetLoader.js';
import { SasPathGuard, findRepoRoot } from './SasPathGuard.js';
import { SasReferenceIdMappingStore } from './SasReferenceIdMappingStore.js';
import type { FrozenDmlWriter, FrozenLoadConfig, FrozenLoadProgressEvent } from './loadTypes.js';
import type { FrozenDataset } from './types.js';

const RELATION = 'AccountContactRelation';
const repoRoot = findRepoRoot(process.cwd());
const tmpDirs: string[] = [];

afterEach(() => {
  while (tmpDirs.length > 0) {
    fs.rmSync(tmpDirs.pop() as string, { recursive: true, force: true });
  }
});

type Fields = Record<string, unknown>;

/** An account, two contacts of it, and the relation of each with it, as the source holds them. */
function dataset(relations: Fields[]): FrozenDataset {
  return {
    datasetVersion: '1.0.0',
    objects: [
      {
        objectApiName: 'Account',
        records: [{ referenceId: 'Account-000001', fields: { Name: 'One', ExternalId__c: 'A1' } }],
      },
      {
        objectApiName: 'Contact',
        records: relations.map((_relation, at) => ({
          referenceId: `Contact-00000${at + 1}`,
          fields: {
            LastName: `Contact ${at + 1}`,
            AccountId: 'Account-000001',
            Key__c: `C${at + 1}`,
          },
        })),
      },
      {
        objectApiName: RELATION,
        records: relations.map((fields, at) => ({
          referenceId: `${RELATION}-00000${at + 1}`,
          fields: {
            AccountId: 'Account-000001',
            ContactId: `Contact-00000${at + 1}`,
            ...fields,
          },
        })),
      },
    ],
    recordTypes: {},
    personContactSidecar: [],
  };
}

/** A target that makes the relation of a contact with its account as it takes the contact. */
class RelatingTarget {
  /** Every record it holds, by id, its object under `type`. */
  readonly records = new Map<string, Fields>();
  readonly sent: Array<{ op: 'insert' | 'update'; objectApiName: string; records: Fields[] }> = [];
  readonly queries: string[] = [];
  /** What it answers the update of a record, when it refuses it. */
  refuses: (record: Fields) => { error: string; fields: string[] } | undefined = () => undefined;
  private count = 0;

  /** The relations it holds, without their ids and lookups. */
  relations(): Fields[] {
    return [...this.records.values()]
      .filter((r) => r.type === RELATION)
      .map(({ type: _type, Id: _id, AccountId: _account, ContactId: _contact, ...held }) => held);
  }

  add(type: string, prefix: string, fields: Fields): string {
    const id = `${prefix}${String(++this.count).padStart(12, '0')}AAA`;
    this.records.set(id, { type, Id: id, ...fields });
    if (type === 'Contact' && fields.AccountId) {
      this.add(RELATION, '07k', {
        AccountId: fields.AccountId,
        ContactId: id,
        IsDirect: true,
        IsActive: true,
        Roles: null,
      });
    }
    return id;
  }

  readonly writer: FrozenDmlWriter = {
    insert: vi.fn(async (_org: string, objectApiName: string, records: Fields[]) => {
      this.sent.push({ op: 'insert', objectApiName, records });
      return records.map((record): OperationOutcome => {
        const beside = [...this.records.values()].some(
          (r) =>
            objectApiName === RELATION &&
            r.type === RELATION &&
            r.AccountId === record.AccountId &&
            r.ContactId === record.ContactId,
        );
        if (beside) {
          return {
            success: false,
            errors: ['DUPLICATE_VALUE: This contact already has a relationship with this account.'],
          };
        }
        const prefix = { Account: '001', Contact: '003' }[objectApiName] ?? '07k';
        // One it takes joins the contact to an account other than its own.
        const taken = objectApiName === RELATION ? { ...record, IsDirect: false } : record;
        return { id: this.add(objectApiName, prefix, taken), success: true, errors: [] };
      });
    }),
    update: vi.fn(async (_org: string, objectApiName: string, records: Fields[]) => {
      this.sent.push({ op: 'update', objectApiName, records });
      return records.map((record): OperationOutcome => {
        const refusal = this.refuses(record);
        if (refusal) {
          return {
            id: String(record.Id),
            success: false,
            errors: [refusal.error],
            errorDetails: [
              {
                statusCode: refusal.error.split(':')[0] ?? '',
                message: refusal.error,
                fields: refusal.fields,
              },
            ],
          };
        }
        this.records.set(String(record.Id), { ...this.records.get(String(record.Id)), ...record });
        return { id: String(record.Id), success: true, errors: [] };
      });
    }),
    delete: vi.fn(async (_org: string, _object: string, ids: string[]) => {
      for (const id of ids) this.records.delete(id);
      return ids.map((id) => ({ id, success: true, errors: [] }));
    }),
  };

  /** The records a statement of the load asks for, as far as these tests ask. */
  query(soql: string): Fields[] {
    this.queries.push(soql);
    const from = /FROM (\w+)/.exec(soql)?.[1];
    const named = new Set([...soql.matchAll(/'([^']*)'/g)].map((m) => m[1]));
    const asked = /IN \(/.test(soql) ? /(\w+) IN \(/.exec(soql)?.[1] : undefined;
    const directAlone = /IsDirect = true/.test(soql);
    return [...this.records.values()].filter(
      (r) =>
        r.type === from &&
        (!directAlone || r.IsDirect === true) &&
        (asked === undefined || named.has(String(r[asked]))),
    );
  }

  /** The updates it was sent of relations, their ids left out. */
  updatesOfRelations(): Fields[] {
    return this.sent
      .filter(({ op, objectApiName }) => op === 'update' && objectApiName === RELATION)
      .flatMap(({ records }) => records.map(({ Id: _id, ...given }) => given));
  }
}

function setup(
  data: FrozenDataset,
  target: RelatingTarget,
  config?: FrozenLoadConfig,
  fixed: readonly string[] = [],
  /** The user the load writes as; absent, the target does not say. */
  userId?: string,
) {
  const sasDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sandforge-relations-test-'));
  tmpDirs.push(sasDir);
  const guard = new ProductionGuard();
  const deps: FrozenDatasetLoaderDeps & { sasDir: string } = {
    orgAccess: {
      query: vi.fn(async (_org: string, soql: string) => target.query(soql)),
      describe: vi.fn(async (_org: string, objectApiName: string) => ({
        name: objectApiName,
        fields: [
          ...new Set(
            (data.objects.find((o) => o.objectApiName === objectApiName)?.records ?? []).flatMap(
              (r) => Object.keys(r.fields),
            ),
          ),
        ].map((name) => ({
          name,
          type: 'string',
          createable: true,
          updateable: !fixed.includes(name),
          nillable: true,
          defaultedOnCreate: false,
        })),
      })),
      picklistValues: vi.fn(async () => []),
      ...(userId !== undefined ? { userId: async () => userId } : {}),
    },
    writer: target.writer,
    guard,
    mockDetector: { areCalloutsMocked: vi.fn(async () => true) },
    recordTypeResolver: { resolveByDeveloperName: vi.fn(async () => null) },
    mappingStore: new SasReferenceIdMappingStore(sasDir, { guard: new SasPathGuard(repoRoot) }),
    ...(config ? { config } : {}),
    sasGuard: new SasPathGuard(repoRoot),
    sasDir,
  };
  const progress: FrozenLoadProgressEvent[] = [];
  const options = (over: Partial<FrozenLoadOptions> = {}): FrozenLoadOptions => ({
    orgId: '00D-target',
    orgTier: 'development',
    dataset: data,
    sasDir,
    onProgress: (event) => progress.push(event),
    ...over,
  });
  return { loader: new FrozenDatasetLoader(deps), options, progress, guard };
}

const ofRelations = <T extends { objectApiName: string }>(perObject: readonly T[]): T | undefined =>
  perObject.find((o) => o.objectApiName === RELATION);

describe('FrozenDatasetLoader — the relation of a contact with its own account', () => {
  it("gives the one the target made with a contact it wrote the source's role and inactivity", async () => {
    // Linked and given nothing, the copy of a "Decision Maker" had no role
    // and that of a former employee was active, in a load that ended completed.
    const target = new RelatingTarget();
    const { loader, options, progress } = setup(
      dataset([
        { IsActive: true, Roles: 'Decision Maker' },
        { IsActive: false, Roles: 'Evaluator' },
        { IsActive: true },
      ]),
      target,
    );

    const report = await loader.load(options());

    expect(target.relations().map(({ IsActive, Roles }) => ({ IsActive, Roles }))).toEqual([
      { IsActive: true, Roles: 'Decision Maker' },
      { IsActive: false, Roles: 'Evaluator' },
      { IsActive: true, Roles: null },
    ]);
    expect(report.status).toBe('completed');
    expect(ofRelations(report.perObject)).toMatchObject({
      inserted: 0,
      reused: 3,
      writtenByThePlatform: 3,
      failed: [],
      directRelations: { records: 3, given: 2 },
    });
    const line = progress.filter((e) => e.objectName === RELATION).at(-1);
    expect(line?.status).toBe('done');
    expect(line?.message).toContain('3 record(s) linked to the relation the platform makes');
    expect(line?.message).toContain("2 given the source's fields they lacked");
  });

  it('ends with errors where the target refuses a field, naming it, and gives the others', async () => {
    const target = new RelatingTarget();
    target.refuses = (record) =>
      'Roles' in record
        ? {
            error: 'INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST: bad value: Champion',
            fields: ['Roles'],
          }
        : undefined;
    const { loader, options, progress } = setup(
      dataset([{ IsActive: false, Roles: 'Champion' }]),
      target,
    );

    const report = await loader.load(options());

    expect(target.relations()).toEqual([expect.objectContaining({ IsActive: false, Roles: null })]);
    expect(report.status).toBe('completed-with-errors');
    expect(ofRelations(report.perObject)?.directRelations).toMatchObject({
      records: 1,
      given: 1,
      without: { records: 1, fields: ['Roles'] },
    });
    const line = progress.filter((e) => e.objectName === RELATION).at(-1);
    expect(line?.status).toBe('error');
    expect(line?.message).toContain('without Roles, which the target refused');
  });

  it('says a field no update sets is lost, and ends with errors', async () => {
    const target = new RelatingTarget();
    const { loader, options } = setup(
      dataset([{ IsActive: true, Origin__c: 'Fair' }]),
      target,
      undefined,
      ['Origin__c'],
    );

    const report = await loader.load(options());

    expect(target.updatesOfRelations()).toEqual([]);
    expect(report.status).toBe('completed-with-errors');
    expect(ofRelations(report.perObject)?.directRelations?.without).toMatchObject({
      records: 1,
      fields: ['Origin__c'],
    });
  });

  it('leaves the relation of a contact it reuses as it is, and says what it keeps', async () => {
    // A load writes nothing to a record it reuses: what someone put on the
    // relation of one is theirs, and what it lacks is said, not given.
    const target = new RelatingTarget();
    const account = target.add('Account', '001', { Name: 'One', ExternalId__c: 'A1' });
    target.add('Contact', '003', { LastName: 'Held', AccountId: account, Key__c: 'C1' });
    const held = [...target.records.values()].find((r) => r.type === RELATION);
    Object.assign(held ?? {}, { Roles: 'Influencer' });
    const { loader, options } = setup(
      dataset([
        { IsActive: false, Roles: 'Decision Maker' },
        { IsActive: false, Roles: 'Evaluator' },
      ]),
      target,
      { identityKeys: { Account: ['ExternalId__c'], Contact: ['Key__c'] } },
    );

    const report = await loader.load(options({ linkByKeys: true }));

    expect(target.relations()).toEqual([
      expect.objectContaining({ IsActive: true, Roles: 'Influencer' }),
      expect.objectContaining({ IsActive: false, Roles: 'Evaluator' }),
    ]);
    expect(report.status).toBe('completed');
    expect(ofRelations(report.perObject)?.directRelations).toEqual({
      records: 2,
      given: 1,
      kept: { records: 1, fields: ['IsActive', 'Roles'] },
    });
    // That of the contact it wrote alone: the other was the target's already.
    expect(ofRelations(report.perObject)?.writtenByThePlatform).toBe(1);
  });

  it('links the relation a contact it reuses holds with another account, and sends none', async () => {
    // Sent, it was refused as a duplicate the refusal does not name: a failed
    // record, and a load that ended with errors, each time it was played.
    const target = new RelatingTarget();
    const one = target.add('Account', '001', { Name: 'One', ExternalId__c: 'A1' });
    const two = target.add('Account', '001', { Name: 'Two', ExternalId__c: 'A2' });
    const contact = target.add('Contact', '003', { AccountId: one, Key__c: 'C1' });
    target.add(RELATION, '07k', {
      AccountId: two,
      ContactId: contact,
      IsDirect: false,
      Roles: 'Influencer',
    });
    const data = dataset([{ IsActive: true }]);
    data.objects[0].records.push({
      referenceId: 'Account-000002',
      fields: { Name: 'Two', ExternalId__c: 'A2' },
    });
    data.objects[2].records.push({
      referenceId: `${RELATION}-000002`,
      fields: { AccountId: 'Account-000002', ContactId: 'Contact-000001', Roles: 'Evaluator' },
    });
    const { loader, options } = setup(data, target, {
      identityKeys: { Account: ['ExternalId__c'], Contact: ['Key__c'] },
    });

    const report = await loader.load(options({ linkByKeys: true }));

    expect(target.sent).toEqual([]);
    expect(report.status).toBe('completed');
    expect(ofRelations(report.perObject)).toMatchObject({ inserted: 0, reused: 2, failed: [] });
    // One of them only is of a contact with its own account.
    expect(ofRelations(report.perObject)?.directRelations?.records).toBe(1);
    expect(target.relations().at(-1)).toMatchObject({ Roles: 'Influencer' });
  });

  it('counts in its simulation, as the load links them, the relations the target holds of a contact it reuses, and holds the load to that count', async () => {
    const target = new RelatingTarget();
    const one = target.add('Account', '001', { Name: 'One', ExternalId__c: 'A1' });
    const two = target.add('Account', '001', { Name: 'Two', ExternalId__c: 'A2' });
    target.add('Account', '001', { Name: 'Three', ExternalId__c: 'A3' });
    const contact = target.add('Contact', '003', { AccountId: one, Key__c: 'C1' });
    target.add(RELATION, '07k', { AccountId: two, ContactId: contact, IsDirect: false });
    const data = dataset([{ IsActive: true }]);
    for (const n of [2, 3]) {
      data.objects[0].records.push({
        referenceId: `Account-00000${n}`,
        fields: { Name: `Account ${n}`, ExternalId__c: `A${n}` },
      });
      data.objects[2].records.push({
        referenceId: `${RELATION}-00000${n}`,
        fields: { AccountId: `Account-00000${n}`, ContactId: 'Contact-000001', Roles: 'Evaluator' },
      });
    }
    const { loader, options } = setup(data, target, {
      identityKeys: { Account: ['ExternalId__c'], Contact: ['Key__c'] },
    });

    const plan = await loader.planLoad(options({ linkByKeys: true }));
    const report = await loader.load(
      options({ linkByKeys: true, maxRecords: loadPlanRecords(plan) }),
    );

    expect(ofRelations(plan.perObject)).toMatchObject({ toInsert: 1, reusedByKeys: 2 });
    expect(ofRelations(report.perObject)).toMatchObject({ inserted: 1, reused: 2, failed: [] });
  });

  it('counts to insert again, in the simulation of a reload, the relation with another account its purge takes first', async () => {
    const target = new RelatingTarget();
    const one = target.add('Account', '001', { Name: 'One', ExternalId__c: 'A1' });
    target.add('Account', '001', { Name: 'Two', ExternalId__c: 'A2' });
    target.add('Contact', '003', { AccountId: one, Key__c: 'C1' });
    const data = dataset([{ IsActive: true }]);
    data.objects[0].records.push({
      referenceId: 'Account-000002',
      fields: { Name: 'Two', ExternalId__c: 'A2' },
    });
    data.objects[2].records.push({
      referenceId: `${RELATION}-000002`,
      fields: { AccountId: 'Account-000002', ContactId: 'Contact-000001', Roles: 'Evaluator' },
    });
    const { loader, options } = setup(data, target, {
      identityKeys: { Account: ['ExternalId__c'], Contact: ['Key__c'] },
    });
    const first = await loader.load(options({ linkByKeys: true }));
    expect(ofRelations(first.perObject)).toMatchObject({ inserted: 1, reused: 1 });

    const plan = await loader.planLoad(options({ reload: true }));

    // The other, of the contact with its own account, is the target's.
    expect(ofRelations(plan.perObject)).toMatchObject({
      toInsert: 1,
      toPurge: 1,
      reusedByKeys: 1,
    });

    // The reload writes what it counted: held to one record less, it is refused.
    const records = loadPlanRecords(plan);
    await expect(loader.load(options({ reload: true, maxRecords: records - 1 }))).rejects.toThrow(
      'would insert 1 record(s), more than the 0 it may',
    );
    const report = await loader.load(options({ reload: true, maxRecords: records }));
    expect(ofRelations(report.perObject)).toMatchObject({ inserted: 1, reused: 1, failed: [] });
    expect(target.relations().map(({ IsDirect }) => IsDirect)).toEqual([true, false]);
  });

  it('stops at the cancel before the update, and says the relations kept what the target made', async () => {
    const target = new RelatingTarget();
    const stop = new AbortController();
    const { loader, options, progress } = setup(dataset([{ Roles: 'Decision Maker' }]), target);
    const query = target.query.bind(target);
    target.query = (soql) => {
      if (soql.includes(`FROM ${RELATION}`)) stop.abort();
      return query(soql);
    };

    await expect(loader.load(options({ signal: stop.signal }))).rejects.toThrow();

    expect(target.updatesOfRelations()).toEqual([]);
    const line = progress.filter((e) => e.objectName === RELATION).at(-1);
    expect(line?.message).toContain('the load was cancelled before the update');
  });

  it('stops where Production Guard refuses the update, once the relations are linked', async () => {
    const target = new RelatingTarget();
    const data = dataset([{ Roles: 'Decision Maker' }]);
    const { loader, options, progress, guard } = setup(data, target);
    const judge = guard.check.bind(guard);
    vi.spyOn(guard, 'check').mockImplementation((request) =>
      request.operation === 'update'
        ? {
            allowed: false,
            requiresConfirmation: false,
            blockedReason: 'not on this org',
            warnings: [],
            impactSummary: '',
          }
        : judge(request),
    );

    await expect(loader.load(options())).rejects.toThrow('not on this org');

    expect(target.updatesOfRelations()).toEqual([]);
    const line = progress.filter((e) => e.objectName === RELATION).at(-1);
    expect(line?.status).toBe('error');
    expect(line?.message).toContain('1 reused');
  });

  it('says in its simulation which fields the load would give, and to how many relations', async () => {
    const target = new RelatingTarget();
    const { loader, options } = setup(
      dataset([
        { IsActive: true, Roles: 'Decision Maker' },
        { IsActive: false },
        { IsActive: true },
      ]),
      target,
    );

    const plan = await loader.planLoad(options());

    expect(ofRelations(plan.perObject)).toMatchObject({
      toInsert: 0,
      writtenByThePlatform: 3,
      relationsToGive: { records: 2, fields: ['IsActive', 'Roles'] },
    });
    expect(target.sent).toEqual([]);
  });

  it('counts a currency its simulation finds in the target for the relations it differs on alone', async () => {
    // The target makes each in the currency of the user the load writes as.
    const target = new RelatingTarget();
    target.records.set('005000000000001AAA', {
      type: 'User',
      Id: '005000000000001AAA',
      DefaultCurrencyIsoCode: 'USD',
    });
    const { loader, options } = setup(
      dataset([
        { IsActive: true, CurrencyIsoCode: 'USD' },
        { IsActive: true, CurrencyIsoCode: 'USD', Roles: 'Decision Maker' },
        { IsActive: true, CurrencyIsoCode: 'EUR' },
      ]),
      target,
      undefined,
      [],
      '005000000000001AAA',
    );

    const plan = await loader.planLoad(options());

    expect(ofRelations(plan.perObject)).toMatchObject({
      writtenByThePlatform: 3,
      relationsToGive: { records: 2, fields: ['CurrencyIsoCode', 'Roles'] },
    });
    expect(target.sent).toEqual([]);
  });

  it('says nothing of an update in the simulation of relations that lack nothing', async () => {
    const target = new RelatingTarget();
    const { loader, options } = setup(dataset([{ IsActive: true }]), target);

    const plan = await loader.planLoad(options());

    expect(ofRelations(plan.perObject)).not.toHaveProperty('relationsToGive');
  });
});
