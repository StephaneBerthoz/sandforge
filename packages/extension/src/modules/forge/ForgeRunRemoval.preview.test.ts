import { describe, expect, it, vi } from 'vitest';
import type { ForgeRunObjectRecords } from '@sandforge/shared';
import {
  removeRunRecords,
  type RemovalOrg,
  type RemovalPreviewObject,
  type RunRemovalOptions,
} from './ForgeRunRemoval.js';
import { MEMORY_ORG_USER, MemoryRemovalOrg } from '../../test/memoryRemovalOrg.js';

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

/*
 * The removal asked for a preview alone: it reads the run's records as it
 * reads them before its first write, says per object what it would delete,
 * keep, leave and not find, and stops there. An environment's plan reads
 * every applied run this way, so a preview that wrote anything would write
 * on every plan.
 */

/** A fake id: the object's prefix and a counter, the length of a real one. */
const fakeId = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;

/** Minutes before now, as the org dates a record. */
const minutesAgo = (minutes: number): string =>
  new Date(Date.now() - minutes * 60_000).toISOString();

const ACCOUNTS = Array.from({ length: 3 }, (_, n) => fakeId('001', n));
const CONTACTS = Array.from({ length: 5 }, (_, n) => fakeId('003', n));
/** Someone else working in the org. */
const COLLEAGUE = fakeId('005', 2);

/** What the run created, children first, the last written first. */
const PLAN: ForgeRunObjectRecords[] = [
  { objectApiName: 'Contact', ids: [...CONTACTS].reverse() },
  { objectApiName: 'Account', ids: [...ACCOUNTS].reverse() },
];

/** The run's span on the org's clock: it wrote ten minutes ago. */
const SPAN = {
  runStartedAt: new Date(Date.now() - 11 * 60_000),
  runEndedAt: new Date(Date.now() - 9 * 60_000),
};

/**
 * The target as the run left it ten minutes ago, since when a colleague
 * changed a contact, a contact went to the recycle bin, another was deleted
 * and its bin emptied, which a read still finds deleted (P11), and a third
 * was purged from the bin for good, which no read finds.
 */
function target(): MemoryRemovalOrg {
  const org = new MemoryRemovalOrg({
    Account: [{ childSObject: 'Contact', field: 'AccountId', cascadeDelete: false }],
  });
  const at = minutesAgo(10);
  for (const id of ACCOUNTS) org.add('Account', { Id: id }, at);
  CONTACTS.forEach((id, n) => org.add('Contact', { Id: id, AccountId: ACCOUNTS[n % 3] }, at));
  org.add('User', { Id: COLLEAGUE, Name: 'A colleague' }, minutesAgo(600));
  org.edit('Contact', CONTACTS[0], { Title: 'Changed since' }, COLLEAGUE);
  org.trash('Contact', CONTACTS[1]);
  org.trash('Contact', CONTACTS[2]);
  org.empty(CONTACTS[2]);
  org.trash('Contact', CONTACTS[3]);
  org.purge(CONTACTS[3]);
  return org;
}

/**
 * `org` with every write it could be asked for thrown: a delete, a delete
 * job, an update — the status a removal sets back to Draft and gives back.
 */
function readOnly(org: MemoryRemovalOrg) {
  const refused = (): never => {
    throw new Error('a preview wrote to the org');
  };
  const writes = {
    destroy: vi.fn(refused),
    bulkDestroy: vi.fn(refused),
    update: vi.fn(refused),
  };
  const session: RemovalOrg = {
    query: (soql) => org.query(soql),
    queryDeleted: (soql) => org.queryDeleted(soql),
    describe: (objectApiName) => org.describe(objectApiName),
    describeGlobal: () => org.describeGlobal(),
    serverTime: () => org.serverTime(),
    userId: () => org.userId(),
    ...writes,
  };
  return { session, writes };
}

/** The preview of each object, by its name. */
function byObject(objects: readonly RemovalPreviewObject[]): Record<string, RemovalPreviewObject> {
  return Object.fromEntries(objects.map((object) => [object.objectApiName, object]));
}

