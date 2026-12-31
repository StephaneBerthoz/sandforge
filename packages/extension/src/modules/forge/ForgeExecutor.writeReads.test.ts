import { describe, expect, it, vi } from 'vitest';

import type { RecordTypeAvailability } from '../../core/metadata/recordTypeAvailability.js';
import {
  graphEdge,
  graphNode,
  graphOf,
  idField,
  keptTargetOrg,
  lookupField,
  textField,
} from '../../test/keptTargetOrg.js';
import { DATED_ORG } from '../../test/datedAccount.js';
import { muteLeaseRequests } from './AutomationMuteLease.js';
import { ForgeExecutor, type ExecuteOptions, type ForgeWriteBoundary } from './ForgeExecutor.js';
import { forgeRequestPartsOf, writePlanOf } from './ForgeRunGate.js';
import { ForgeRunStore, memoryRunFile } from './ForgeRunStore.js';
import { datesIn } from './movedDates.js';
import { noteStorageWritten } from './storageWritten.js';

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

/*
 * What a clone sends its target as it writes besides its rows was in no
 * price: six objects said about 141 requests and sent 150, nothing refused.
 * Here every request after the gate is counted, and the price holds them.
 */

const ACCOUNT = '001000000000001AAA';
const OWNER = '005000000000001AAA';
const QUEUE = '00G000000000001AAA';
const TYPE = '012000000000001AAA';
const TYPE_OF_THE_TARGET = '012000000000002AAA';
const CONTACTS = 201;
const contact = (at: number): string => `003${String(at).padStart(12, '0')}AAA`;

const type = (recordTypeId: string): RecordTypeAvailability => ({
  recordTypeId,
  developerName: 'Retail',
  name: 'Retail',
  available: true,
  active: true,
  master: false,
  defaultRecordTypeMapping: false,
});

/** An account of a record type, its contacts, 201 of them, that report to the last one, and an activated order. */
function orgs(contacts = CONTACTS) {
  const owned = lookupField('OwnerId', 'User');
  return keptTargetOrg(
    {
      Account: [
        idField,
        textField('Name'),
        owned,
        lookupField('RecordTypeId', 'RecordType'),
        textField('Rating', {
          type: 'picklist',
          restrictedPicklist: true,
          picklistValues: ['Hot', 'Cold'],
        }),
      ],
      Contact: [
        idField,
        textField('LastName'),
        owned,
        lookupField('AccountId', 'Account'),
        lookupField('ReportsToId', 'Contact'),
      ],
      Order: [
        idField,
        textField('Name'),
        lookupField('AccountId', 'Account'),
        textField('Status', { nillable: false }),
        lookupField('OwnerId', 'User'),
      ],
    },
    {
      Account: [{ Id: ACCOUNT, Name: 'Acme', OwnerId: OWNER, RecordTypeId: TYPE, Rating: 'Hot' }],
      Contact: Array.from({ length: contacts }, (_, i) => ({
        Id: contact(i + 1),
        LastName: `Contact ${String(i + 1)}`,
        OwnerId: OWNER,
        AccountId: ACCOUNT,
        ReportsToId: contact(contacts),
      })),
      Order: [
        {
          Id: '801000000000001AAA',
          Name: 'First',
          AccountId: ACCOUNT,
          Status: 'Activated',
          OwnerId: QUEUE,
        },
      ],
    },
  );
}

/** An account and, under it, a row of each of so many custom objects, less one. */
function orgsOf(objects: number) {
  const names = Array.from({ length: objects - 1 }, (_, i) => `Part_${String(i + 1)}__c`);
  const org = keptTargetOrg(
    Object.fromEntries([
      ['Account', [idField, textField('Name')]],
      ...names.map((name) => [
        name,
        [idField, textField('Name'), lookupField('Account__c', 'Account')],
      ]),
    ]),
    Object.fromEntries([
      ['Account', [{ Id: ACCOUNT, Name: 'Acme' }]],
      ...names.map((name, i) => [
        name,
        [{ Id: `a0${String(i).padStart(13, '0')}AAA`, Name: name, Account__c: ACCOUNT }],
      ]),
    ]),
  );
  return { org, names };
}

/** The permission sets the mute of a run assigns: none, but where a test says some. */
interface Muted {
  /** What the lease its gate takes assigned. */
  assigned: number;
  /** Whether each object of the target has a record type besides Master, not the account alone. */
  typed: boolean;
}

