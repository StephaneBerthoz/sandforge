import { describe, expect, it } from 'vitest';
import {
  OwnersInTarget,
  OwnersRead,
  countOwners,
  emptyOwnersTally,
  ownersNamed,
  ownersReportOf,
  type OrgRows,
} from './ownersInTarget.js';

/** Ids shaped as an org's: a user's (005) and a queue's (00G). */
const SOURCE_ADA = '005000000000001AAA';
const SOURCE_BEN = '005000000000002AAA';
const SOURCE_CY = '005000000000003AAA';
const SOURCE_DEE = '005000000000004AAA';
const TARGET_BEN = '005000000000012AAA';
const TARGET_DEE = '005000000000014AAA';
const RUNNING_USER = '005000000000099AAA';
const SOURCE_QUEUE = '00G000000000001AAA';
const TARGET_QUEUE = '00G000000000011AAA';

interface FakeOrg {
  sandbox?: boolean | 'refused';
  users: Array<{ Id: string; Username: string; IsActive?: boolean; UserType?: string }>;
  queues?: Array<{ Id: string; DeveloperName: string; takes: string[] }>;
}

/** An org answering the statements the resolver sends, each kept in `asked`. */
function orgOf(org: FakeOrg, asked: string[]): OrgRows {
  return async (soql) => {
    asked.push(soql);
    const inList = (field: string): string[] => {
      const match = new RegExp(`${field} IN \\(([^)]*)\\)`).exec(soql);
      return match ? match[1].split(', ').map((value) => value.slice(1, -1).toLowerCase()) : [];
    };
    const users = org.users.map((user) => ({ IsActive: true, UserType: 'Standard', ...user }));
    if (soql.startsWith('SELECT IsSandbox FROM Organization')) {
      if (org.sandbox === 'refused') throw new Error('INVALID_TYPE');
      return [{ IsSandbox: org.sandbox === true }];
    }
    if (soql.includes('FROM User WHERE Id IN')) {
      const ids = inList('Id');
      return users.filter((user) => ids.includes(user.Id.toLowerCase()));
    }
    if (soql.includes('FROM User WHERE Username IN')) {
      const names = inList('Username');
      return users.filter((user) => names.includes(user.Username.toLowerCase()));
    }
    if (soql.includes('FROM User WHERE Id =')) {
      return users.filter((user) => soql.includes(user.Id));
    }
    if (soql.includes('FROM Group WHERE Id IN')) {
      const ids = inList('Id');
      return (org.queues ?? []).filter((queue) => ids.includes(queue.Id.toLowerCase()));
    }
    if (soql.includes('FROM QueueSobject')) {
      return (org.queues ?? []).flatMap((queue) =>
        queue.takes.map((object) => ({ QueueId: queue.Id, SobjectType: object })),
      );
    }
    if (soql.includes("FROM Group WHERE Type = 'Queue'")) {
      return (org.queues ?? []).map(({ Id, DeveloperName }) => ({ Id, DeveloperName }));
    }
    throw new Error(`unexpected statement: ${soql}`);
  };
}

function resolverOf(source: FakeOrg, target: FakeOrg) {
  const sourceAsked: string[] = [];
  const targetAsked: string[] = [];
  const owners = new OwnersInTarget({
    source: orgOf(source, sourceAsked),
    target: orgOf(target, targetAsked),
    writesAs: async () => RUNNING_USER,
  });
  return { owners, sourceAsked, targetAsked };
}

const SOURCE: FakeOrg = {
  sandbox: true,
  users: [
    { Id: SOURCE_ADA, Username: 'ada@example.com.dev' },
    { Id: SOURCE_BEN, Username: 'ben@example.com.dev' },
    { Id: SOURCE_CY, Username: 'cy@example.com.dev' },
    { Id: SOURCE_DEE, Username: 'dee@example.com.dev' },
  ],
  queues: [{ Id: SOURCE_QUEUE, DeveloperName: 'Support', takes: ['Case', 'Lead'] }],
};

