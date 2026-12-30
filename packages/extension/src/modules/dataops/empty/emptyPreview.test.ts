import { describe, expect, it } from 'vitest';
import { assetsOrg, EmptyFixtureOrg, salesOrg } from '../../../test/emptyFixtureOrg';
import { relatedContactsSpecs } from '../../../test/memoryEmptyOrg';
import { foretoldEmptyStatus } from './emptyForetold';
import { previewEmpty, type EmptyPreviewInput } from './emptyPreview';

const TOOLING = ['ApexClass'];

/** The dry run of `request` on a fresh sales org, or on `org`, and the org, for what it was sent. */
async function preview(
  request: EmptyPreviewInput['request'],
  extra: Partial<EmptyPreviewInput> = {},
  org: ReturnType<typeof salesOrg> = salesOrg(),
): Promise<{ result: Awaited<ReturnType<typeof previewEmpty>>; org: ReturnType<typeof salesOrg> }> {
  const result = await previewEmpty(
    { global: org.global(), tooling: TOOLING, request, deleteMode: 'recycle', ...extra },
    org,
  );
  return { result, org };
}

describe('previewEmpty, the whole org', () => {
  it('says the act and its size: every record it deletes, from how many objects', async () => {
    const { result } = await preview({ mode: 'org' });

    // The contact a portal user keeps stays, and is not in the size.
    expect(result.total).toEqual({ records: 49, objects: 22, uncounted: [] });
    expect(result.passes).toHaveLength(23);
  });

  it('leaves out, with why, every object it does not empty, an object with no recycle bin among them', async () => {
    const { result } = await preview({ mode: 'org' });

    expect(result.leftOut.find((out) => out.objectApiName === 'No_Bin__c')?.reason).toBe(
      'noRecycleBin',
    );
    expect(result.leftOut.find((out) => out.objectApiName === 'User')?.reason).toBe('setup');
    expect(result.leftOut).toHaveLength(18);
  });

  it('orders cases first, then accounts, and price books before products, and says the pairs no undo brings back', async () => {
    const { result } = await preview({ mode: 'org' });
    const names = result.passes.map((pass) => pass.objectApiName);

    expect(names.indexOf('Case')).toBeLessThan(names.indexOf('Account'));
    expect(names.indexOf('Pricebook2')).toBeLessThan(names.indexOf('Product2'));
    expect(result.undo).toBe(true);
    expect(result.undoLost.length).toBeGreaterThan(0);
  });

  it('describes the user whose lookup keeps a contact, to count the portal users it names', async () => {
    const { result, org } = await preview({ mode: 'org' });

    expect(org.described).toContain('User');
    expect(result.blockers).toEqual([
      {
        objectApiName: 'User',
        field: 'ContactId',
        parent: 'Contact',
        records: { records: 1 },
        keeps: { records: 1 },
      },
    ]);
  });

  it('reads the org and writes nothing: every statement it sends is a count, or reads the ids of what blocks keeps', async () => {
    const { org } = await preview({ mode: 'org' });

    expect(
      org.sent.every(
        ({ soql }) => soql.startsWith('SELECT COUNT() FROM ') || soql.startsWith('SELECT Id FROM '),
      ),
    ).toBe(true);
    expect(org.sent.map(({ soql }) => soql)).toContain(
      'SELECT Id FROM Contact WHERE Id IN (SELECT ContactId FROM User)',
    );
  });

  it('prices the passes against the org’s day and puts every deleted record in the recycle bin', async () => {
    const { result } = await preview(
      { mode: 'org' },
      { apiBudget: { max: 15_000, remaining: 14_000 }, dataStorageMB: 5 },
    );

    expect(result.cost.api.verdict).toBe('fits');
    expect(result.cost.binRecords).toBe(49);
    expect(result.cost.bin).toEqual({ documentedCapacity: 125, past: false });
    expect(result.cost.batches).toBeUndefined();
  });
});

