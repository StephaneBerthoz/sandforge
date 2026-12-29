/**
 * What a rewind limited to some objects says it sends the org, against what
 * it sends, when it deletes on their own the records of an object not picked:
 * an account and a price book picked, and the opportunities of both, which
 * the price book's delete would be refused for.
 *
 * Run for real on a checkpoint of a scratch org that holds files, one deal an
 * account, it was announced 121 requests and sent 122 for 400 opportunities,
 * 143 and 145 for 800, though its estimate kept three requests beside what it
 * named, for what no part of it counted. Those were:
 *
 * - two the read after the deletes sends for a checkpoint that holds files,
 *   whichever objects are picked: the files' links, and the org's objects.
 *   They were left out with the files, which the rewind does not write;
 * - two for each 200 opportunities, up to 800: the feed items and the files'
 *   links under them, first read with dates the org keeps of neither, refused
 *   and read again. The removal asks for none of those dates any more.
 *
 * The same read after the deletes finds again what the rewind left of those
 * opportunities, which was not counted either.
 *
 * The org is rebuilt from what the runs kept: the opportunity lists fourteen
 * relationships its removal reads, the account fifty-one, the price book six,
 * a deal holds a feed item and a product, and the org answers a read of a
 * file's links by the records they are of alone.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getJsforceConnection } from '../../core/connection/ConnectionHelper.js';
import { orgError, type MemoryChild } from '../../test/memoryRemovalOrg.js';
import {
  COLLEAGUE,
  PREVIEWED,
  SINCE,
  STAMP_FIELDS,
  T0,
  RewindTestOrg,
  account,
  book,
  clock,
  id,
  line,
  opportunity,
  removeTaken,
  request,
  resultOf,
  rewound,
  taken,
  writable,
  type Taken,
} from '../../test/rewindTestOrg.js';
import { paced } from '../../test/runnerPace.js';
import { previewCheckpoint } from './previewCheckpoint.js';

vi.mock('../../core/connection/ConnectionHelper.js', () => ({
  getJsforceConnection: vi.fn(),
}));

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

beforeEach(() => {
  clock.now = T0;
});

afterEach(() => {
  removeTaken();
  vi.mocked(getJsforceConnection).mockReset();
});

const FILE_LINK = 'ContentDocumentLink';

/** `count` objects made for the test that hang from `parent`, none of which holds a record. */
const emptiesOf = (parent: string, count: number): string[] =>
  Array.from({ length: count }, (_, n) => `${parent}Note${n}__c`);

const goesWith = (childSObject: string, field: string): MemoryChild => ({
  childSObject,
  field,
  cascadeDelete: true,
});

/** Fourteen relationships of an opportunity, three of them to records; and so on of the two others. */
const EMPTIES = {
  Opportunity: emptiesOf('Opportunity', 11),
  Account: emptiesOf('Account', 48),
  Pricebook2: emptiesOf('Pricebook2', 5),
};

const CHILDREN: Record<string, MemoryChild[]> = {
  Opportunity: [
    goesWith('OpportunityLineItem', 'OpportunityId'),
    goesWith(FILE_LINK, 'LinkedEntityId'),
    goesWith('FeedItem', 'ParentId'),
    ...EMPTIES.Opportunity.map((name) => goesWith(name, 'Parent__c')),
  ],
  Account: [
    goesWith('Opportunity', 'AccountId'),
    goesWith(FILE_LINK, 'LinkedEntityId'),
    goesWith('FeedItem', 'ParentId'),
    ...EMPTIES.Account.map((name) => goesWith(name, 'Parent__c')),
  ],
  Pricebook2: [
    { childSObject: 'Opportunity', field: 'Pricebook2Id', restrictedDelete: true },
    ...EMPTIES.Pricebook2.map((name) => goesWith(name, 'Parent__c')),
  ],
};

