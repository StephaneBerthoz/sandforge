import { describe, expect, it } from 'vitest';

import { sweepOrgOf } from '../../bridge/handlers/removalSweep.js';
import {
  TIED_DEFAULT_FIELDS,
  tiedTargetOrg,
  type TiedRow,
  type TiedTargetOrg,
} from '../../test/tiedTargetOrg.js';
import {
  listSweep,
  listSweeps,
  sweepAuditDetails,
  sweepParts,
  type SweepParts,
  SweepsInOneGo,
  type SweepInput,
  type SweepOptions,
} from './ForgeRunSweep.js';

/** A fake record id: the object's prefix, then a counter. */
const id = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;

const USER = id('005', 1);
const ACCOUNT = id('001', 1);
const CONTACT = id('003', 1);
/** A contact someone made by hand as the run's user, nine seconds after the run's account. */
const BY_HAND = id('003', 9);

const FIRST_WRITE = '2026-10-15T09:00:00.000Z';
const LAST_WRITE = '2026-10-15T09:00:40.000Z';
const WRITTEN = '2026-10-15T09:00:30.000+0000';
const NINE_SECONDS_LATER = '2026-10-15T09:00:39.000+0000';

const NOTHING_ASKED: SweepOptions = { includeChanged: false, removalSpans: [] };
const ALL_ASKED: SweepOptions = {
  includeChanged: true,
  removalSpans: [],
  sweepLate: true,
  sweepUntied: true,
};

function made(
  recordId: string,
  at: string,
  lookups: Record<string, string | null> = {},
  by = USER,
): TiedRow {
  return {
    Id: recordId,
    Name: recordId,
    CreatedById: by,
    CreatedDate: at,
    LastModifiedDate: at,
    LastModifiedById: by,
    SystemModstamp: at,
    ...lookups,
  };
}

/**
 * The org after a run of an account and its contact: the task a flow opened
 * on each contact, and a contact made by hand under the account.
 */
function targetOrg(): TiedTargetOrg {
  const org = tiedTargetOrg(USER);
  org.shape('Account', {
    references: { ParentId: ['Account'] },
    children: [
      { childSObject: 'Contact', field: 'AccountId', cascadeDelete: true },
      { childSObject: 'Account', field: 'ParentId' },
    ],
  });
  org.shape('Contact', {
    fields: [...TIED_DEFAULT_FIELDS],
    references: { AccountId: ['Account'] },
    children: [{ childSObject: 'Task', field: 'WhoId', cascadeDelete: true }],
  });
  org.shape('Task', { references: { WhoId: ['Contact'], WhatId: ['Account'] } });
  org.add('Account', made(ACCOUNT, WRITTEN));
  org.add(
    'Contact',
    made(CONTACT, WRITTEN, { AccountId: ACCOUNT }),
    made(BY_HAND, NINE_SECONDS_LATER, { AccountId: ACCOUNT }),
  );
  org.add(
    'Task',
    made(id('00T', 1), WRITTEN, { WhoId: CONTACT }),
    made(id('00T', 9), NINE_SECONDS_LATER, { WhoId: BY_HAND }),
  );
  return org;
}

function input(overrides: Partial<SweepInput> = {}): SweepInput {
  const created = [
    { objectApiName: 'Account', ids: [ACCOUNT] },
    { objectApiName: 'Contact', ids: [CONTACT] },
  ];
  return {
    writtenBetween: { first: FIRST_WRITE, last: LAST_WRITE },
    created,
    remap: new Set(created.flatMap(({ ids }) => ids.map((one) => one.slice(0, 15)))),
    automation: { creates: [] },
    runUserId: USER,
    ties: {},
    ...overrides,
  };
}

const sweepOrg = (org: TiedTargetOrg) => sweepOrgOf(org.conn as never, 'test');

/** The sweep asked, then made whole: what it deleted, and what it says. */
async function swept(org: TiedTargetOrg, told: SweepInput, options = NOTHING_ASKED) {
  const parts = sweepParts(sweepOrg(org), told, options);
  await parts.first();
  await parts.afterRemoval();
  return parts;
}