describe('a removal asked for a preview alone', () => {
  it('says per object what it would delete, keep, leave and not find, and calls no write of the org', async () => {
    const org = target();
    const { session, writes } = readOnly(org);
    const sweep = vi.fn(async () => true);
    const onUndeletable = vi.fn(async () => true);
    const options: RunRemovalOptions = {
      ...SPAN,
      includeChanged: false,
      previewOnly: true,
      sweep,
      onUndeletable,
    };

    const outcome = await removeRunRecords(session, PLAN, options);

    expect(writes.destroy).not.toHaveBeenCalled();
    expect(writes.bulkDestroy).not.toHaveBeenCalled();
    expect(writes.update).not.toHaveBeenCalled();
    expect(sweep).not.toHaveBeenCalled();
    expect(onUndeletable).not.toHaveBeenCalled();
    expect(org.deletes).toEqual([]);
    expect(org.all('Contact').map((row) => row.Id)).toEqual([CONTACTS[0], CONTACTS[4]]);
    expect(org.all('Account').map((row) => row.Id)).toEqual(ACCOUNTS);

    expect(outcome).toMatchObject({ objects: [], cancelled: false, gone: [], stamps: {} });
    expect(outcome.span).toBeUndefined();
    // Children before their parents, as the removal would take them.
    expect(outcome.preview?.objects.map((object) => object.objectApiName)).toEqual([
      'Contact',
      'Account',
    ]);
    const preview = byObject(outcome.preview?.objects ?? []);
    expect(preview.Contact).toMatchObject({
      planned: 5,
      toDelete: 1,
      // In the bin, and emptied from it: no read tells them apart.
      alreadyGone: 2,
      changedSince: 1,
      keptChanged: 1,
      changedBy: { [COLLEAGUE]: 1 },
      undeletable: 0,
      notVisible: 1,
      unread: 0,
    });
    expect(preview.Contact?.reasons).toEqual([expect.stringMatching(/^Not visible: 1 record/)]);
    expect(preview.Account).toMatchObject({ planned: 3, toDelete: 3, changedSince: 0 });
    expect(outcome.preview?.userNames).toEqual({ [COLLEAGUE]: 'A colleague' });

    // Every record handed over is left, for the removal that follows.
    const left: string[] = [];
    for await (const { ids } of outcome.left()) left.push(...ids);
    expect(left.sort()).toEqual([...CONTACTS, ...ACCOUNTS].sort());
  });

  it('counts what the removal then deletes, keeps and finds gone, record for record', async () => {
    const org = target();

    const previewed = await removeRunRecords(org, PLAN, {
      ...SPAN,
      includeChanged: false,
      previewOnly: true,
    });
    const removed = await removeRunRecords(org, PLAN, { ...SPAN, includeChanged: false });

    const preview = byObject(previewed.preview?.objects ?? []);
    for (const object of removed.objects) {
      const said = preview[object.objectApiName];
      expect(said?.toDelete, object.objectApiName).toBe(object.deleted);
      expect(said?.keptChanged, object.objectApiName).toBe(object.keptChanged);
      expect(said?.alreadyGone, object.objectApiName).toBe(object.alreadyGone);
      expect(said?.notVisible ?? 0, object.objectApiName).toBe(object.notVisible ?? 0);
    }
  });

  it('counts the records changed since to delete when they are included, and still names who changed them', async () => {
    const org = target();

    const outcome = await removeRunRecords(org, PLAN, {
      ...SPAN,
      includeChanged: true,
      previewOnly: true,
    });

    expect(byObject(outcome.preview?.objects ?? []).Contact).toMatchObject({
      toDelete: 2,
      changedSince: 1,
      keptChanged: 0,
      changedBy: { [COLLEAGUE]: 1 },
    });
    expect(org.deletes).toEqual([]);
    expect(outcome.previewKept).toBeUndefined();
  });

  it('names the records it keeps one by one, as changed since, beside the counts of their object', async () => {
    // What a duplicate record set names is judged by them: by its object, the
    // set of a contact the removal sends was one it "may" take.
    const outcome = await removeRunRecords(target(), PLAN, {
      ...SPAN,
      includeChanged: false,
      previewOnly: true,
    });

    expect([...(outcome.previewKept ?? [])]).toEqual([CONTACTS[0].slice(0, 15)]);
  });

  it('names those it found nowhere, and every one of an object the org did not let it read, apart from those it keeps', async () => {
    const options = { ...SPAN, includeChanged: false, previewOnly: true };
    const nowhere = await removeRunRecords(target(), PLAN, options);
    const org = target();
    org.refuseRead.set('Account', { errorCode: 'QUERY_TIMEOUT', message: 'It ran too long.' });
    const unread = await removeRunRecords(org, PLAN, options);

    const keys = (ids: readonly string[]): string[] => ids.map((id) => id.slice(0, 15));
    // Those in the recycle bin are gone, and are not among them.
    expect([...(nowhere.previewUnseen ?? [])]).toEqual(keys([CONTACTS[3]]));
    expect([...(unread.previewUnseen ?? [])].sort()).toEqual(keys([...ACCOUNTS, CONTACTS[3]]));
  });

  it('names the objects the user may not delete without asking, and leaves their records', async () => {
    const org = target();
    org.undeletable.add('Account');
    const onUndeletable = vi.fn(async () => false);

    const outcome = await removeRunRecords(org, PLAN, {
      ...SPAN,
      includeChanged: false,
      previewOnly: true,
      onUndeletable,
    });

    expect(onUndeletable).not.toHaveBeenCalled();
    expect(outcome.undeletable).toEqual([{ objectApiName: 'Account', records: 3 }]);
    expect(outcome.stoppedForUndeletable).toBeUndefined();
    const account = byObject(outcome.preview?.objects ?? []).Account;
    expect(account).toMatchObject({ planned: 3, toDelete: 0, undeletable: 3 });
    expect(account?.reasons).toEqual([
      expect.stringContaining('may not delete Account records in this org'),
    ]);
  });

  it('counts the records of an object it cannot read as unread, with the org’s words', async () => {
    const org = target();
    org.refuseRead.set('Account', {
      errorCode: 'INSUFFICIENT_ACCESS',
      message: 'The user may not read Account.',
    });

    const outcome = await removeRunRecords(org, PLAN, {
      ...SPAN,
      includeChanged: false,
      previewOnly: true,
    });

    expect(byObject(outcome.preview?.objects ?? []).Account).toMatchObject({
      planned: 3,
      toDelete: 0,
      unread: 3,
      reasons: ['INSUFFICIENT_ACCESS: The user may not read Account.'],
    });
  });

  it('names its own user too when the records were changed by the user it runs as', async () => {
    const org = target();
    org.edit('Account', ACCOUNTS[1], { Name: 'Renamed' }, MEMORY_ORG_USER);

    const outcome = await removeRunRecords(org, PLAN, {
      ...SPAN,
      includeChanged: false,
      previewOnly: true,
    });

    expect(byObject(outcome.preview?.objects ?? []).Account).toMatchObject({
      keptChanged: 1,
      changedBy: { [MEMORY_ORG_USER]: 1 },
    });
    // The org holds no user record for it: it stays named by its Id.
    expect(outcome.preview?.userNames).toEqual({ [COLLEAGUE]: 'A colleague' });
  });

  it('stops before it reads anything once stopped, and says nothing of what it would do', async () => {
    const org = target();
    const stop = new AbortController();
    stop.abort();

    const outcome = await removeRunRecords(org, PLAN, {
      ...SPAN,
      includeChanged: false,
      previewOnly: true,
      signal: stop.signal,
    });

    expect(outcome.cancelled).toBe(true);
    expect(outcome.preview).toBeUndefined();
    expect(org.deletes).toEqual([]);
  });
});