const TARGET: FakeOrg = {
  sandbox: true,
  users: [
    // Two sandboxes of one production: the same user under the same Id.
    { Id: SOURCE_ADA, Username: 'ada@example.com.uat' },
    // Made in each sandbox apart: another Id, the same person by username.
    { Id: TARGET_BEN, Username: 'ben@example.com.uat' },
    // Held inactive under the same Id.
    { Id: SOURCE_CY, Username: 'cy@example.com.uat', IsActive: false },
    { Id: TARGET_DEE, Username: 'dee@example.com.uat', UserType: 'CsnOnly' },
    { Id: RUNNING_USER, Username: 'me@example.com.uat' },
  ],
  queues: [{ Id: TARGET_QUEUE, DeveloperName: 'Support', takes: ['Case'] }],
};

describe('OwnersInTarget', () => {
  it('keeps a user the target holds active under the same Id, without reading the source', async () => {
    const { owners, sourceAsked } = resolverOf(SOURCE, TARGET);
    await owners.learn([SOURCE_ADA]);
    expect(owners.owner('Account', SOURCE_ADA)).toEqual({ id: SOURCE_ADA, byUsername: false });
    expect(sourceAsked).toEqual([]);
  });

  it('finds a user by username, the source sandbox name taken off and the target one put on', async () => {
    const { owners } = resolverOf(SOURCE, TARGET);
    await owners.learn([SOURCE_BEN]);
    expect(owners.owner('Account', SOURCE_BEN)).toEqual({ id: TARGET_BEN, byUsername: true });
    expect(owners.user(SOURCE_BEN)).toEqual({ id: TARGET_BEN, how: 'username' });
  });

  it('says inactive of a user the target holds inactive, or not as a standard user', async () => {
    const { owners } = resolverOf(SOURCE, TARGET);
    await owners.learn([SOURCE_CY, SOURCE_DEE]);
    expect(owners.owner('Account', SOURCE_CY)).toEqual({ why: 'inactive' });
    expect(owners.owner('Account', SOURCE_DEE)).toEqual({ why: 'inactive' });
  });

  it('says notInTarget of a user the target holds neither by Id nor by username', async () => {
    const { owners } = resolverOf(SOURCE, { ...TARGET, users: [] });
    await owners.learn([SOURCE_BEN]);
    expect(owners.owner('Account', SOURCE_BEN)).toEqual({ why: 'notInTarget' });
  });

  it('keeps a queue of the same developer name only for an object it takes', async () => {
    const { owners } = resolverOf(SOURCE, TARGET);
    await owners.learn([SOURCE_QUEUE]);
    expect(owners.owner('Case', SOURCE_QUEUE)).toEqual({ id: TARGET_QUEUE, byUsername: false });
    expect(owners.owner('Lead', SOURCE_QUEUE)).toEqual({ why: 'queueMissing' });
  });

  it('says queueMissing of a queue the target holds under no such name', async () => {
    const { owners } = resolverOf(SOURCE, { ...TARGET, queues: [] });
    await owners.learn([SOURCE_QUEUE]);
    expect(owners.owner('Case', SOURCE_QUEUE)).toEqual({ why: 'queueMissing' });
  });

  it('reads each user and queue once a run, however many rows name it', async () => {
    const { owners, sourceAsked, targetAsked } = resolverOf(SOURCE, TARGET);
    await owners.learn([SOURCE_BEN, SOURCE_QUEUE]);
    const sent = owners.requests;
    await owners.learn([SOURCE_BEN, SOURCE_QUEUE, SOURCE_BEN.slice(0, 15)]);
    expect(owners.requests).toBe(sent);
    expect(sent).toBe(sourceAsked.length + targetAsked.length);
  });

  /** A resolver whose target answers the queues each takes only once `then` settles. */
  function slowQueues(then: () => Promise<void>) {
    const sourceAsked: string[] = [];
    const target = orgOf(TARGET, []);
    const owners = new OwnersInTarget({
      source: orgOf(SOURCE, sourceAsked),
      target: async (soql) => {
        if (soql.includes('FROM QueueSobject')) await then();
        return target(soql);
      },
      writesAs: async () => RUNNING_USER,
    });
    return { owners, sourceAsked };
  }

  it('gives one queue to two records learnt side by side, the second while the target still answers the first', async () => {
    let asked = (): void => {};
    let answer = (): void => {};
    const reached = new Promise<void>((resolve) => (asked = resolve));
    const answered = new Promise<void>((resolve) => (answer = resolve));
    const { owners, sourceAsked } = slowQueues(() => {
      asked();
      return answered;
    });
    const ownerOf = async () => {
      await owners.learn([SOURCE_QUEUE]);
      return owners.owner('Case', SOURCE_QUEUE);
    };

    const first = ownerOf();
    await reached;
    const second = ownerOf();
    // Every step the second can take without the target's answer.
    await new Promise((resolve) => setImmediate(resolve));
    answer();

    const queue = { id: TARGET_QUEUE, byUsername: false };
    expect(await Promise.all([first, second])).toEqual([queue, queue]);
    expect(sourceAsked).toHaveLength(1);
  });

  it('takes no queue for missing when the target refused the read of its queues, and asks again', async () => {
    let refusals = 1;
    const { owners } = slowQueues(async () => {
      if (refusals-- > 0) throw new Error('ECONNRESET');
    });

    await expect(owners.learn([SOURCE_QUEUE])).rejects.toThrow('ECONNRESET');
    expect(owners.owner('Case', SOURCE_QUEUE)).toBeUndefined();
    await owners.learn([SOURCE_QUEUE]);
    expect(owners.owner('Case', SOURCE_QUEUE)).toEqual({ id: TARGET_QUEUE, byUsername: false });
  });

  it('never cuts a username when the org will not say it is a sandbox', async () => {
    const { owners, targetAsked } = resolverOf({ ...SOURCE, sandbox: 'refused' }, TARGET);
    await owners.learn([SOURCE_BEN]);
    // Read as a production's username, `ben@example.com.dev` is kept whole:
    // the target holds no user under it, nor under it with `.uat` after.
    expect(owners.owner('Account', SOURCE_BEN)).toEqual({ why: 'notInTarget' });
    const byName = targetAsked.find((soql) => soql.includes('Username IN'));
    expect(byName).toContain("'ben@example.com.dev'");
    expect(byName).not.toContain("'ben@example.com'");
  });

  it('asks the target nothing by Id of users it was found to hold no record of, and finds them by username', async () => {
    const { owners, targetAsked } = resolverOf(SOURCE, TARGET);
    await owners.learn([SOURCE_BEN], { absentById: true });
    expect(owners.owner('Account', SOURCE_BEN)).toEqual({ id: TARGET_BEN, byUsername: true });
    expect(targetAsked.filter((soql) => soql.includes('FROM User WHERE Id IN'))).toEqual([]);
  });

  it('answers nothing of an id it never learnt', () => {
    const { owners } = resolverOf(SOURCE, TARGET);
    expect(owners.owner('Account', SOURCE_ADA)).toBeUndefined();
    expect(owners.user(SOURCE_ADA)).toBeUndefined();
  });
});