describe('previewEmpty, deleting for good', () => {
  it('says no undo brings anything back, counts nothing an undo would lose, and puts nothing in the recycle bin', async () => {
    const { result } = await preview({ mode: 'org' }, { deleteMode: 'hard' });

    expect(result.undo).toBe(false);
    expect(result.undoLost).toEqual([]);
    expect(result.cost.binRecords).toBe(0);
    expect(result.cost.passes.every((pass) => pass.restCalls === 0)).toBe(true);
    expect(result.cost.bulkBatches).toBeGreaterThan(0);
  });

  it('leaves files out, asked for or not, as no job deletes one for good, and counts nothing of them', async () => {
    const { result, org } = await preview({ mode: 'org', files: true }, { deleteMode: 'hard' });

    expect(result.leftOut).toContainEqual({
      objectApiName: 'ContentDocument',
      reason: 'notForGood',
    });
    expect(result.passes.map((pass) => pass.objectApiName)).toContain('Attachment');
    expect(result.passes.map((pass) => pass.objectApiName)).not.toContain('ContentDocument');
    expect(org.sent.some(({ soql }) => soql.includes('FROM ContentDocument'))).toBe(false);
  });
});

describe('previewEmpty, objects picked', () => {
  it('describes what goes along as far as it goes, round after round, and counts it', async () => {
    // No case keeps an account: everything under them goes.
    const { result, org } = await preview(
      { mode: 'objects', objects: ['Account'] },
      {},
      salesOrg({ emptyObjects: ['Case'] }),
    );

    expect(org.described).toEqual(
      expect.arrayContaining(['Contact', 'Opportunity', 'Quote', 'QuoteLineItem']),
    );
    expect(
      result.along.find((object) => object.objectApiName === 'QuoteLineItem')?.records,
    ).toEqual({
      records: 1,
    });
    expect(result.affected).toContain('QuoteLineItem');
    expect(result.affected).toContain('Account');
  });

  it('names the cases whose lookups keep the account, and sets back to Draft none of the orders of an account they keep', async () => {
    const { result } = await preview({ mode: 'objects', objects: ['Account'] });

    expect(result.blockers.map((blocker) => `${blocker.objectApiName}.${blocker.field}`)).toEqual([
      'Case.AccountId',
      'Case.ContactId',
      'User.ContactId',
    ]);
    // The activated order is the first account's, which its case keeps: it stays as it is.
    expect(result.refusals).toEqual([]);
  });

  it('says how the run reads the activated orders going along, to set them back to Draft before the accounts go, those of an account what blocks keeps left out', async () => {
    const { result } = await preview({ mode: 'objects', objects: ['Account'] });
    const noCase = await preview(
      { mode: 'objects', objects: ['Account'] },
      {},
      salesOrg({ emptyObjects: ['Case'] }),
    );

    expect(result.toDraftAlong).toEqual([
      { objectApiName: 'Order', condition: "AccountId != null AND AccountId NOT IN ('A1', 'A2')" },
    ]);
    expect(noCase.result.toDraftAlong).toEqual([
      { objectApiName: 'Order', condition: 'AccountId != null' },
    ]);
  });

  it('sets back none along when the orders are emptied themselves: their own pass does', async () => {
    const { result } = await preview({ mode: 'objects', objects: ['Account', 'Order'] });

    expect(result.toDraftAlong).toEqual([]);
  });

  it('counts the records of the account and what goes with it in the act’s size', async () => {
    const { result } = await preview({ mode: 'objects', objects: ['Account'] });

    // 4 accounts, less the 2 their cases keep, with everything under them;
    // along: the person account's contact and its relation to it.
    expect(result.total).toEqual({ records: 4, objects: 3, uncounted: [] });
  });
});

