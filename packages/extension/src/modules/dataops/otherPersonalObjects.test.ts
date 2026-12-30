import { describe, expect, it, vi } from 'vitest';

import { PIIDetector } from '../../core/precheck/PIIDetector.js';
import { DESCRIBED_AT_MOST, otherPersonalObjects } from './otherPersonalObjects.js';

/** An org of `names`, each with one field of `type`. */
function org(names: readonly string[], type: (name: string) => string = () => 'textarea') {
  let atOnce = 0;
  let most = 0;
  return {
    mostAtOnce: () => most,
    describeGlobal: vi.fn(async () => ({
      sobjects: names.map((name) => ({
        name,
        queryable: true,
        updateable: true,
        layoutable: name !== 'FeedItem' && name !== 'ApexClass',
      })),
    })),
    describe: vi.fn(async (name: string) => {
      most = Math.max(most, ++atOnce);
      await Promise.resolve();
      atOnce--;
      return {
        name,
        label: name,
        fields: [
          { name: 'Notes__c', label: 'Notes', type: type(name), updateable: true, nillable: true },
        ],
      };
    }),
  };
}

const figuresOf = (counts: Record<string, number>) => ({
  figures: async () => new Map(Object.entries(counts)),
});

describe('otherPersonalObjects', () => {
  it('describes the largest alone, a few at once, and counts the others', async () => {
    const names = Array.from({ length: DESCRIBED_AT_MOST + 4 }, (_, index) => `Obj${index}__c`);
    const conn = org(names);
    const found = await otherPersonalObjects(
      conn,
      new PIIDetector(),
      [],
      figuresOf(Object.fromEntries(names.map((name, index) => [name, 1000 - index]))),
    );
    expect(found.otherObjects?.[0]).toEqual({ objectApiName: 'Obj0__c', records: 1000 });
    expect(found.otherObjects).toHaveLength(DESCRIBED_AT_MOST);
    expect(found.otherObjectsNotRead).toBe(4);
    expect(conn.describe).toHaveBeenCalledTimes(DESCRIBED_AT_MOST);
    expect(conn.mostAtOnce()).toBeLessThanOrEqual(5);
  });

  it('leaves out what the run masks, whatever the case, what holds nothing and what no masking covers', async () => {
    const conn = org(['Task', 'Rate__c', 'Empty__c', 'FeedItem', 'ApexClass'], (name) =>
      name === 'Rate__c' ? 'double' : 'textarea',
    );
    expect(
      await otherPersonalObjects(
        conn,
        new PIIDetector(),
        ['task'],
        figuresOf({ Task: 9, Rate__c: 8, FeedItem: 7, ApexClass: 6 }),
      ),
    ).toEqual({ otherObjects: [{ objectApiName: 'FeedItem', records: 7 }] });
  });

  it('names one whose text of one line may name the contact its record is tied to, and no other for such a text', async () => {
    const conn = org(['Visit__c', 'Room__c']);
    conn.describe.mockImplementation(async (name) => ({
      name,
      label: name,
      fields: [
        { name: 'Name', label: 'Name', type: 'string', updateable: true, nillable: true },
        {
          ...{ name: 'Of__c', label: 'Of', type: 'reference', updateable: true, nillable: true },
          referenceTo: name === 'Visit__c' ? ['Contact'] : ['Building__c', 'User'],
        },
      ],
    }));
    expect(
      await otherPersonalObjects(
        conn,
        new PIIDetector(),
        [],
        figuresOf({ Visit__c: 9, Room__c: 8 }),
      ),
    ).toEqual({ otherObjects: [{ objectApiName: 'Visit__c', records: 9 }] });
  });

  describe('of an object tied to an account by its lookup, with a text of one line', () => {
    const tiedToAnAccount = (account: () => Array<{ name: string; type: string }>) => {
      const conn = org(['Visit__c', 'Site__c']);
      conn.describe.mockImplementation(async (name) => ({
        name,
        label: name,
        fields:
          name === 'Account'
            ? account().map((field) => ({
                ...field,
                label: field.name,
                updateable: false,
                nillable: false,
              }))
            : [
                { name: 'Name', label: 'Name', type: 'string', updateable: true, nillable: true },
                {
                  name: 'Of__c',
                  label: 'Of',
                  type: 'reference',
                  updateable: true,
                  nillable: true,
                  referenceTo: ['Account'],
                },
              ],
      }));
      return conn;
    };
    const found = (conn: ReturnType<typeof org>) =>
      otherPersonalObjects(
        conn,
        new PIIDetector(),
        ['Account'],
        figuresOf({ Visit__c: 9, Site__c: 8 }),
      );

    it('names it in an org of person accounts, whom it may name, and asks for them once', async () => {
      const conn = tiedToAnAccount(() => [
        { name: 'Id', type: 'id' },
        { name: 'IsPersonAccount', type: 'boolean' },
      ]);
      expect(await found(conn)).toEqual({
        otherObjects: [
          { objectApiName: 'Visit__c', records: 9 },
          { objectApiName: 'Site__c', records: 8 },
        ],
      });
      expect(conn.describe.mock.calls.filter(([name]) => name === 'Account')).toHaveLength(1);
    });

    it('leaves it out in an org whose accounts are companies alone', async () => {
      expect(await found(tiedToAnAccount(() => [{ name: 'Id', type: 'id' }]))).toEqual({});
    });

    it('counts it among those not looked at when the org would not say which', async () => {
      const refused = tiedToAnAccount(() => {
        throw new Error('INSUFFICIENT_ACCESS');
      });
      expect(await found(refused)).toEqual({ otherObjectsNotRead: 2 });
      expect(await found(tiedToAnAccount(() => []))).toEqual({ otherObjectsNotRead: 2 });
    });
  });

  it('counts the users by themselves, and names none of what sets up the org', async () => {
    const conn = org(['User', 'Organization', 'Group', 'EmailTemplate', 'Invoice__c']);
    expect(
      await otherPersonalObjects(
        conn,
        new PIIDetector(),
        [],
        figuresOf({ User: 37, Organization: 1, Group: 12, EmailTemplate: 40, Invoice__c: 2 }),
      ),
    ).toEqual({ otherObjects: [{ objectApiName: 'Invoice__c', records: 2 }], users: 37 });
    // Not one of the describes it may make goes to an object no masking writes.
    expect(conn.describe.mock.calls.flat()).toEqual(['Invoice__c']);
  });

  it('counts one the org would not describe among those not looked at', async () => {
    const conn = org(['Invoice__c', 'Secret__c']);
    const answer = conn.describe.getMockImplementation()!;
    conn.describe.mockImplementation(async (name) => {
      if (name === 'Secret__c') throw new Error('INVALID_TYPE');
      return answer(name);
    });
    expect(
      await otherPersonalObjects(
        conn,
        new PIIDetector(),
        [],
        figuresOf({ Invoice__c: 2, Secret__c: 1 }),
      ),
    ).toEqual({
      otherObjects: [{ objectApiName: 'Invoice__c', records: 2 }],
      otherObjectsNotRead: 1,
    });
  });

  it('says a refusal of the org, and looks no further', async () => {
    const conn = org(['Invoice__c']);
    expect(
      await otherPersonalObjects(conn, new PIIDetector(), [], {
        figures: async () => {
          throw new Error('REQUEST_LIMIT_EXCEEDED');
        },
      }),
    ).toEqual({ otherObjectsUnread: 'REQUEST_LIMIT_EXCEEDED' });
    expect(
      await otherPersonalObjects(conn, new PIIDetector(), [], { figures: async () => undefined }),
    ).toEqual({ otherObjectsUnread: 'NO_FIGURES' });
    expect(conn.describe).not.toHaveBeenCalled();
  });
});
