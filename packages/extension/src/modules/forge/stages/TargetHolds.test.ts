import { describe, it, expect, vi } from 'vitest';
import {
  INACTIVE_OWNER_PERMISSION_SOQL,
  KNOWN_IDS_BOUND,
  idsTheTargetLacks,
  inactiveOwnersOf,
  mappedOwnersTheTargetRefuses,
  whatTheTargetHolds,
  writesInactiveOwners,
  writesInactiveOwnersOnce,
} from './TargetHolds.js';

const SOURCE_USER = '005000000000001AAA';
const TARGET_USER = '005000000000002AAA';
const QUEUE = '00G000000000001AAA';

/** A target that holds the ids given, and answers each statement from them. */
function targetHolding(...held: string[]) {
  return vi.fn(async (soql: string) =>
    held.filter((id) => soql.includes(`'${id}'`)).map((Id) => ({ Id })),
  );
}

describe('idsTheTargetLacks', () => {
  it('finds the owner a row names that the target holds no user of, and the one it holds', async () => {
    const query = targetHolding(TARGET_USER);
    const known = new Map<string, boolean>();

    const lacking = await idsTheTargetLacks({
      lookups: [{ name: 'OwnerId', referenceTo: ['User'] }],
      rows: [{ OwnerId: SOURCE_USER }, { OwnerId: TARGET_USER }],
      known,
      query,
    });

    expect([...lacking]).toEqual([SOURCE_USER]);
    expect(known.get(TARGET_USER)).toBe(true);
    expect(query).toHaveBeenCalledTimes(1);
    expect(query.mock.calls[0][0]).toMatch(/^SELECT Id FROM User WHERE Id IN \(/);
  });

  it('tells with them those the target holds, and none it could not be asked about', async () => {
    const answer = await whatTheTargetHolds({
      lookups: [
        { name: 'OwnerId', referenceTo: ['User'] },
        { name: 'QueueId', referenceTo: ['Group'] },
      ],
      rows: [{ OwnerId: SOURCE_USER }, { OwnerId: TARGET_USER, QueueId: QUEUE }],
      known: new Map(),
      query: async (soql) => {
        if (soql.includes('FROM Group')) throw new Error('INVALID_TYPE');
        return [{ Id: TARGET_USER }];
      },
    });

    expect([[...answer.held], [...answer.lacking]]).toEqual([[TARGET_USER], [SOURCE_USER]]);
  });

  it('asks each id once a run, of every object its lookup can name', async () => {
    const query = targetHolding(QUEUE);
    const known = new Map<string, boolean>();
    const question = {
      lookups: [{ name: 'OwnerId', referenceTo: ['Group', 'User'] }],
      rows: [{ OwnerId: QUEUE }, { OwnerId: SOURCE_USER }],
      known,
      query,
    };

    await idsTheTargetLacks(question);
    const again = await idsTheTargetLacks(question);

    expect([...again]).toEqual([SOURCE_USER]);
    expect(query.mock.calls.map(([soql]) => soql.split(' WHERE')[0])).toEqual([
      'SELECT Id FROM Group',
      'SELECT Id FROM User',
    ]);
  });

  it('never asks about a lookup at an object a clone creates, the record type, or an owner mapped to a target user', async () => {
    const query = targetHolding();

    const lacking = await idsTheTargetLacks({
      lookups: [
        { name: 'AccountId', referenceTo: ['Account'] },
        { name: 'RecordTypeId', referenceTo: ['RecordType'] },
        { name: 'OwnerId', referenceTo: ['User'] },
      ],
      rows: [
        {
          AccountId: '001000000000001AAA',
          RecordTypeId: '012000000000001AAA',
          OwnerId: SOURCE_USER,
        },
      ],
      ownerMappings: { [SOURCE_USER]: TARGET_USER },
      known: new Map(),
      query,
    });

    expect(lacking.size).toBe(0);
    expect(query).not.toHaveBeenCalled();
  });

  it("asks about a lookup at a managed package's object only while no node of the run writes it", async () => {
    const PARTY = 'a0V000000000001AAA';
    const question = {
      lookups: [{ name: 'Party__c', referenceTo: ['vlocity_cmt__Party__c'] }],
      rows: [{ Party__c: PARTY }],
      known: new Map<string, boolean>(),
    };

    // Left out of a clone by its namespace: the target is asked, and lacks it.
    const asked = targetHolding();
    expect([...(await idsTheTargetLacks({ ...question, query: asked }))]).toEqual([PARTY]);
    expect(asked).toHaveBeenCalledTimes(1);

    // A node of a clone of the whole org: a record the run writes, not asked about.
    const notAsked = targetHolding();
    const lacking = await idsTheTargetLacks({
      ...question,
      known: new Map<string, boolean>(),
      query: notAsked,
      neverCopied: (objectApiName) => objectApiName !== 'vlocity_cmt__Party__c',
      outsideTheRun: () => false,
    });
    expect([...lacking]).toEqual([]);
    expect(notAsked).not.toHaveBeenCalled();
  });

  it('carries an id the target could not be asked about, as before', async () => {
    const lacking = await idsTheTargetLacks({
      lookups: [{ name: 'OwnerId', referenceTo: ['User'] }],
      rows: [{ OwnerId: SOURCE_USER }],
      known: new Map(),
      query: vi.fn(async () => {
        throw new Error('INVALID_TYPE');
      }),
    });

    expect(lacking.size).toBe(0);
  });

  describe('a lookup at an object outside the run', () => {
    const HELD = '001000000000001AAA';
    const GONE = '001000000000002AAA';
    const WRITTEN = '001000000000003AAA';
    /** The run writes contacts and cases; accounts are outside it. */
    const outsideTheRun = (object: string): boolean => object !== 'Contact' && object !== 'Case';

    it('asks the target about the one object it names, and finds the id it lacks', async () => {
      const query = targetHolding(HELD);

      const lacking = await idsTheTargetLacks({
        lookups: [
          { name: 'AccountId', referenceTo: ['Account'] },
          { name: 'ReportsToId', referenceTo: ['Contact'] },
        ],
        rows: [
          { AccountId: HELD, ReportsToId: '003000000000001AAA' },
          { AccountId: GONE, ReportsToId: null },
        ],
        outsideTheRun,
        known: new Map(),
        query,
      });

      expect([...lacking]).toEqual([GONE]);
      expect(query.mock.calls.map(([soql]) => soql)).toEqual([
        `SELECT Id FROM Account WHERE Id IN ('${HELD}', '${GONE}')`,
      ]);
    });

    it('never asks about an id the run has a counterpart for', async () => {
      const query = targetHolding();

      const lacking = await idsTheTargetLacks({
        lookups: [
          { name: 'WhatId', referenceTo: ['Account', 'Opportunity'] },
          { name: 'AccountId', referenceTo: ['Account'] },
        ],
        rows: [{ WhatId: WRITTEN, AccountId: WRITTEN }],
        outsideTheRun,
        mapped: (id) => id === WRITTEN,
        known: new Map(),
        query,
      });

      expect(lacking.size).toBe(0);
      expect(query).not.toHaveBeenCalled();
    });

    it('asks, of a lookup that can name several objects, the one each id is of alone, and none the run writes', async () => {
      const OPPORTUNITY = '006000000000001AAA';
      const query = targetHolding(HELD);

      const lacking = await idsTheTargetLacks({
        lookups: [{ name: 'WhatId', referenceTo: ['Account', 'Asset', 'Case', 'Opportunity'] }],
        rows: [HELD, GONE, OPPORTUNITY, '500000000000001AAA'].map((WhatId) => ({ WhatId })),
        outsideTheRun,
        known: new Map(),
        query,
      });

      expect([...lacking]).toEqual([GONE, OPPORTUNITY]);
      expect(query.mock.calls.map(([soql]) => soql)).toEqual([
        `SELECT Id FROM Account WHERE Id IN ('${HELD}', '${GONE}')`,
        `SELECT Id FROM Opportunity WHERE Id IN ('${OPPORTUNITY}')`,
      ]);
    });

    it('asks, of a lookup that can name several objects, for the records the run left out of one it has read whole, and no other', async () => {
      const REFUSED = WRITTEN;
      const query = targetHolding(HELD);

      const lacking = await idsTheTargetLacks({
        lookups: [
          { name: 'WhatId', referenceTo: ['Account', 'Case'] },
          // At one object: it goes empty whatever the target holds.
          { name: 'AccountId', referenceTo: ['Account'] },
        ],
        rows: [HELD, GONE, REFUSED, '500000000000001AAA'].map((WhatId) => ({
          WhatId,
          AccountId: '001000000000009AAA',
        })),
        outsideTheRun: () => false,
        // The cases are still to be read.
        readOf: (object) => (object === 'Account' ? new Set([REFUSED]) : undefined),
        known: new Map(),
        query,
      });

      expect([...lacking]).toEqual([GONE]);
      expect(query.mock.calls.map(([soql]) => soql)).toEqual([
        `SELECT Id FROM Account WHERE Id IN ('${HELD}', '${GONE}')`,
      ]);
    });

    describe('that its first characters do not tell the object of', () => {
      const POLICY = 'a0P000000000001AAA';
      const CUSTOM = ['Claim__c', 'Policy__c', 'Region__c', 'Vehicle__c', 'Visit__c', 'Ward__c'];

      /** The objects asked of `POLICY`, named by a lookup at an account or any of `custom`. */
      async function askedOf(
        custom: string[],
        told: Partial<Parameters<typeof idsTheTargetLacks>[0]> = {},
      ) {
        const query = targetHolding();
        const lacking = await idsTheTargetLacks({
          lookups: [{ name: 'WhatId', referenceTo: ['Account', ...custom] }],
          rows: [{ WhatId: POLICY }, { WhatId: POLICY.replace('1AAA', '2AAA') }],
          outsideTheRun,
          known: new Map(),
          query,
          ...told,
        });
        return {
          lacking: lacking.size,
          objects: query.mock.calls.map(([soql]) => /FROM (\w+)/.exec(soql)?.[1]),
        };
      }

      it('asks the object whose describe gives them', async () => {
        const keyPrefixes = new Map([['Policy__c', 'a0P']]);

        expect(await askedOf(CUSTOM, { keyPrefixes })).toEqual({
          lacking: 2,
          objects: ['Policy__c'],
        });
      });

      it('asks the one the caller finds, once for the ids that begin alike', async () => {
        const objectOf = vi.fn(async () => 'Policy__c');

        expect(await askedOf(CUSTOM, { objectOf })).toEqual({ lacking: 2, objects: ['Policy__c'] });
        expect(objectOf.mock.calls).toEqual([[POLICY, CUSTOM]]);
      });

      it('asks each it may be of when they are few, and carries it as before when they are many', async () => {
        expect(await askedOf(CUSTOM.slice(0, 5))).toEqual({
          lacking: 2,
          objects: CUSTOM.slice(0, 5),
        });
        expect(await askedOf(CUSTOM)).toEqual({ lacking: 0, objects: [] });
      });

      it('carries it as before when it may be of an object the run writes', async () => {
        expect(
          await askedOf(CUSTOM.slice(0, 2), { outsideTheRun: (object) => object !== 'Claim__c' }),
        ).toEqual({ lacking: 0, objects: [] });
      });
    });

    it('takes the task an email names for one the target lacks when it cannot be asked, its case carried as before', async () => {
      const TASK = '00T000000000001AAA';
      const refusing = vi.fn(async (): Promise<Array<{ Id: string }>> => {
        throw new Error('QUERY_TIMEOUT');
      });
      const lookups = [
        { name: 'ParentId', referenceTo: ['Case'] },
        { name: 'ActivityId', referenceTo: ['Task'] },
      ];
      const asked = {
        lookups,
        rows: [{ ParentId: '500000000000001AAA', ActivityId: TASK }],
        outsideTheRun: () => true,
        query: refusing,
      };

      expect([
        ...(await idsTheTargetLacks({
          ...asked,
          objectApiName: 'EmailMessage',
          known: new Map(),
        })),
      ]).toEqual([TASK]);
      expect((await idsTheTargetLacks({ ...asked, known: new Map() })).size).toBe(0);
    });

    it('asks of a lookup that can name a user beside a record the run writes about the users alone', async () => {
      const USER_HELD = '005000000000001AAA';
      const USER_GONE = '005000000000002AAA';
      const query = targetHolding(USER_HELD);

      const lacking = await idsTheTargetLacks({
        lookups: [{ name: 'MemberId', referenceTo: ['Contact', 'User'] }],
        rows: [USER_HELD, USER_GONE, '003000000000001AAA'].map((MemberId) => ({ MemberId })),
        outsideTheRun,
        known: new Map(),
        query,
      });

      expect([...lacking]).toEqual([USER_GONE]);
      expect(query.mock.calls.map(([soql]) => soql)).toEqual([
        `SELECT Id FROM User WHERE Id IN ('${USER_HELD}', '${USER_GONE}')`,
      ]);
    });

    it('asks the ids two hundred a read', async () => {
      const ids = Array.from({ length: 201 }, (_, n) => `001${String(n).padStart(12, '0')}AAA`);
      const query = targetHolding();

      const lacking = await idsTheTargetLacks({
        lookups: [{ name: 'AccountId', referenceTo: ['Account'] }],
        rows: ids.map((AccountId) => ({ AccountId })),
        outsideTheRun,
        known: new Map(),
        query,
      });

      expect(lacking.size).toBe(201);
      expect(query.mock.calls.map(([soql]) => soql.split("', '").length)).toEqual([200, 1]);
    });

    it('keeps no more answers than its bound, and still says which ids of the rows the target lacks', async () => {
      const known = new Map<string, boolean>(
        Array.from({ length: KNOWN_IDS_BOUND }, (_, n) => [
          `a0K${String(n).padStart(15, '0')}`,
          true,
        ]),
      );

      const lacking = await idsTheTargetLacks({
        lookups: [{ name: 'AccountId', referenceTo: ['Account'] }],
        rows: [{ AccountId: HELD }, { AccountId: GONE }],
        outsideTheRun,
        known,
        query: targetHolding(HELD),
      });

      expect([...lacking]).toEqual([GONE]);
      expect(known.size).toBe(KNOWN_IDS_BOUND);
      expect(known.has(GONE)).toBe(false);
    });

    it('asks an object the target refused a read of no more in the run, and carries its ids', async () => {
      const refused = new Set<string>();
      const query = vi.fn(async (): Promise<Array<Record<string, unknown>>> => {
        throw new Error("INVALID_TYPE: sObject type 'Account' is not supported.");
      });
      const question = {
        lookups: [{ name: 'AccountId', referenceTo: ['Account'] }],
        outsideTheRun,
        known: new Map<string, boolean>(),
        refused,
        query,
      };

      const first = await idsTheTargetLacks({ ...question, rows: [{ AccountId: HELD }] });
      const second = await idsTheTargetLacks({ ...question, rows: [{ AccountId: GONE }] });

      expect([...first, ...second]).toEqual([]);
      expect([...refused]).toEqual(['Account']);
      expect(query).toHaveBeenCalledTimes(1);
    });
  });

  it('matches an 18-character id the row holds to the 15 the target answers with', async () => {
    const lacking = await idsTheTargetLacks({
      lookups: [{ name: 'OwnerId', referenceTo: ['User'] }],
      rows: [{ OwnerId: TARGET_USER }],
      known: new Map(),
      query: vi.fn(async () => [{ Id: TARGET_USER.slice(0, 15) }]),
    });

    expect(lacking.size).toBe(0);
  });
});

describe('the users the target holds inactive', () => {
  /*
   * A sandbox made from a production holds the production's users, its
   * inactive ones inactive: it refuses a record such a user owns, and every
   * record under it then fails for want of its parent.
   */
  const INACTIVE = '005000000000003AAA';

  /** A target that holds the users given, `active` saying of each whether it is. */
  function targetWithUsers(users: Record<string, boolean | undefined>, queues: string[] = []) {
    return vi.fn(async (soql: string): Promise<Array<Record<string, unknown>>> => {
      const ids = soql.includes(' FROM Group ') ? queues : Object.keys(users);
      return ids
        .filter((id) => soql.includes(`'${id}'`) || soql.includes(`'${id.slice(0, 15)}'`))
        .map((Id) =>
          soql.startsWith('SELECT Id, IsActive') && users[Id] !== undefined
            ? { Id, IsActive: users[Id] }
            : { Id },
        );
    });
  }

  it('asks a user with its IsActive and a queue without it, when told to', async () => {
    const query = targetWithUsers({ [INACTIVE]: false }, [QUEUE]);
    const inactive = new Set<string>();

    await idsTheTargetLacks({
      lookups: [{ name: 'OwnerId', referenceTo: ['Group', 'User'] }],
      rows: [{ OwnerId: QUEUE }, { OwnerId: INACTIVE }],
      known: new Map(),
      inactive,
      query,
    });

    expect(query.mock.calls.map(([soql]) => soql.split(' WHERE')[0])).toEqual([
      'SELECT Id FROM Group',
      'SELECT Id, IsActive FROM User',
    ]);
    expect(query.mock.calls[1][0]).toMatch(/^SELECT Id, IsActive FROM User WHERE Id IN \(/);
    expect(inactive.has(QUEUE)).toBe(false);
  });

  it('asks a user without its IsActive when not told to, as before', async () => {
    const query = targetWithUsers({ [INACTIVE]: false });

    await idsTheTargetLacks({
      lookups: [{ name: 'OwnerId', referenceTo: ['User'] }],
      rows: [{ OwnerId: INACTIVE }],
      known: new Map(),
      query,
    });

    expect(query.mock.calls[0][0]).toMatch(/^SELECT Id FROM User WHERE Id IN \(/);
  });

  it('finds a user inactive only when the target answers exactly false: a user held so is one it holds, not one it lacks', async () => {
    const query = targetWithUsers({
      [INACTIVE]: false,
      [TARGET_USER]: true,
      [SOURCE_USER]: undefined,
    });
    const known = new Map<string, boolean>();
    const inactive = new Set<string>();

    const lacking = await idsTheTargetLacks({
      lookups: [{ name: 'OwnerId', referenceTo: ['User'] }],
      rows: [{ OwnerId: INACTIVE }, { OwnerId: TARGET_USER }, { OwnerId: SOURCE_USER }],
      known,
      inactive,
      query,
    });

    expect(lacking.size).toBe(0);
    expect(known.get(INACTIVE)).toBe(true);
    expect(inactive.has(INACTIVE)).toBe(true);
    // An answer that says nothing of the field is an active user's.
    expect(inactive.has(SOURCE_USER)).toBe(false);
    expect(inactive.has(TARGET_USER)).toBe(false);
  });

  it('keeps the inactive user under the form the row carries it in, the target answering in another', async () => {
    const short = INACTIVE.slice(0, 15);
    const inactive = new Set<string>();

    await idsTheTargetLacks({
      lookups: [{ name: 'OwnerId', referenceTo: ['User'] }],
      rows: [{ OwnerId: short }],
      known: new Map(),
      inactive,
      query: vi.fn(async () => [{ Id: INACTIVE, IsActive: false }]),
    });

    expect(inactive.has(short)).toBe(true);
    expect(inactive.has(INACTIVE)).toBe(true);
  });

  it('says a user first met on another lookup inactive as an owner, without asking again', async () => {
    const query = targetWithUsers({ [INACTIVE]: false });
    const known = new Map<string, boolean>();
    const inactive = new Set<string>();

    await idsTheTargetLacks({
      lookups: [{ name: 'Approver__c', referenceTo: ['User'] }],
      rows: [{ Approver__c: INACTIVE }],
      known,
      inactive,
      query,
    });
    await idsTheTargetLacks({
      lookups: [{ name: 'OwnerId', referenceTo: ['User'] }],
      rows: [{ OwnerId: INACTIVE }],
      known,
      inactive,
      query,
    });

    expect(query).toHaveBeenCalledTimes(1);
    expect(inactiveOwnersOf([{ OwnerId: INACTIVE }], inactive)).toEqual(new Set([INACTIVE]));
  });

  it('keeps an inactive user when the answers it keeps are at their bound', async () => {
    const known = new Map<string, boolean>(
      Array.from({ length: KNOWN_IDS_BOUND }, (_, n) => [
        `a0K${String(n).padStart(15, '0')}`,
        true,
      ]),
    );
    const inactive = new Set<string>();

    await idsTheTargetLacks({
      lookups: [{ name: 'OwnerId', referenceTo: ['User'] }],
      rows: [{ OwnerId: INACTIVE }],
      known,
      inactive,
      query: targetWithUsers({ [INACTIVE]: false }),
    });

    expect(known.has(INACTIVE)).toBe(false);
    expect(inactive.has(INACTIVE)).toBe(true);
  });

  it('finds none inactive when the target refuses the read of its users, and asks it no more', async () => {
    const refused = new Set<string>();
    const inactive = new Set<string>();

    const lacking = await idsTheTargetLacks({
      lookups: [{ name: 'OwnerId', referenceTo: ['User'] }],
      rows: [{ OwnerId: INACTIVE }],
      known: new Map(),
      refused,
      inactive,
      query: vi.fn(async (): Promise<Array<Record<string, unknown>>> => {
        throw new Error('INSUFFICIENT_ACCESS');
      }),
    });

    expect(lacking.size).toBe(0);
    expect(inactive.size).toBe(0);
    expect([...refused]).toEqual(['User']);
  });

  describe('inactiveOwnersOf', () => {
    it('names the owners held inactive, never one mapped to a user of the target nor an active one', () => {
      const MAPPED = '005000000000004AAA';
      const owners = inactiveOwnersOf(
        [
          { OwnerId: INACTIVE },
          { OwnerId: MAPPED },
          { OwnerId: TARGET_USER },
          { OwnerId: null },
          { Name: 'no owner' },
          { OwnerId: INACTIVE },
        ],
        new Set([INACTIVE, MAPPED]),
        { [MAPPED]: TARGET_USER },
      );

      expect([...owners]).toEqual([INACTIVE]);
    });
  });

  describe('writesInactiveOwners', () => {
    it('reads Update Records with Inactive Owners of the user the run writes as', async () => {
      const query = vi.fn(async () => [{ PermissionsUpdateWithInactiveOwner: true }]);

      expect(await writesInactiveOwners(query)).toBe(true);
      expect(query).toHaveBeenCalledWith(INACTIVE_OWNER_PERMISSION_SOQL);
      expect(INACTIVE_OWNER_PERMISSION_SOQL).toBe(
        'SELECT PermissionsUpdateWithInactiveOwner FROM UserPermissionAccess',
      );
    });

    it('takes an org that will not say for one where the user may not', async () => {
      expect(
        await writesInactiveOwners(
          vi.fn(async () => [{ PermissionsUpdateWithInactiveOwner: false }]),
        ),
      ).toBe(false);
      expect(await writesInactiveOwners(vi.fn(async () => []))).toBe(false);
      expect(
        await writesInactiveOwners(
          vi.fn(async (): Promise<Array<Record<string, unknown>>> => {
            // The org's setting off, as an org has it by default: the field
            // is not there to read.
            throw new Error(
              "INVALID_FIELD: No such column 'PermissionsUpdateWithInactiveOwner' on entity 'UserPermissionAccess'",
            );
          }),
        ),
      ).toBe(false);
    });

    it('asks once, however many times it is answered', async () => {
      const query = vi.fn(async () => [{ PermissionsUpdateWithInactiveOwner: true }]);
      const writes = writesInactiveOwnersOnce(query);

      expect(query).not.toHaveBeenCalled();
      expect(await writes()).toBe(true);
      expect(await writes()).toBe(true);
      expect(query).toHaveBeenCalledTimes(1);
    });
  });
});

describe('mappedOwnersTheTargetRefuses', () => {
  const INACTIVE = '005000000000003AAA';
  const OTHER_SOURCE = '005000000000005AAA';
  const UNKNOWN = '005000000000009AAA';

  /** A target holding `users`: each with its name and whether it is active. */
  function targetWithNamedUsers(users: Record<string, { name?: string; active?: boolean }>) {
    return vi.fn(async (soql: string): Promise<Array<Record<string, unknown>>> =>
      Object.entries(users)
        .filter(([id]) => soql.includes(`'${id}'`) || soql.includes(`'${id.slice(0, 15)}'`))
        .map(([Id, { name, active }]) => ({
          Id,
          ...(name !== undefined ? { Name: name } : {}),
          ...(active !== undefined ? { IsActive: active } : {}),
        })),
    );
  }

  it('names each user a mapping gives that the target holds inactive, with the source owners mapped to it', async () => {
    const query = targetWithNamedUsers({
      [INACTIVE]: { name: 'Former Admin', active: false },
      [TARGET_USER]: { name: 'Current Admin', active: true },
    });

    const refused = await mappedOwnersTheTargetRefuses(
      {
        [SOURCE_USER]: INACTIVE.slice(0, 15),
        [OTHER_SOURCE]: INACTIVE.slice(0, 15),
        '005000000000006AAA': TARGET_USER,
      },
      query,
    );

    expect(refused).toEqual({
      inactive: [
        {
          user: INACTIVE.slice(0, 15),
          name: 'Former Admin',
          sources: [SOURCE_USER, OTHER_SOURCE],
        },
      ],
      unknown: [],
    });
    expect(query).toHaveBeenCalledTimes(1);
    expect(query.mock.calls[0][0]).toMatch(/^SELECT Id, Name, IsActive FROM User WHERE Id IN \(/);
  });

  it('names each user a mapping gives that the target holds no user of, in the same statement', async () => {
    // A template made for another org maps its owners to that org's users:
    // carried, every record they own was refused INVALID_CROSS_REFERENCE_KEY.
    const query = targetWithNamedUsers({
      [INACTIVE]: { name: 'Former Admin', active: false },
      [TARGET_USER]: { name: 'Current Admin', active: true },
    });

    const refused = await mappedOwnersTheTargetRefuses(
      {
        [SOURCE_USER]: UNKNOWN,
        [OTHER_SOURCE]: UNKNOWN.slice(0, 15),
        '005000000000006AAA': INACTIVE,
        '005000000000007AAA': TARGET_USER,
      },
      query,
    );

    expect(refused.unknown).toEqual([{ user: UNKNOWN, sources: [SOURCE_USER, OTHER_SOURCE] }]);
    expect(refused.inactive).toEqual([
      { user: INACTIVE, name: 'Former Admin', sources: ['005000000000006AAA'] },
    ]);
    expect(query).toHaveBeenCalledTimes(1);
  });

  it('says no queue unknown: a statement of users says nothing of one', async () => {
    const query = targetWithNamedUsers({ [TARGET_USER]: { name: 'Current Admin', active: true } });

    expect(
      await mappedOwnersTheTargetRefuses(
        { [SOURCE_USER]: QUEUE, [OTHER_SOURCE]: TARGET_USER },
        query,
      ),
    ).toEqual({ inactive: [], unknown: [] });
  });

  it('asks nothing of a run that maps no owner, and finds none refused', async () => {
    const query = targetWithNamedUsers({});

    expect(await mappedOwnersTheTargetRefuses({}, query)).toEqual({ inactive: [], unknown: [] });
    expect(query).not.toHaveBeenCalled();
  });

  it('finds none inactive in an answer that says nothing of the field', async () => {
    const query = targetWithNamedUsers({ [INACTIVE]: { name: 'Former Admin' } });

    expect(await mappedOwnersTheTargetRefuses({ [SOURCE_USER]: INACTIVE }, query)).toEqual({
      inactive: [],
      unknown: [],
    });
  });

  it('finds none refused when the target refuses the read: the rows then go mapped', async () => {
    const query = vi.fn(async (): Promise<Array<Record<string, unknown>>> => {
      throw new Error('INSUFFICIENT_ACCESS');
    });

    expect(
      await mappedOwnersTheTargetRefuses(
        { [SOURCE_USER]: INACTIVE, [OTHER_SOURCE]: UNKNOWN },
        query,
      ),
    ).toEqual({ inactive: [], unknown: [] });
  });
});