describe('a sweep told of an object whose records are never deleted there', () => {
  const NEVER = { leaves: { objects: ['Contact'] } };

  it('leaves them whatever it is asked, with what hangs from them alone, and takes the rest', async () => {
    const org = targetOrg();
    const parts = await swept(org, input(NEVER), ALL_ASKED);

    expect(org.ids('Contact')).toEqual([CONTACT, BY_HAND]);
    expect(org.ids('Task')).toEqual([id('00T', 9)]);
    expect(parts.result()).toMatchObject({
      status: 'success',
      objects: [expect.objectContaining({ objectApiName: 'Task', found: 1, deleted: 1 })],
      leftInPlace: [
        { objectApiName: 'Contact', count: 1 },
        { objectApiName: 'Task', count: 1 },
      ],
    });
    expect(parts.takes).toEqual([]);
    expect(sweepAuditDetails(parts.result(), 'run-1')).toMatchObject({
      deleted: 1,
      leftInPlace: 2,
    });
  });

  it('takes them when told of no such object', async () => {
    const org = targetOrg();
    const parts = await swept(org, input());

    expect(org.ids('Contact')).toEqual([CONTACT]);
    expect(parts.result().leftInPlace).toBeUndefined();
    expect(sweepAuditDetails(parts.result(), 'run-1')).not.toHaveProperty('leftInPlace');
  });

  it('takes what hangs from one of them and from a record of the run too', async () => {
    const org = targetOrg();
    org.row('Task', id('00T', 9))!.WhatId = ACCOUNT;
    await swept(org, input(NEVER));

    expect(org.ids('Task')).toEqual([]);
    expect(org.ids('Contact')).toEqual([CONTACT, BY_HAND]);
  });

  it('keeps a record it would take when one of them hangs from it: the org would delete it along', async () => {
    const org = targetOrg();
    const byTheFlow = id('001', 2);
    org.add('Account', made(byTheFlow, WRITTEN, { ParentId: ACCOUNT }));
    org.row('Contact', BY_HAND)!.AccountId = byTheFlow;
    const parts = await swept(org, input(NEVER));

    expect(org.ids('Contact')).toEqual([CONTACT, BY_HAND]);
    expect(org.ids('Account')).toEqual([ACCOUNT, byTheFlow]);
    expect(parts.result().objects.find((o) => o.objectApiName === 'Account')).toMatchObject({
      found: 1,
      deleted: 0,
      keptDependents: 1,
      heldBy: ['Contact'],
    });
  });

  it('counts none of the runs’ own, deactivated since, and still takes what the automation made for one', async () => {
    const org = targetOrg();
    const told = input({
      leaves: { objects: ['contact'], ofTheRuns: new Set([BY_HAND.slice(0, 15)]) },
    });

    const listing = await listSweep(sweepOrg(org), told);
    expect(listing.leftInPlace).toBeUndefined();
    expect(listing.found.map((found) => [found.objectApiName, found.count])).toEqual([['Task', 2]]);

    await swept(org, told);
    expect(org.ids('Task')).toEqual([]);
    expect(org.ids('Contact')).toEqual([CONTACT, BY_HAND]);
  });
});