describe('a removal asked for a preview, with what hangs from the records', () => {
  /** Two accounts and a contact under each, the run's; contacts go with their account. */
  function cascading(): MemoryRemovalOrg {
    const org = new MemoryRemovalOrg({
      Account: [{ childSObject: 'Contact', field: 'AccountId', cascadeDelete: true }],
    });
    const at = minutesAgo(10);
    for (const id of ACCOUNTS.slice(0, 2)) org.add('Account', { Id: id }, at);
    CONTACTS.slice(0, 2).forEach((id, n) =>
      org.add('Contact', { Id: id, AccountId: ACCOUNTS[n] }, at),
    );
    return org;
  }
  const plan: ForgeRunObjectRecords[] = [
    { objectApiName: 'Contact', ids: CONTACTS.slice(0, 2) },
    { objectApiName: 'Account', ids: ACCOUNTS.slice(0, 2) },
  ];

  it('keeps an account a contact made by hand since the run hangs from, and names what holds it', async () => {
    const org = cascading();
    org.add(
      'Contact',
      { Id: fakeId('003', 9), AccountId: ACCOUNTS[0], CreatedById: COLLEAGUE },
      minutesAgo(2),
    );
    const { session, writes } = readOnly(org);

    const held = await removeRunRecords(session, plan, {
      ...SPAN,
      includeChanged: false,
      previewOnly: true,
      previewHeld: true,
    });
    const unread = await removeRunRecords(session, plan, {
      ...SPAN,
      includeChanged: false,
      previewOnly: true,
    });

    expect(byObject(held.preview?.objects ?? []).Account).toMatchObject({
      planned: 2,
      toDelete: 1,
      keptDependents: 1,
      heldBy: ['Contact'],
    });
    // A duplicate set naming the account it holds is not one its deletes leave empty.
    expect([...(held.previewKept ?? [])]).toEqual([ACCOUNTS[0].slice(0, 15)]);
    expect(byObject(held.preview?.objects ?? []).Contact).toMatchObject({ toDelete: 2 });
    expect(byObject(held.preview?.objects ?? []).Contact).not.toHaveProperty('keptDependents');
    // Unasked, what hangs from them is not read: the account counts to delete.
    expect(byObject(unread.preview?.objects ?? []).Account).toMatchObject({ toDelete: 2 });
    expect(byObject(unread.preview?.objects ?? []).Account).not.toHaveProperty('keptDependents');
    expect(writes.destroy).not.toHaveBeenCalled();
  });

  it('counts as kept an account the org will refuse for an entitlement its automation made, and the removal keeps it too', async () => {
    // The describe says that the entitlement goes along: the preview counted
    // the account to delete, and the org then refused it.
    const org = new MemoryRemovalOrg({
      Account: [
        { childSObject: 'Contact', field: 'AccountId', cascadeDelete: true },
        {
          childSObject: 'Entitlement',
          field: 'AccountId',
          cascadeDelete: true,
          restrictedDelete: true,
        },
      ],
    });
    const at = minutesAgo(10);
    ACCOUNTS.forEach((id) => org.add('Account', { Id: id }, at));
    CONTACTS.forEach((id, n) => org.add('Contact', { Id: id, AccountId: ACCOUNTS[n] }, at));
    org.add('Entitlement', { Id: fakeId('550', 0), AccountId: ACCOUNTS[0] }, at);

    const { preview } = await removeRunRecords(org, plan, {
      ...SPAN,
      includeChanged: false,
      previewOnly: true,
      previewHeld: true,
    });
    expect(byObject(preview?.objects ?? []).Account).toMatchObject({
      planned: 2,
      toDelete: 1,
      keptDependents: 1,
      heldBy: ['Entitlement'],
    });

    const removed = await removeRunRecords(org, plan, { ...SPAN, includeChanged: false });
    expect(removed.objects.find(({ objectApiName }) => objectApiName === 'Account')).toMatchObject({
      deleted: 1,
      keptDependents: 1,
    });
    const left = org.all('Account').map(({ Id }) => Id);
    expect(left).toContain(ACCOUNTS[0]);
    expect(left).not.toContain(ACCOUNTS[1]);
  });

  describe('told of records kept in place', () => {
    const REGIONS = [fakeId('a02', 0), fakeId('a02', 1)];
    /** The two accounts under a region each, which goes with neither: the org refuses its delete. */
    function regions(): { org: MemoryRemovalOrg; plan: ForgeRunObjectRecords[] } {
      const org = new MemoryRemovalOrg({
        Account: [{ childSObject: 'Contact', field: 'AccountId', cascadeDelete: true }],
        Region__c: [
          {
            childSObject: 'Account',
            field: 'Region__c',
            cascadeDelete: false,
            restrictedDelete: true,
          },
        ],
      });
      const at = minutesAgo(10);
      REGIONS.forEach((id) => org.add('Region__c', { Id: id }, at));
      REGIONS.forEach((region, n) => {
        org.add('Account', { Id: ACCOUNTS[n], Region__c: region }, at);
        org.add('Contact', { Id: CONTACTS[n], AccountId: ACCOUNTS[n] }, at);
      });
      return { org, plan: [...plan, { objectApiName: 'Region__c', ids: REGIONS }] };
    }
    const previewed = async (org: MemoryRemovalOrg, of: ForgeRunObjectRecords[]) =>
      byObject(
        (
          await removeRunRecords(org, of, {
            ...SPAN,
            includeChanged: false,
            previewOnly: true,
            previewHeld: true,
            keptInPlace: new Set([CONTACTS[0]]),
          })
        ).preview?.objects ?? [],
      );

    it('counts apart one of the run and what it hangs from, up to the top, and holds none of them', async () => {
      const { org, plan: whole } = regions();

      const objects = await previewed(org, whole);

      for (const name of ['Contact', 'Account', 'Region__c']) {
        expect(objects[name]).toMatchObject({ planned: 2, toDelete: 1, keptInPlace: 1 });
        expect(objects[name]).not.toHaveProperty('keptDependents');
      }
    });

    it('counts apart one changed since that one of them hangs from, with what it hangs from in turn', async () => {
      // Counted as kept for its change, which nothing the request can ask for
      // undoes, it held its region too: what asked to keep the contact in
      // place keeps the three whatever changed.
      const { org, plan: whole } = regions();
      org.edit('Account', ACCOUNTS[0], { Name: 'Changed since' }, COLLEAGUE);

      const objects = await previewed(org, whole);

      expect(objects.Account).toMatchObject({
        planned: 2,
        toDelete: 1,
        changedSince: 1,
        keptChanged: 0,
        keptInPlace: 1,
        changedBy: { [COLLEAGUE]: 1 },
      });
      expect(objects.Region__c).toMatchObject({ planned: 2, toDelete: 1, keptInPlace: 1 });
      expect(objects.Region__c).not.toHaveProperty('keptDependents');
    });

    it('counts apart one it was told of that changed since, with what it hangs from in turn', async () => {
      const { org, plan: whole } = regions();
      org.edit('Contact', CONTACTS[0], { Name: 'Changed since' }, COLLEAGUE);

      const objects = await previewed(org, whole);

      expect(objects.Contact).toMatchObject({
        planned: 2,
        toDelete: 1,
        changedSince: 1,
        keptChanged: 0,
        keptInPlace: 1,
        changedBy: { [COLLEAGUE]: 1 },
      });
      for (const name of ['Account', 'Region__c']) {
        expect(objects[name]).toMatchObject({ planned: 2, toDelete: 1, keptInPlace: 1 });
        expect(objects[name]).not.toHaveProperty('keptDependents');
      }
    });

    it('still keeps for its change one that none of them hangs from, or that a record that stays hangs from too', async () => {
      const free = regions();
      free.org.edit('Account', ACCOUNTS[1], { Name: 'Changed since' }, COLLEAGUE);
      const held = regions();
      held.org.edit('Account', ACCOUNTS[0], { Name: 'Changed since' }, COLLEAGUE);
      held.org.add(
        'Contact',
        { Id: fakeId('003', 9), AccountId: ACCOUNTS[0], CreatedById: COLLEAGUE },
        minutesAgo(2),
      );

      expect((await previewed(free.org, free.plan)).Account).toMatchObject({
        toDelete: 0,
        keptChanged: 1,
        keptInPlace: 1,
      });
      const { Account, Region__c } = await previewed(held.org, held.plan);
      expect(Account).toMatchObject({ toDelete: 1, keptChanged: 1 });
      expect(Account).not.toHaveProperty('keptInPlace');
      expect(Region__c).toMatchObject({ toDelete: 1, keptDependents: 1 });
    });

    it('still holds what a record that stays, and is not named, hangs from too', async () => {
      const { org, plan: whole } = regions();
      org.add(
        'Contact',
        { Id: fakeId('003', 9), AccountId: ACCOUNTS[0], CreatedById: COLLEAGUE },
        minutesAgo(2),
      );

      const objects = await previewed(org, whole);

      expect(objects.Account).toMatchObject({
        toDelete: 1,
        keptDependents: 1,
        heldBy: ['Contact'],
      });
      expect(objects.Region__c).toMatchObject({
        toDelete: 1,
        keptDependents: 1,
        heldBy: ['Account'],
      });
      expect(objects.Region__c).not.toHaveProperty('keptInPlace');
    });
  });

  it('keeps an account whose contact of the run it keeps as changed since, and none once that is included', async () => {
    const org = cascading();
    org.edit('Contact', CONTACTS[1], { Title: 'Changed since' }, COLLEAGUE);

    const kept = await removeRunRecords(org, plan, {
      ...SPAN,
      includeChanged: false,
      previewOnly: true,
      previewHeld: true,
    });
    const included = await removeRunRecords(org, plan, {
      ...SPAN,
      includeChanged: true,
      previewOnly: true,
      previewHeld: true,
    });

    expect(byObject(kept.preview?.objects ?? []).Account).toMatchObject({
      toDelete: 1,
      keptDependents: 1,
      heldBy: ['Contact'],
    });
    expect(byObject(included.preview?.objects ?? []).Account).toMatchObject({ toDelete: 2 });
    expect(org.deletes).toEqual([]);
  });

  it('lets go what came with the run: a contact made under its account as it wrote, unchanged since', async () => {
    const org = cascading();
    org.add('Contact', { Id: fakeId('003', 9), AccountId: ACCOUNTS[0] }, minutesAgo(10));

    const outcome = await removeRunRecords(org, plan, {
      ...SPAN,
      includeChanged: false,
      previewOnly: true,
      previewHeld: true,
    });

    expect(byObject(outcome.preview?.objects ?? []).Account).toMatchObject({ toDelete: 2 });
    expect(byObject(outcome.preview?.objects ?? []).Account).not.toHaveProperty('keptDependents');
  });
});