/** Run a clone of the account; what its gate was told, and what it sent the target after. */
async function run(
  dryRun: boolean,
  { deps } = orgs(),
  children: readonly string[] = ['Contact', 'Order'],
  options: Partial<ExecuteOptions> = {},
  { assigned, typed }: Muted = { assigned: 0, typed: false },
) {
  const sent: string[] = [];
  const typesOf = (org: string, objectApiName: string): RecordTypeAvailability[] =>
    typed || objectApiName === 'Account' ? [type(org === 'src' ? TYPE : TYPE_OF_THE_TARGET)] : [];
  let past = false;
  const counted = new Proxy(
    {
      ...deps,
      orgTime: async () => new Date().toISOString(),
      describeObject: async (org: string, objectApiName: string) => ({
        keyPrefix: null,
        recordTypes: typesOf(org, objectApiName),
      }),
      describeObjectAgain: async (org: string, objectApiName: string) => ({
        keyPrefix: null,
        recordTypes: typesOf(org, objectApiName),
      }),
      recordTypePicklists: async () =>
        new Map([['Rating', { values: ['Hot'], defaultValue: null }]]),
    },
    {
      get: (target, name, receiver) => {
        const value: unknown = Reflect.get(target, name, receiver);
        if (typeof value !== 'function') return value;
        return (...args: unknown[]): unknown => {
          // A describe is kept from the discovery: none is sent, but one asked again.
          const kept = String(name).startsWith('describe') && name !== 'describeObjectAgain';
          if (past && args[0] === 'tgt' && !kept) {
            sent.push(`${String(name)} ${String(args[1])}`);
          }
          return Reflect.apply(value, target, args) as unknown;
        };
      },
    },
  );
  let boundary: ForgeWriteBoundary | undefined;
  const summary = await new ForgeExecutor(counted).execute(
    graphOf(
      [graphNode('Account', 0), ...children.map((name) => graphNode(name, 1))],
      children.map((name) => graphEdge('Account', name)),
    ),
    'src',
    'tgt',
    () => undefined,
    {
      rootRecordId: ACCOUNT,
      rootObjectApiName: 'Account',
      owners: 'same',
      dryRun,
      recordTypeMappings: [
        { sourceId: TYPE, targetId: TYPE_OF_THE_TARGET, developerName: 'Retail' },
      ],
      ...(dryRun ? {} : { stream: { store: ForgeRunStore.open(memoryRunFile()) } }),
      ...options,
      beforeWrite: async (told) => {
        boundary = told;
        past = true;
        if (dryRun || assigned === 0) return undefined;
        return { lease: { assigned, giveBack: async () => undefined } };
      },
    },
  );
  const { objects, readBack, writeReads, typesReadAgain } = boundary!;
  const assign = Array.from({ length: assigned }, () => ({
    permissionSet: 'Quiet',
    label: 'Quiet',
    permissions: ['Load_Data'],
  }));
  const priced = forgeRequestPartsOf({
    plan: writePlanOf(objects),
    updatedAfterInsert: ['Contact', 'Order'],
    readBack,
    writeReads,
    // As its gate counts it, less what the lease itself sends, which goes by
    // no call of the run's.
    mute: muteLeaseRequests({ assign }, typesReadAgain) - muteLeaseRequests({ assign }),
  });
  return { summary, boundary: boundary!, sent, priced };
}