describe('the sweeps made in one go, each of its own run', () => {
  /** A second run, begun five seconds after the first one's account: an account of its own. */
  const LATER = id('001', 5);
  const second = (): SweepInput => ({
    ...input(),
    writtenBetween: { first: '2026-10-15T09:00:35.000Z', last: '2026-10-15T09:01:00.000Z' },
    created: [{ objectApiName: 'Account', ids: [LATER] }],
    remap: new Set([ACCOUNT, CONTACT, LATER].map((one) => one.slice(0, 15))),
  });
  const first = (): SweepInput => ({
    ...input(),
    remap: new Set([ACCOUNT, CONTACT, LATER].map((one) => one.slice(0, 15))),
  });
  const withTheSecond = (): TiedTargetOrg => {
    const org = targetOrg();
    org.add('Account', made(LATER, '2026-10-15T09:00:55.000+0000'));
    return org;
  };

  it('says nothing left, by hand or tied to nothing, of what another of them takes', async () => {
    // Told of its own run alone, the second said "Contact: 1 (left)" of the
    // contact the first one deleted.
    const org = withTheSecond();
    const among = new SweepsInOneGo();
    const options = { ...NOTHING_ASKED, among };
    const sweeps = [second(), first()].map((told) => sweepParts(sweepOrg(org), told, options));
    for (const parts of sweeps) await parts.ask();
    for (const parts of sweeps) await parts.first();
    for (const parts of sweeps) await parts.afterRemoval();

    const [ofTheSecond, ofTheFirst] = sweeps.map((parts) => parts.result());
    expect(org.ids('Contact')).toEqual([CONTACT]);
    expect(ofTheFirst.objects.find((o) => o.objectApiName === 'Contact')?.deleted).toBe(1);
    expect(ofTheSecond.handWork).toEqual([]);
    expect(ofTheSecond.left).toBeUndefined();
  });

  it('is listed so too, before anything is deleted', async () => {
    const org = withTheSecond();
    const alone = await listSweep(sweepOrg(org), second());
    expect(alone.handWork).toEqual([
      { objectApiName: 'Contact', count: 1, records: [{ id: BY_HAND }] },
    ]);
    expect(alone.untied?.objects).toEqual([{ objectApiName: 'Task', count: 1 }]);

    const [ofTheSecond, ofTheFirst] = await listSweeps(sweepOrg(org), [
      { input: second() },
      { input: first() },
    ]);

    expect(ofTheSecond.handWork).toEqual([]);
    expect(ofTheSecond.untied?.objects).toEqual([]);
    expect(ofTheFirst.found.map((found) => [found.objectApiName, found.count])).toEqual(
      expect.arrayContaining([
        ['Contact', 1],
        ['Task', 2],
      ]),
    );
    expect(org.deletes).toEqual([]);
  });

  it('hands each sweep so asked over once it has read, in their order, and none of a list asked nothing', async () => {
    const org = withTheSecond();
    const told: SweepParts[] = [];
    const sweeps = [{ input: second() }, { input: first() }];

    const listings = await listSweeps(sweepOrg(org), sweeps, {}, (parts) => void told.push(parts));

    expect(told.map(({ listing }) => listing?.window)).toEqual(
      listings.map(({ window }) => window),
    );
    // What each would do, told with the run's records gone, and nothing done.
    expect(told[1].foreseen(() => true)).toMatchObject({ status: 'success' });
    expect(org.deletes).toEqual([]);

    await listSweeps(sweepOrg(org), sweeps, undefined, (parts) => void told.push(parts));
    expect(told).toHaveLength(2);
  });

  it('still says left what none of them takes', async () => {
    const org = withTheSecond();
    org.row('Contact', BY_HAND)!.AccountId = null;
    const listings = await listSweeps(sweepOrg(org), [{ input: second() }, { input: first() }]);

    for (const { handWork } of listings) {
      expect(handWork).toEqual([
        { objectApiName: 'Contact', count: 1, records: [{ id: BY_HAND }] },
      ]);
    }
  });

  it('leaves a sweep be whose neighbour could not read', async () => {
    const org = withTheSecond();
    const among = new SweepsInOneGo();
    among.join(async () => {
      throw new Error('REQUEST_LIMIT_EXCEEDED');
    });
    const parts = sweepParts(sweepOrg(org), first(), { ...NOTHING_ASKED, among });
    await parts.first();
    await parts.afterRemoval();

    expect(parts.result().status).toBe('success');
    expect(org.ids('Contact')).toEqual([CONTACT]);
  });
});

describe('a sweep beside another run of this machine in its window', () => {
  /** The account that run wrote, and the contact its automation made under it. */
  const OTHERS = id('001', 7);
  const FOR_OTHERS = id('003', 7);
  const beside = (more: object = {}) =>
    input({ ties: { otherRuns: [{ ids: [OTHERS], ...more }] } });

  it('calls no hand work what hangs from a record of that run, whose own sweep takes it, and leaves it whatever it is asked', async () => {
    // Taken back together, the two runs of an environment said of one contact
    // "hand work, likely", then deleted it.
    const org = targetOrg();
    org.add('Account', made(OTHERS, WRITTEN));
    org.add('Contact', made(FOR_OTHERS, WRITTEN, { AccountId: OTHERS }));

    const listing = await listSweep(sweepOrg(org), beside(), []);
    const parts = await swept(org, beside(), ALL_ASKED);

    expect(listing.handWork).toEqual([]);
    expect(listing.untied?.objects).toEqual([{ objectApiName: 'Contact', count: 1 }]);
    expect(listing.untied?.refusalReasons?.map(({ code }) => code)).toEqual([
      'otherRuns',
      'otherMachines',
    ]);
    expect(org.ids('Contact')).toContain(FOR_OTHERS);
    expect(parts.result().handWork).toEqual([]);
  });

  it('still calls hand work what hangs from none of its records, or from those of a run outside the window', async () => {
    const org = targetOrg();
    org.add('Account', made(OTHERS, WRITTEN));
    org.add('Contact', made(FOR_OTHERS, WRITTEN));
    const none = await listSweep(sweepOrg(org), beside(), []);
    org.row('Contact', FOR_OTHERS)!.AccountId = OTHERS;
    const outside = await listSweep(sweepOrg(org), beside({ outsideWindow: true }), []);

    const said = [{ objectApiName: 'Contact', count: 1, records: [{ id: FOR_OTHERS }] }];
    expect(none.handWork).toEqual(said);
    expect(outside.handWork).toEqual(said);
  });
});