describe('a removal asked for a preview of thousands of records, with what hangs from them', () => {
  /**
   * Two accounts of the run with `perAccount` contacts of the run under each,
   * and the relation the platform wrote with each contact as the run wrote:
   * the preview reads them before anything goes, so the accounts' read finds
   * every one of them under the two.
   */
  function volume(perAccount: number): { org: MemoryRemovalOrg; plan: ForgeRunObjectRecords[] } {
    const org = new MemoryRemovalOrg({
      Account: [
        { childSObject: 'Contact', field: 'AccountId', cascadeDelete: true },
        { childSObject: 'AccountContactRelation', field: 'AccountId', cascadeDelete: true },
      ],
      Contact: [
        { childSObject: 'AccountContactRelation', field: 'ContactId', cascadeDelete: true },
      ],
    });
    const at = minutesAgo(10);
    const accounts = ACCOUNTS.slice(0, 2);
    for (const id of accounts) org.add('Account', { Id: id }, at);
    const contacts: string[] = [];
    accounts.forEach((account, a) => {
      for (let n = 0; n < perAccount; n++) {
        const contact = fakeId('003', 1_000 + a * perAccount + n);
        contacts.push(contact);
        org.add('Contact', { Id: contact, AccountId: account }, at);
        org.add(
          'AccountContactRelation',
          { Id: fakeId('07k', 1_000 + a * perAccount + n), AccountId: account, ContactId: contact },
          at,
        );
      }
    });
    return {
      org,
      plan: [
        { objectApiName: 'Contact', ids: contacts },
        { objectApiName: 'Account', ids: accounts },
      ],
    };
  }

  it('lets the accounts go when the read of what hangs from them fills its limit with the run’s own contacts and what came with them', async () => {
    // The purge preview of a replay's --again read the 3 536 contacts and
    // relations under its 113 accounts in one read of 2 000 at most, kept
    // every account as what it could not tell, and refused the replay.
    const { org, plan } = volume(1_100);

    const outcome = await removeRunRecords(org, plan, {
      ...SPAN,
      includeChanged: false,
      previewOnly: true,
      previewHeld: true,
    });

    const objects = byObject(outcome.preview?.objects ?? []);
    expect(objects.Account).toMatchObject({ planned: 2, toDelete: 2 });
    expect(objects.Account).not.toHaveProperty('keptDependents');
    expect(objects.Contact).toMatchObject({ planned: 2_200, toDelete: 2_200 });
    expect(org.deletes).toEqual([]);
  });

  it('names each record that came along once, under the first object whose delete takes it, as the removal then names it', async () => {
    // The purge preview of a replay's --again said the 3 468 relations the
    // platform wrote with the replay's contacts under Contact, and again
    // under Account: 6 939 records taken along for 3 470. The removal that
    // followed said them once, under Contact, whose delete took them.
    const { org, plan } = volume(3);
    /** What each object's deletes take along that came with the run, by object. */
    const said = (
      objects: ReadonlyArray<Pick<RemovalPreviewObject, 'objectApiName' | 'cameAlong'>>,
    ) =>
      Object.fromEntries(
        objects.flatMap((o) => (o.cameAlong ? [[o.objectApiName, o.cameAlong]] : [])),
      );

    const preview = await removeRunRecords(org, plan, {
      ...SPAN,
      includeChanged: false,
      previewOnly: true,
      previewHeld: true,
    });
    const removal = await removeRunRecords(org, plan, { ...SPAN, includeChanged: false });

    expect(said(preview.preview?.objects ?? [])).toEqual({
      Contact: { count: 6, objects: ['AccountContactRelation'] },
    });
    expect(said(removal.objects)).toEqual(said(preview.preview?.objects ?? []));
  });

  it('lets an account go whose own contacts, and what came with them, fill the limit, as the removal takes them first', async () => {
    const { org, plan } = volume(2_000);

    const preview = await removeRunRecords(org, plan, {
      ...SPAN,
      includeChanged: false,
      previewOnly: true,
      previewHeld: true,
    });

    expect(byObject(preview.preview?.objects ?? []).Account).toMatchObject({ toDelete: 2 });
    expect(byObject(preview.preview?.objects ?? []).Account).not.toHaveProperty('keptDependents');
    const removal = await removeRunRecords(org, plan, { ...SPAN, includeChanged: false });
    expect(removal.objects.find((o) => o.objectApiName === 'Account')).toMatchObject({
      deleted: 2,
      keptDependents: 0,
    });
  });

  it('lets an account go under more posts of the run than a read takes, each read with who posted it and when, named once', async () => {
    // A post is told the run's by its writer and its date, which every
    // dependent is read with too. Named twice, the org refused the read of
    // what is left by then, and the account was said kept, which the removal
    // took.
    const org = new MemoryRemovalOrg({
      Account: [{ childSObject: 'FeedItem', field: 'ParentId', cascadeDelete: true }],
    });
    const at = minutesAgo(10);
    org.add('Account', { Id: ACCOUNTS[0] }, at);
    const posts = Array.from({ length: 2_000 }, (_, n) => fakeId('0D5', n));
    for (const id of posts) {
      org.add('FeedItem', { Id: id, ParentId: ACCOUNTS[0], Type: 'TextPost' }, at);
    }
    const plan: ForgeRunObjectRecords[] = [
      { objectApiName: 'FeedItem', ids: posts },
      { objectApiName: 'Account', ids: [ACCOUNTS[0]] },
    ];

    const preview = await removeRunRecords(org, plan, {
      ...SPAN,
      includeChanged: false,
      previewOnly: true,
      previewHeld: true,
    });

    expect(byObject(preview.preview?.objects ?? []).Account).toMatchObject({ toDelete: 1 });
    expect(byObject(preview.preview?.objects ?? []).Account).not.toHaveProperty('keptDependents');
    const removal = await removeRunRecords(org, plan, { ...SPAN, includeChanged: false });
    expect(removal.objects.find((o) => o.objectApiName === 'Account')).toMatchObject({
      deleted: 1,
      keptDependents: 0,
    });
  });

  it('finds, past the first read, the one contact a colleague made among them', async () => {
    const { org, plan } = volume(2_000);
    org.add(
      'Contact',
      { Id: fakeId('003', 9_999), AccountId: ACCOUNTS[1], CreatedById: COLLEAGUE },
      minutesAgo(2),
    );

    const outcome = await removeRunRecords(org, plan, {
      ...SPAN,
      includeChanged: false,
      previewOnly: true,
      previewHeld: true,
    });

    expect(byObject(outcome.preview?.objects ?? []).Account).toMatchObject({
      toDelete: 1,
      keptDependents: 1,
      heldBy: ['Contact'],
    });
  });

  it('says how many came along with an account under which more is left than a read takes, as the removal then takes them', async () => {
    const { org, plan } = volume(1);
    for (let n = 0; n < 2_000; n++) {
      org.add('Contact', { Id: fakeId('003', 20_000 + n), AccountId: ACCOUNTS[0] }, minutesAgo(10));
    }

    const outcome = await removeRunRecords(org, plan, {
      ...SPAN,
      includeChanged: false,
      previewOnly: true,
      previewHeld: true,
    });
    const removal = await removeRunRecords(org, plan, { ...SPAN, includeChanged: false });

    const said = byObject(outcome.preview?.objects ?? []).Account;
    expect(said).toMatchObject({ toDelete: 2, cameAlong: { count: 2_000, objects: ['Contact'] } });
    expect(said).not.toHaveProperty('keptDependents');
    expect(removal.objects.find((o) => o.objectApiName === 'Account')).toMatchObject({
      deleted: 2,
      keptDependents: 0,
      cameAlong: { count: 2_000, objects: ['Contact'] },
    });
  });
});