describe('previewEmpty, the direct relations of contacts to their accounts', () => {
  const RELATIONS = 'AccountContactRelation';
  const sized = async (others: number, objects: string[]) => {
    const org = new EmptyFixtureOrg(relatedContactsSpecs(3, others));
    const { result } = await preview({ mode: 'objects', objects }, {}, org);
    return result;
  };

  it('leaves them out of the act’s size when no contact goes: all of them, or those among others that go', async () => {
    const every = await sized(0, [RELATIONS]);
    expect(every.total).toEqual({ records: 0, objects: 0, uncounted: [] });
    // Its pass still names them: the org holds them.
    expect(every.passes[0]).toMatchObject({ objectApiName: RELATIONS, records: { records: 3 } });
    expect(foretoldEmptyStatus(every)).toBe('failure');

    const some = await sized(2, [RELATIONS]);
    expect(some.total).toEqual({ records: 2, objects: 1, uncounted: [] });
    expect(foretoldEmptyStatus(some)).toBe('partial');
  });

  it('counts them when their contacts go, emptied or with their account', async () => {
    const withContacts = await sized(2, [RELATIONS, 'Contact']);
    expect(withContacts.total).toEqual({ records: 8, objects: 2, uncounted: [] });
    expect(foretoldEmptyStatus(withContacts)).toBe('success');

    const withAccounts = await sized(2, [RELATIONS, 'Account']);
    expect(withAccounts.total).toMatchObject({ records: 11, objects: 3 });
    expect(foretoldEmptyStatus(withAccounts)).toBe('success');
  });
});

describe('previewEmpty, objects with no creation date', () => {
  it('says which change stamp reads their records, prices every id its pass reads first, and counts nothing of one nothing dates', async () => {
    const org = new EmptyFixtureOrg([
      {
        name: 'Site__c',
        children: [{ childSObject: 'Badge__c', field: 'Site__c', cascadeDelete: true }],
        rows: [{ Id: 'S1' }],
      },
      {
        name: 'Badge__c',
        dates: ['SystemModstamp'],
        fields: [{ name: 'Site__c', referenceTo: ['Site__c'], relationshipName: 'Site__r' }],
        rows: [{ Id: 'B1', Site__c: 'S1' }, { Id: 'B2' }],
      },
      { name: 'Undated__c', dates: [], rows: [{ Id: 'U1' }] },
    ]);
    const { result } = await preview(
      { mode: 'objects', objects: ['Site__c', 'Badge__c', 'Undated__c'] },
      {},
      org,
    );

    expect(result.passes).toEqual([
      { objectApiName: 'Site__c', records: { records: 1 }, sent: { records: 1 } },
      {
        objectApiName: 'Badge__c',
        records: { records: 2 },
        sent: { records: 1 },
        datedBy: 'SystemModstamp',
      },
    ]);
    expect(result.cost.passes.map((pass) => pass.records)).toEqual([1, 2]);
    expect(result.leftOut).toEqual([{ objectApiName: 'Undated__c', reason: 'undated' }]);
    expect(org.sent.some(({ soql }) => soql.includes('Undated__c'))).toBe(false);
  });
});

describe('previewEmpty, what its counts cost the org', () => {
  it('prices every statement it sends: each lookup to a contact read first, and what blocks keeps of an account', async () => {
    const cases = [
      { org: assetsOrg(), objects: ['Contact'] },
      {
        org: salesOrg({
          extraRows: { Opportunity: [{ Id: 'O-WON', AccountId: 'A1', IsWon: true }] },
        }),
        objects: ['Account'],
      },
    ];
    for (const { org, objects } of cases) {
      const result = await previewEmpty(
        {
          global: org.global(),
          tooling: TOOLING,
          request: { mode: 'objects', objects },
          deleteMode: 'recycle',
        },
        org,
      );

      expect(result.statements).toBe(org.sent.length);
      expect(result.cost.requests?.reads).toBeGreaterThanOrEqual(
        org.sent.length + org.described.length,
      );
    }
  });

  it('says the task its contact takes along, and the size at least where routes to it were not read', async () => {
    const org = assetsOrg();
    const result = await previewEmpty(
      {
        global: org.global(),
        tooling: TOOLING,
        request: { mode: 'objects', objects: ['Contact'] },
        deleteMode: 'recycle',
      },
      org,
    );

    expect(result.along.find((along) => along.objectApiName === 'Task')?.records.records).toBe(1);
    expect(result.total.atLeast).toBe(true);
  });
});
