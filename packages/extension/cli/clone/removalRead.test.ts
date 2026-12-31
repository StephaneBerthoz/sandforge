import { describe, expect, it } from 'vitest';
import type { RunRemovalOutcome } from '../../src/modules/forge/ForgeRunRemoval.js';
import { MEMORY_ORG_USER, MemoryRemovalOrg } from '../../src/test/memoryRemovalOrg.js';
import { goesByRemovalRead, readRemoval, type PartsTaken } from './removalRead.js';

const id = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;
const key = (of: string): string => of.slice(0, 15);
const ACCOUNT = id('001', 1);
const [HELD, FREE] = [id('003', 1), id('003', 2)];
const LINE = id('802', 1);
const WROTE_AT = '2026-11-20T10:00:01.000Z';
const span = {
  runStartedAt: new Date('2026-11-20T10:00:00.000Z'),
  runEndedAt: new Date('2026-11-20T10:00:05.000Z'),
};

const plan = (objectApiName: string, ...ids: string[]) => ({ objectApiName, ids });
/** The part removed wrote the contacts; the other one, which an earlier removal left, the account. */
const TAKEN: PartsTaken = {
  first: { plan: [plan('Contact', HELD, FREE)], span },
  withParts: [{ taken: { plan: [plan('Account', ACCOUNT)], span } }],
  alongside: [],
};

describe('goesByRemovalRead', () => {
  const goes = (outcome: Partial<RunRemovalOutcome>) => {
    const takes = goesByRemovalRead(TAKEN, [plan('Contact', HELD, FREE)], outcome);
    return [HELD, FREE, ACCOUNT, LINE].filter((each) => takes(key(each)));
  };

  it('names the records of the part, and those it takes up of the others, but for those it would keep, found nowhere or could not read', () => {
    expect(goes({})).toEqual([HELD, FREE, ACCOUNT]);
    expect(goes({ previewKept: new Set([key(HELD), key(ACCOUNT)]) })).toEqual([FREE]);
    expect(goes({ previewUnseen: new Set([key(ACCOUNT)]) })).toEqual([HELD, FREE]);
    expect(goes({ undeletable: [{ objectApiName: 'Account', records: 1 }] })).toEqual([HELD, FREE]);
  });

  it('names what of another part goes along with one of its own', () => {
    expect(goes({ otherPartsTook: [[], [key(LINE)]] })).toEqual([HELD, FREE, ACCOUNT, LINE]);
  });
});

describe('readRemoval', () => {
  it('reads what the removal would take of both parts, and deletes nothing', async () => {
    const org = new MemoryRemovalOrg(
      { Account: [{ childSObject: 'Contact', field: 'AccountId', cascadeDelete: true }] },
      { now: () => Date.parse('2026-11-20T11:00:00.000Z') },
    );
    const dates = {
      CreatedDate: WROTE_AT,
      LastModifiedDate: WROTE_AT,
      CreatedById: MEMORY_ORG_USER,
      LastModifiedById: MEMORY_ORG_USER,
    };
    org.add('Account', { Id: ACCOUNT, ...dates });
    org.add('Contact', { Id: HELD, AccountId: ACCOUNT, ...dates });
    org.add('Contact', {
      Id: FREE,
      AccountId: ACCOUNT,
      ...dates,
      LastModifiedDate: '2026-11-20T10:30:00.000Z',
    });

    const outcome = await readRemoval(org, { taken: TAKEN, includeChanged: false });

    expect(outcome.preview?.objects.map((o) => [o.objectApiName, o.toDelete, o.planned])).toEqual([
      ['Contact', 1, 2],
      ['Account', 0, 1],
    ]);
    const takes = goesByRemovalRead(TAKEN, TAKEN.first.plan, outcome);
    expect([HELD, FREE, ACCOUNT].filter((each) => takes(key(each)))).toEqual([HELD]);
    expect(org.all('Contact')).toHaveLength(2);
  });
});