const FIELDS: Record<string, unknown[]> = {
  Account: [...STAMP_FIELDS, writable('Name')],
  Pricebook2: [...STAMP_FIELDS, writable('Name')],
  Opportunity: [
    ...STAMP_FIELDS,
    writable('Name'),
    writable('AccountId', 'reference', { referenceTo: ['Account'] }),
    writable('Pricebook2Id', 'reference', { referenceTo: ['Pricebook2'] }),
  ],
  OpportunityLineItem: [
    ...STAMP_FIELDS,
    writable('Quantity', 'double'),
    writable('OpportunityId', 'reference', { referenceTo: ['Opportunity'], updateable: false }),
  ],
  FeedItem: [
    ...STAMP_FIELDS,
    writable('Body'),
    writable('ParentId', 'reference', { referenceTo: ['Account', 'Opportunity'] }),
  ],
  ContentDocument: [
    ...STAMP_FIELDS,
    writable('Title', 'string', { createable: false }),
    writable('OwnerId', 'reference', { createable: false, referenceTo: ['User'] }),
    {
      name: 'LatestPublishedVersionId',
      label: 'Latest Published Version',
      type: 'reference',
      permissionable: false,
    },
    { name: 'ContentSize', label: 'Size', type: 'int', permissionable: false },
  ],
  ContentDocumentLink: [
    { name: 'Id', label: 'Id', type: 'id', permissionable: false },
    writable('LinkedEntityId', 'reference', { referenceTo: ['Account', 'Opportunity', 'User'] }),
    writable('ContentDocumentId', 'reference'),
    { name: 'IsDeleted', label: 'Deleted', type: 'boolean', permissionable: false },
    { name: 'SystemModstamp', label: 'System Modstamp', type: 'datetime', permissionable: false },
    writable('ShareType', 'picklist'),
    writable('Visibility', 'picklist'),
  ],
  ...Object.fromEntries(
    Object.values(EMPTIES)
      .flat()
      .map((name) => [name, [...STAMP_FIELDS, writable('Parent__c', 'reference')]]),
  ),
};

const KEY_PREFIXES: Record<string, string> = {
  Account: '001',
  Opportunity: '006',
  Pricebook2: '01s',
  ContentDocument: '069',
};

/** The org of the runs: a feed item and a file's link keep fewer dates than most, as there. */
class DealsOrg extends RewindTestOrg {
  /** Statements the org refused. */
  readonly refused: string[] = [];

  constructor() {
    super({ fields: FIELDS, children: CHILDREN });
    this.missingFields.set('FeedItem', new Set(['LastModifiedById']));
    this.missingFields.set(
      FILE_LINK,
      new Set(['CreatedDate', 'CreatedById', 'LastModifiedDate', 'LastModifiedById']),
    );
  }

  override async describeGlobal(): Promise<unknown> {
    const answer = (await super.describeGlobal()) as { sobjects: Array<{ name: string }> };
    return {
      sobjects: answer.sobjects.map((object) => ({
        ...object,
        ...(KEY_PREFIXES[object.name] ? { keyPrefix: KEY_PREFIXES[object.name] } : {}),
      })),
    };
  }

  protected override statementRefusal(objectApiName: string, soql: string): Error | undefined {
    if (objectApiName !== FILE_LINK || /\b(?:ContentDocumentId|LinkedEntityId)\s+IN\b/i.test(soql))
      return undefined;
    return orgError(
      'MALFORMED_QUERY',
      'Implementation restriction: ContentDocumentLink requires a filter by a single Id on ' +
        'ContentDocumentId or LinkedEntityId using the equals operator or multiple Id’s ' +
        'using the IN operator.',
    );
  }

  override async query(
    soql: string,
    options?: { scanAll?: boolean },
  ): ReturnType<RewindTestOrg['query']> {
    try {
      return await super.query(soql, options);
    } catch (err: unknown) {
      this.refused.push(soql);
      throw err;
    }
  }
}

/**
 * A price book and `deals` accounts made since the checkpoint, an opportunity
 * at that book under each; and `others` opportunities made since that neither
 * a new account nor the new book holds, which a rewind of accounts and price
 * books leaves.
 */