describe('a removal asked for a preview, with rows a record past Draft locks', () => {
  const BOOK = fakeId('01s', 1);
  const ORDERS = [fakeId('801', 1), fakeId('801', 2)];
  const ITEMS = [fakeId('802', 1), fakeId('802', 2)];
  const PRICES = [fakeId('01u', 1), fakeId('01u', 2)];
  const CONTRACT = fakeId('800', 1);
  const CONTRACT_PRICE = fakeId('1Au', 1);

  /**
   * Two activated orders of the run under one account, an item under each at
   * a price of its own, and an activated contract with the price of its item:
   * the org deletes no item, and no contract price, under one past Draft.
   */
  function pastDraft(): { org: MemoryRemovalOrg; plan: ForgeRunObjectRecords[] } {
    const org = new MemoryRemovalOrg({
      Account: [
        { childSObject: 'Order', field: 'AccountId', cascadeDelete: true },
        { childSObject: 'Contract', field: 'AccountId', restrictedDelete: true },
      ],
      Order: [
        { childSObject: 'OrderItem', field: 'OrderId', cascadeDelete: true },
        { childSObject: 'Task', field: 'WhatId', cascadeDelete: true },
      ],
      Contract: [{ childSObject: 'ContractItemPrice', field: 'ContractId', cascadeDelete: true }],
      PricebookEntry: [
        { childSObject: 'OrderItem', field: 'PricebookEntryId', restrictedDelete: true },
      ],
    });
    for (const status of ['Draft', 'Activated']) {
      org.add('OrderStatus', { Id: `os-${status}`, ApiName: status, StatusCode: status });
      org.add('ContractStatus', { Id: `cs-${status}`, ApiName: status, StatusCode: status });
    }
    const at = minutesAgo(10);
    const [account] = ACCOUNTS;
    const status = 'Activated';
    org.add('Account', { Id: account }, at);
    PRICES.forEach((id) => org.add('PricebookEntry', { Id: id, Pricebook2Id: BOOK }, at));
    ORDERS.forEach((id) => org.add('Order', { Id: id, AccountId: account, Status: status }, at));
    ITEMS.forEach((id, n) =>
      org.add('OrderItem', { Id: id, OrderId: ORDERS[n], PricebookEntryId: PRICES[n] }, at),
    );
    org.add('Contract', { Id: CONTRACT, AccountId: account, Status: status }, at);
    org.add('ContractItemPrice', { Id: CONTRACT_PRICE, ContractId: CONTRACT }, at);
    return {
      org,
      plan: [
        { objectApiName: 'ContractItemPrice', ids: [CONTRACT_PRICE] },
        { objectApiName: 'OrderItem', ids: ITEMS },
        { objectApiName: 'PricebookEntry', ids: PRICES },
        { objectApiName: 'Contract', ids: [CONTRACT] },
        { objectApiName: 'Order', ids: ORDERS },
        { objectApiName: 'Account', ids: [account] },
      ],
    };
  }

  /** Per object, what the preview would delete and keep for records that stay, with what these are. */
  const previewed = async (
    org: MemoryRemovalOrg,
    plan: ForgeRunObjectRecords[],
    more: Partial<RunRemovalOptions> = {},
  ): Promise<Record<string, unknown[]>> => {
    const { session, writes } = readOnly(org);
    const outcome = await removeRunRecords(session, plan, {
      ...SPAN,
      includeChanged: false,
      previewOnly: true,
      previewHeld: true,
      ...more,
    });
    expect(writes.update).not.toHaveBeenCalled();
    return Object.fromEntries(
      (outcome.preview?.objects ?? []).map((o) => [
        o.objectApiName,
        [o.toDelete, o.keptDependents ?? 0, ...(o.heldBy ?? [])],
      ]),
    );
  };

  it('counts to delete the rows of every order and contract the removal takes', async () => {
    const { org, plan } = pastDraft();

    expect(await previewed(org, plan)).toEqual({
      ContractItemPrice: [1, 0],
      OrderItem: [2, 0],
      PricebookEntry: [2, 0],
      Contract: [1, 0],
      Order: [2, 0],
      Account: [1, 0],
    });
  });

  it('keeps the rows of the order and the contract changed since, and what they use, and none once that is included', async () => {
    const { org, plan } = pastDraft();
    org.edit('Order', ORDERS[0], { Description: 'Call first' }, COLLEAGUE);
    org.edit('Contract', CONTRACT, { Description: 'Call first' }, COLLEAGUE);

    expect(await previewed(org, plan)).toEqual({
      ContractItemPrice: [0, 1, 'Contract'],
      OrderItem: [1, 1, 'Order'],
      PricebookEntry: [1, 1, 'OrderItem'],
      Contract: [0, 0],
      Order: [1, 0],
      Account: [0, 1, 'Order', 'Contract'],
    });
    expect(await previewed(org, plan, { includeChanged: true })).toMatchObject({
      ContractItemPrice: [1, 0],
      OrderItem: [2, 0],
      Order: [2, 0],
      Account: [1, 0],
    });
  });

  it('keeps the rows of an order a colleague’s task holds, unchanged itself, which the removal leaves activated', async () => {
    const { org, plan } = pastDraft();
    org.add(
      'Task',
      { Id: fakeId('00T', 1), WhatId: ORDERS[1], CreatedById: COLLEAGUE },
      minutesAgo(2),
    );

    expect(await previewed(org, plan)).toMatchObject({
      OrderItem: [1, 1, 'Order'],
      PricebookEntry: [1, 1, 'OrderItem'],
      Order: [1, 1, 'Task'],
      Account: [0, 1, 'Order'],
    });
  });

  it('keeps the rows the run added to an order it did not create, unless told that order goes, or stays in place', async () => {
    const { org } = pastDraft();
    const plan = [{ objectApiName: 'OrderItem', ids: ITEMS }];

    expect(await previewed(org, plan)).toEqual({ OrderItem: [0, 2, 'Order'] });
    // An order of another load the same reload replaces, and one it deactivates.
    expect(
      await previewed(org, plan, {
        goesWithParent: (row) => row.Id === ORDERS[0],
        keptInPlace: new Set([ORDERS[1]]),
      }),
    ).toEqual({ OrderItem: [2, 0] });
  });
});

describe('a removal asked for a preview with changed records included', () => {
  it('says what a colleague added that the org would take along, as the removal then says it', async () => {
    const org = new MemoryRemovalOrg({
      Account: [{ childSObject: 'Contact', field: 'AccountId', cascadeDelete: true }],
    });
    org.add('Account', { Id: ACCOUNTS[0] }, minutesAgo(10));
    org.add(
      'Contact',
      { Id: CONTACTS[0], AccountId: ACCOUNTS[0], CreatedById: COLLEAGUE },
      minutesAgo(2),
    );
    const plan = [{ objectApiName: 'Account', ids: [ACCOUNTS[0]] }];
    const options = { ...SPAN, includeChanged: true };

    const preview = await removeRunRecords(org, plan, {
      ...options,
      previewOnly: true,
      previewHeld: true,
    });
    expect(org.all('Contact')).toHaveLength(1);
    const removal = await removeRunRecords(org, plan, options);

    const taken = { count: 1, objects: ['Contact'] };
    expect(preview.preview?.objects).toMatchObject([{ toDelete: 1, tookAlong: taken }]);
    expect(removal.objects).toMatchObject([{ deleted: 1, tookAlong: taken }]);
  });
});