describe('ownersNamed', () => {
  const lookups = [
    { name: 'OwnerId', isReference: true, referenceTo: ['Group', 'User'] },
    { name: 'Approver__c', isReference: true, referenceTo: ['User'] },
    { name: 'AccountId', isReference: true, referenceTo: ['Account'] },
    { name: 'Name', isReference: false },
  ];

  it('names the owners, users and queues, and the users other lookups name', () => {
    const rows = [
      { OwnerId: SOURCE_ADA, Approver__c: SOURCE_BEN, AccountId: '001000000000001AAA' },
      { OwnerId: SOURCE_QUEUE, Approver__c: null },
    ];
    expect([...ownersNamed(rows, lookups)].sort()).toEqual(
      [SOURCE_ADA, SOURCE_BEN, SOURCE_QUEUE].sort(),
    );
  });

  it('names no owner of a field that is no lookup', () => {
    expect([...ownersNamed([{ Name: SOURCE_ADA }], lookups)]).toEqual([]);
  });

  it('leaves out an owner the user mapped: the mapping comes first', () => {
    const rows = [{ OwnerId: SOURCE_ADA, Approver__c: SOURCE_ADA }];
    expect([...ownersNamed(rows, lookups, { [SOURCE_ADA]: TARGET_BEN })]).toEqual([SOURCE_ADA]);
    expect([
      ...ownersNamed([{ OwnerId: SOURCE_ADA }], lookups, { [SOURCE_ADA]: TARGET_BEN }),
    ]).toEqual([]);
  });
});