async function dealsMadeSince(deals: number, others = 0): Promise<Taken & { org: DealsOrg }> {
  const org = new DealsOrg();
  const t = await taken(
    (o) => {
      o.add('Account', { Id: account(1), Name: 'Held' });
      o.add('Pricebook2', { Id: book(1), Name: 'Held' });
    },
    org,
    ['Account', 'Opportunity', 'Pricebook2'],
  );
  clock.now = SINCE;
  org.add('Pricebook2', { Id: book(9), Name: 'Made since', LastModifiedById: COLLEAGUE });
  for (let n = 10; n < 10 + deals; n++) {
    org.add('Account', { Id: account(n), Name: `Since ${n}`, LastModifiedById: COLLEAGUE });
    org.add('Opportunity', {
      Id: opportunity(n),
      Name: `Since ${n}`,
      AccountId: account(n),
      Pricebook2Id: book(9),
      LastModifiedById: COLLEAGUE,
    });
    org.add('OpportunityLineItem', {
      Id: line(n),
      Quantity: 1,
      OpportunityId: opportunity(n),
      LastModifiedById: COLLEAGUE,
    });
    org.add('FeedItem', {
      Id: id('0D5', n),
      ParentId: opportunity(n),
      LastModifiedById: COLLEAGUE,
    });
  }
  for (let n = 50_000; n < 50_000 + others; n++) {
    org.add('Opportunity', {
      Id: opportunity(n),
      Name: `Since ${n}`,
      AccountId: account(1),
      Pricebook2Id: book(1),
      LastModifiedById: COLLEAGUE,
    });
  }
  return { ...t, org };
}

/** What the rewind of `objects` sent, against what its own preview announced. */
async function sentAndAnnounced(
  t: Taken,
  objects: string[] = ['Account', 'Pricebook2'],
): Promise<{ sent: number; announced: number }> {
  clock.now = PREVIEWED;
  const asked = { objects, acceptOutside: true };
  const preview = await previewCheckpoint(
    { org: t.org, store: t.store },
    { ...request(t), ...asked, reusesPreview: true },
  );
  if (!preview.previewed) throw new Error(preview.refusal.message);
  expect(preview.diff.files).toBeDefined();
  const result = resultOf(
    await rewound(t, preview.diff.previewId, {
      request: { ...asked, acceptNoUndo: true, reusesPreview: preview.diff },
    }),
  );
  expect(result.status).toBe('success');
  return { sent: result.apiRequests.used, announced: preview.estimate.apiRequests };
}

/** The one question the org cannot answer of a file's links: whether any exists, which each removal asks and counts. */
const asksWhetherAny = (soql: string): boolean => / != null LIMIT 1$/.test(soql);

describe('what a rewind of some objects sends to the others against its estimate, on a checkpoint that holds files', () => {
  it.each([1, 200, 400, 800, 2_000])(
    'announces no fewer requests than it sends, for %i of the opportunities not picked deleted on their own',
    async (deals) => {
      const t = await dealsMadeSince(deals);

      const { sent, announced } = await sentAndAnnounced(t);

      expect(announced, `sent ${sent}`).toBeGreaterThanOrEqual(sent);
      expect(t.org.refused.filter((soql) => !asksWhetherAny(soql))).toEqual([]);
    },
    paced(60_000),
  );

  it('announces what it sends of a deal, no request added for what it could not name', async () => {
    const { sent, announced } = await sentAndAnnounced(await dealsMadeSince(1));

    expect(announced).toBe(sent);
  });

  it.each([1, 4_500])(
    'counts what the read after its deletes finds of the %i opportunities made since that it leaves',
    async (others) => {
      const { sent, announced } = await sentAndAnnounced(await dealsMadeSince(1, others));

      expect(announced).toBe(sent);
    },
    paced(60_000),
  );

  it('counts what that read finds of the accounts, made since, of a rewind that leaves them', async () => {
    const { sent, announced } = await sentAndAnnounced(await dealsMadeSince(1), [
      'Opportunity',
      'Pricebook2',
    ]);

    expect(announced).toBe(sent);
  });
});