describe('the requests a clone sends its target besides its rows', () => {
  it('are all in the price its gate is asked to pass', async () => {
    const { summary, boundary, sent, priced } = await run(false);

    expect(summary).toMatchObject({ successCount: CONTACTS + 2, failedCount: 0, errors: [] });
    const reads = sent.filter((call) => !/^(?:insert|update)Records /.test(call));
    // The clock as the run ends, first read before its gate; the names of the
    // record types, and the picklists of the account's; the user by its id, and
    // the queues in two; the drafts of the orders' statuses; the dates of 1, 201
    // and 1 records. And, counted with the updates, the clock once, the 201
    // contacts looked at in two calls and the order whose status goes back.
    const looks = 1 + 2 + 1;
    expect(reads).toHaveLength(1 + 2 + 1 + 2 + 1 + 4 + looks);
    // And, at most, the user by its username, which this source does not say.
    expect(boundary.writeReads).toBe(reads.length - looks + 2);
    expect(priced).toEqual({ run: sent.length + 2 });
  });

  it('are what they were for the managers of 2,000 contacts, and a read before each call of 200 that sets them', async () => {
    const { summary, sent, priced } = await run(false, orgs(2_000));

    expect(summary).toMatchObject({ successCount: 2_002, failedCount: 0, errors: [] });
    expect(sent.filter((call) => call === 'updateRecords Contact')).toHaveLength(10);
    // What tells the managers someone set since: ten reads, as many as the calls they go in,
    // and one of the clock, which every update of the run is dated by.
    const looks = sent.filter((call) =>
      /^queryRecords SELECT .*\bReportsToId\b.* FROM Contact\b/.test(call),
    );
    expect(looks).toHaveLength(10);
    // The price says them, but, at most, the user by its username, which this source does not say.
    expect(priced).toEqual({ run: sent.length + 2 });
    // And so do its dry run, and the panel, which asks the same.
    expect((await run(true, orgs(2_000))).priced).toEqual(priced);
  });

  it.each([3, 6, 20])('are in it whatever the objects it writes: %i of them', async (objects) => {
    // One more read an object: the gap grew with them.
    const { org, names } = orgsOf(objects);
    const { summary, boundary, sent, priced } = await run(false, org, names);

    expect(summary).toMatchObject({ successCount: objects, failedCount: 0, errors: [] });
    expect(sent.filter((call) => call.startsWith('insertRecords '))).toHaveLength(objects);
    // The dates of each object's rows, and the clock as it ends; apart, the type the
    // target gave the account, sent without one, and the names of its types.
    expect(boundary.writeReads).toBe(objects + 1);
    expect(priced).toEqual({ run: sent.length - 2, readBack: 2 });
  });

  it.each([3, 6, 20])(
    'are in it when its mute assigns a permission set, which has the types of %i objects read again',
    async (objects) => {
      const { org, names } = orgsOf(objects);
      const muted: Muted = { assigned: 1, typed: true };
      const { boundary, sent, priced } = await run(false, org, names, {}, muted);

      expect(sent.filter((call) => call.startsWith('describeObjectAgain '))).toHaveLength(objects);
      expect(boundary.typesReadAgain).toBe(objects);
      expect(Object.values(priced).reduce((sum, part) => sum + part, 0)).toBe(sent.length);
      expect((await run(true, org, names, {}, muted)).priced).toEqual(priced);

      // A mute that assigns none has none read again, and none is counted.
      const none = await run(false, org, names, {}, { ...muted, assigned: 0 });
      expect(Object.values(none.priced).reduce((sum, part) => sum + part, 0)).toBe(
        none.sent.length,
      );
    },
  );

  it('are in it with the missing parents it copies as it writes the rows that need them', async () => {
    const site = (at: number): string => `a1${String(at).padStart(13, '0')}AAA`;
    const withSites = keptTargetOrg(
      {
        Account: [idField, textField('Name')],
        Visit__c: [
          idField,
          textField('Name'),
          lookupField('Account__c', 'Account'),
          lookupField('Site__c', 'Site__c', { nillable: false }),
        ],
        Site__c: [idField, textField('Name')],
      },
      {
        Account: [{ Id: ACCOUNT, Name: 'Acme' }],
        Visit__c: [1, 2, 3].map((at) => ({
          Id: `a0${String(at).padStart(13, '0')}AAA`,
          Name: `Visit ${String(at)}`,
          Account__c: ACCOUNT,
          // Two of them at the same site.
          Site__c: site(Math.min(at, 2)),
        })),
        Site__c: [1, 2].map((at) => ({ Id: site(at), Name: `Site ${String(at)}` })),
      },
    );
    const { boundary, sent, priced } = await run(false, withSites, ['Visit__c'], {
      // Of whole tables: a clone from a record reads such parents before its gate.
      rootRecordId: undefined,
      rootObjectApiName: undefined,
      expandOrphanParents: true,
    });

    expect(sent.filter((call) => call === 'insertRecords Site__c')).toHaveLength(2);
    expect(boundary.objects.find((o) => o.objectApiName === 'Visit__c')).toMatchObject({
      mayFetch: ['Site__c'],
      parents: 2,
    });
    // And, at most, the describe of a site and the picklists of its record type.
    expect(priced.run + (priced.readBack ?? 0)).toBe(sent.length + 2);
  });

  it('are in it with those that keep the dates it moves on the records of other runs, begun anew by each run, of its dry run as of its own', async () => {
    const asked = vi.fn(() => datesIn(DATED_ORG));
    const withDates = () => {
      const { deps } = orgs();
      return { deps: { ...deps, datesOf: asked } } as unknown as ReturnType<typeof orgs>;
    };
    const alone = await run(false, withDates());
    // No other run wrote to the target: nothing is read of theirs.
    expect(alone.boundary.writeReads).toBe((await run(false)).boundary.writeReads);

    noteStorageWritten(DATED_ORG, { Account: 1 }, { over: [] });
    const besideAnother = await run(false, withDates());
    // A describe of each object, and its calls of 200: three levels up, before and after, and their rows.
    expect(besideAnother.boundary.writeReads).toBe(
      (alone.boundary.writeReads ?? 0) + 3 * 1 + 7 * (1 + 2 + 1),
    );
    expect((await run(true, withDates())).priced).toEqual(besideAnother.priced);
    expect(asked.mock.calls).toEqual([['tgt'], ['tgt'], ['tgt']]);
  });

  it('are in the price of its dry run as in its own', async () => {
    const [dry, real] = [await run(true), await run(false)];
    expect(dry.priced).toEqual(real.priced);
    expect(dry.boundary.dryRun).toBe(true);
  });
});