describe('the count of whose the records went in as', () => {
  /** A run whose choice is `owners`, that read no owner. */
  const runOf = (owners: 'same' | 'me') => ({
    config: { owners, ownerMappings: {} },
    ownersRead: new OwnersRead(),
  });

  /** A run that read every row it set out to, but for what `over` says. */
  const readWhole = (over: Partial<Parameters<OwnersRead['end']>[0]> = {}) => ({
    config: { writtenBefore: { size: 0 } },
    errors: [],
    cutShort: { size: 0 },
    readByObject: new Map([['Case', 2]]),
    ...over,
  });

  it('names an owner mapped that owns none of the rows read, in whatever became of them', () => {
    const tally = emptyOwnersTally();
    countOwners(tally, [{ owner: 'kept' }]);
    const ownersRead = new OwnersRead();
    ownersRead.add([{ OwnerId: SOURCE_ADA }, { OwnerId: null }, {}]);
    ownersRead.add([{ OwnerId: SOURCE_BEN }]);
    const said = (ownerMappings: Record<string, string>) =>
      ownersReportOf({ config: { owners: 'me', ownerMappings }, ownersRead }, tally, false);
    const mappings = { [SOURCE_ADA]: TARGET_BEN, [SOURCE_CY]: TARGET_BEN };

    // A run still reading may meet it yet.
    expect(said(mappings)).not.toHaveProperty('mappedNotMet');
    ownersRead.end(readWhole());
    expect(said(mappings)?.mappedNotMet).toEqual([SOURCE_CY]);
    expect(said({ [SOURCE_ADA]: TARGET_BEN })).not.toHaveProperty('mappedNotMet');
  });

  it.each([
    [
      'takes up or retries another, which may have met it',
      { config: { writtenBefore: { size: 1 } } },
    ],
    ['takes up the journal of another', { store: { resumes: true } }],
    ['read an object in part', { cutShort: { size: 1 } }],
    [
      'could not read rows of an object',
      { errors: [{ objectApiName: 'Case', stage: 'query' as const }] },
    ],
    [
      'skipped an object before its read',
      { errors: [{ objectApiName: 'Asset', stage: 'scope' as const, skipped: true }] },
    ],
  ])('names none of a run that %s', (_case, over) => {
    const ownersRead = new OwnersRead();
    ownersRead.end(readWhole(over));
    expect(ownersRead.notMet({ [SOURCE_CY]: TARGET_BEN })).toEqual([]);
  });

  it('names it of a run that skipped an object it had read', () => {
    const ownersRead = new OwnersRead();
    ownersRead.end(
      readWhole({ errors: [{ objectApiName: 'Case', stage: 'scope', skipped: true }] }),
    );
    expect(ownersRead.notMet({ [SOURCE_CY]: TARGET_BEN })).toEqual([SOURCE_CY]);
  });

  it('counts each row by its owner, the reasons among those given to the user the run writes as', () => {
    const tally = emptyOwnersTally();
    countOwners(tally, [
      { owner: 'kept' },
      { owner: 'byUsername', userLookups: { kept: 1, leftEmpty: 0 } },
      { owner: 'toRunningUser' },
      { owner: 'notInTarget' },
      { owner: 'inactive' },
      { owner: 'queueMissing', userLookups: { kept: 0, leftEmpty: 2 } },
      {},
    ]);

    expect(ownersReportOf(runOf('same'), tally, true)).toEqual({
      choice: 'same',
      kept: 2,
      byUsername: 1,
      toRunningUser: 4,
      reasons: { notInTarget: 1, inactive: 1, queueMissing: 1 },
      userLookups: { kept: 1, leftEmpty: 2 },
    });
  });

  it('says nothing of a run that sent no owner, and no other lookups of a run that looked for none', () => {
    expect(ownersReportOf(runOf('me'), emptyOwnersTally(), false)).toBeUndefined();
    const tally = emptyOwnersTally();
    countOwners(tally, [{ owner: 'toRunningUser' }]);
    expect(ownersReportOf(runOf('me'), tally, false)).not.toHaveProperty('userLookups');
  });

  it('says under me the other lookups at a user the run left empty', () => {
    const tally = emptyOwnersTally();
    countOwners(tally, [{ owner: 'toRunningUser', userLookups: { kept: 0, leftEmpty: 1 } }, {}]);
    expect(ownersReportOf(runOf('me'), tally, false)).toMatchObject({
      choice: 'me',
      toRunningUser: 1,
      userLookups: { kept: 0, leftEmpty: 1 },
    });
  });
});
