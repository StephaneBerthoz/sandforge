import { describe, expect, it } from 'vitest';
import type { ForgeGraph, ForgeGraphNode } from '@sandforge/shared';
import {
  runSampleTermsOf,
  sampleBudgetPreviewOf,
  sampleBudgetTermsOf,
  sampleSourceBoundOf,
} from './sampleBudget.js';
import { runReadOf } from './sampleReader.js';

const MB = 1024 * 1024;

function node(objectApiName: string, recordCount: number): ForgeGraphNode {
  return {
    objectApiName,
    recordCount,
    fieldCount: 3,
    status: 'idle',
    progress: 0,
    included: true,
    piiFields: [],
    anonymizeFields: [],
    level: 0,
    successCount: 0,
    failureCount: 0,
    errors: [],
    createableFieldCount: 2,
    estimatedSizeMB: 0,
    estimatedApiCalls: 1,
    batchStrategy: 'auto',
  };
}

/**
 * A whole org: 4 000 accounts, 30 regions they name, 6 000 contacts that
 * cannot be written without their account, 8 000 cases that may name one, a
 * catalog of 20 products.
 */
function graph(): ForgeGraph {
  return {
    nodes: [
      node('Account', 4_000),
      node('Region__c', 30),
      node('Contact', 6_000),
      node('Product2', 20),
      node('BusinessHours', 2),
      node('Case', 8_000),
    ],
    edges: [
      {
        sourceObject: 'Region__c',
        targetObject: 'Account',
        relationshipName: 'Accounts',
        type: 'lookup',
      },
      {
        sourceObject: 'Account',
        targetObject: 'Contact',
        relationshipName: 'Contacts',
        type: 'lookup',
        required: true,
      },
      {
        sourceObject: 'Account',
        targetObject: 'Case',
        relationshipName: 'Cases',
        type: 'lookup',
      },
    ],
    totalRecords: 18_052,
    estimatedSizeMB: 20,
    estimatedDurationSeconds: 60,
  };
}

describe('sampleBudgetTermsOf', () => {
  it('lets a sample take 80 % of what the target has left past half a MB, as a fit does', () => {
    const terms = sampleBudgetTermsOf({ storage: { maxMB: 5, remainingMB: 4.5 } });

    expect(terms?.budget).toEqual({
      bytes: Math.floor(0.8 * 4 * MB),
      remainingMB: 4.5,
      maxMB: 5,
      share: 0.8,
      roundingMB: 0.5,
      limitedBy: 'storage',
    });
    expect(terms?.bytesLimit).toBe('storage');
    expect(terms?.roomBytes).toBe(Math.floor(0.8 * 4 * MB));
    expect(terms?.automationBytes).toBeUndefined();
  });

  it('holds it to the MB asked when fewer, the room of the target still its storage’s', () => {
    // The objects copied whole and the roots set aside are chosen against
    // the target's room: drawn against the MB asked, a smaller bound would
    // copy fewer objects whole, and its sample would not sit in the larger's.
    const terms = sampleBudgetTermsOf({ storage: { maxMB: 200, remainingMB: 150 }, withinMB: 3 });

    expect(terms?.budget).toMatchObject({ bytes: 3 * MB, withinMB: 3, limitedBy: 'within' });
    expect(terms?.bytesLimit).toBe('within');
    expect(terms?.roomBytes).toBe(Math.floor(0.8 * 149.5 * MB));
    // What the storage leaves the sample, the MB asked aside: past it, it holds a need.
    expect(terms?.storageBytes).toBe(Math.floor(0.8 * 149.5 * MB));
  });

  it('holds it to the MB asked alone when the target would not say its storage, and to nothing without them', () => {
    const unread = { unread: 'INSUFFICIENT_ACCESS: limits' };

    expect(sampleBudgetTermsOf({ storage: unread, withinMB: 2 })).toMatchObject({
      budget: { bytes: 2 * MB, withinMB: 2, limitedBy: 'within' },
      bytesLimit: 'within',
      roomBytes: 2 * MB,
    });
    expect(sampleBudgetTermsOf({ storage: unread, withinMB: 2 })?.storageBytes).toBeUndefined();
    expect(sampleBudgetTermsOf({ storage: unread })).toBeUndefined();
  });

  it('takes off, under each record of an object, what the automation that still runs creates under it', () => {
    const terms = sampleBudgetTermsOf({
      storage: { maxMB: 5, remainingMB: 4.5 },
      automation: [
        { objectApiName: 'Contact', bytes: 2048 },
        { objectApiName: 'Contact', bytes: 1024 },
        { objectApiName: 'Account', bytes: 8192 },
      ],
    });

    expect(terms?.automationBytes?.('Contact')).toBe(3072);
    expect(terms?.automationBytes?.('Account')).toBe(8192);
    expect(terms?.automationBytes?.('Case')).toBe(0);
  });

  // Drawn against the storage alone, a sample the target's requests could
  // not hold was offered, "every record fits" among them, and its gate then
  // refused it for the requests.
  it('holds the writes to the daily API requests a tenth of the day leaves, what was sent before and the read of the deliverability off, as the gate prices them', () => {
    const terms = sampleBudgetTermsOf({
      storage: { maxMB: 500, remainingMB: 400 },
      allowances: { requests: { max: 1_000, remaining: 134 }, sentBefore: 10 },
    });
    const requests = terms?.requests;

    // 134 left, 100 kept for the day, 10 sent before, 2 for the deliverability: 22.
    // Accounts and contacts go by REST, the standard duplicate rules watching
    // them, a call per 200 records, and the run reads the target 5 times an
    // object it writes (`WHOLE_ORG_TARGET_READS_PER_OBJECT`).
    expect(
      requests?.(
        new Map([
          ['Account', 2_000],
          ['Contact', 400],
        ]),
      ),
    ).toBeUndefined();
    expect(
      requests?.(
        new Map([
          ['Account', 2_200],
          ['Contact', 400],
        ]),
      ),
    ).toBe('targetRequests');
  });

  it('holds the jobs to the Bulk API batches a tenth of the day leaves', () => {
    const terms = sampleBudgetTermsOf({
      storage: { maxMB: 500, remainingMB: 400 },
      allowances: {
        requests: { max: 100_000, remaining: 90_000 },
        bulkBatches: { max: 100, remaining: 12 },
      },
    });

    // A job per 10 000 cases, a batch each: 2 left past the 10 kept.
    expect(terms?.requests?.(new Map([['Case', 20_000]]))).toBeUndefined();
    expect(terms?.requests?.(new Map([['Case', 25_000]]))).toBe('bulkBatches');
  });

  it('holds the writes to the requests of a target that would not say its storage, the MB asked holding the rest', () => {
    const terms = sampleBudgetTermsOf({
      storage: { unread: 'INSUFFICIENT_ACCESS: limits' },
      withinMB: 2,
      allowances: { requests: { max: 1_000, remaining: 112 } },
    });

    expect(terms?.requests?.(new Map([['Account', 400]]))).toBeUndefined();
    expect(
      terms?.requests?.(
        new Map([
          ['Account', 400],
          ['Contact', 400],
        ]),
      ),
    ).toBe('targetRequests');
  });

  // Cut to the standard rules' objects by REST, a sample was priced as the
  // gate, told which objects the target's rules watch, does not price it:
  // more requests and no batch of an object no rule watches.
  it('prices by Bulk API jobs, as its gate does, the objects the target says no duplicate rule watches', () => {
    const terms = sampleBudgetTermsOf({
      storage: { maxMB: 500, remainingMB: 400 },
      allowances: {
        requests: { max: 1_000, remaining: 135 },
        bulkBatches: { max: 100, remaining: 12 },
      },
    });
    const written = new Map([
      ['Account', 2_600],
      ['Contact', 2_600],
    ]);

    // 135 left, 100 kept for the day, 2 for the deliverability: 33. By REST,
    // 13 calls an object and 5 reads: 36. By jobs, a job an object: 34.
    expect(terms?.requests?.(written)).toBe('targetRequests');
    expect(terms?.requests?.(written, new Set())).toBe('targetRequests');
    expect(
      terms?.requests?.(
        new Map([
          ['Account', 2_600],
          ['Contact', 2_400],
        ]),
        new Set(),
      ),
    ).toBeUndefined();
    // Watched, the contacts go by REST again.
    expect(
      terms?.requests?.(
        new Map([
          ['Account', 2_600],
          ['Contact', 2_400],
        ]),
        new Set(['Contact']),
      ),
    ).toBe('targetRequests');
  });

  it('holds the jobs of the objects no duplicate rule watches to the Bulk API batches, which REST takes none of', () => {
    const terms = sampleBudgetTermsOf({
      storage: { maxMB: 500, remainingMB: 400 },
      allowances: {
        requests: { max: 100_000, remaining: 90_000 },
        bulkBatches: { max: 100, remaining: 10 },
      },
    });
    const written = new Map([['Account', 4_000]]);

    // A job of 4 000 accounts takes a batch, and none is left past the 10 kept.
    expect(terms?.requests?.(written)).toBeUndefined();
    expect(terms?.requests?.(written, new Set())).toBe('bulkBatches');
  });

  it('holds nothing to the allowances the target would not say', () => {
    expect(
      sampleBudgetTermsOf({ storage: { maxMB: 5, remainingMB: 4.5 } })?.requests,
    ).toBeUndefined();
    expect(
      sampleBudgetTermsOf({
        storage: { maxMB: 5, remainingMB: 4.5 },
        allowances: { requests: { unread: 'HTTP 500' }, bulkBatches: { unread: 'HTTP 500' } },
      })?.requests,
    ).toBeUndefined();
  });
});

describe('sampleSourceBoundOf', () => {
  const columns = ['Id', 'Name', 'ParentId', 'SystemModstamp'];
  const objects = [
    { objectApiName: 'Account', columns, sourceRows: 50_000 },
    { objectApiName: 'Contact', columns, sourceRows: 80_000 },
  ];
  /** What reading `rows` of each object of the plan sends the source, as the run reads it. */
  const reads = (accounts: number, contacts: number): number =>
    runReadOf({ objectApiName: 'Account', columns, sourceRows: 50_000, planRows: accounts })
      .requests +
    runReadOf({ objectApiName: 'Contact', columns, sourceRows: 80_000, planRows: contacts })
      .requests +
    // And what the gate counts of each object it writes besides its pages.
    2 * 3;

  // No producer gave this bound: a sample cut to the target alone could be
  // refused at its gate for the requests reading its records sends the source.
  it('holds the reads of the records the run writes to what the source has left, a tenth for the drawing and a tenth kept', () => {
    const left = Math.ceil(reads(4_000, 6_000) / 0.8);
    const bound = sampleSourceBoundOf({ left, objects });

    expect(
      bound(
        new Map([
          ['Account', 4_000],
          ['Contact', 6_000],
        ]),
      ),
    ).toBeUndefined();
    expect(
      bound(
        new Map([
          ['Account', 40_000],
          ['Contact', 60_000],
        ]),
      ),
    ).toBe('sourceRequests');
  });

  it('prices an object the run does not write at nothing', () => {
    const bound = sampleSourceBoundOf({ left: 10, objects });

    expect(bound(new Map([['Account', 0]]))).toBeUndefined();
    expect(bound(new Map())).toBeUndefined();
  });
});

describe('runSampleTermsOf', () => {
  const columns = ['Id', 'Name'];
  const terms = sampleBudgetTermsOf({
    storage: { maxMB: 500, remainingMB: 400 },
    allowances: { requests: { max: 1_000, remaining: 135 } },
  });
  if (!terms) throw new Error('no terms');
  // Two small tables, a page each by their cursor.
  const source = {
    left: 6,
    objects: [
      { objectApiName: 'Case', columns, sourceRows: 1_000 },
      { objectApiName: 'Solution', columns, sourceRows: 1_000 },
    ],
  };

  it('cuts to the target’s requests told the objects its duplicate rules watch, then to the source’s', () => {
    const run = runSampleTermsOf(terms, { restOnly: new Set(), source });

    // The target first, priced by jobs: 33 left.
    expect(
      runSampleTermsOf(terms, { restOnly: new Set() }).requests?.(
        new Map([
          ['Account', 2_600],
          ['Contact', 2_400],
        ]),
      ),
    ).toBeUndefined();
    expect(
      run.requests?.(
        new Map([
          ['Account', 2_600],
          ['Contact', 2_600],
        ]),
      ),
    ).toBe('targetRequests');
    // Then the source: 4 of its 6 for the records written, a page and 3
    // reads an object.
    expect(run.requests?.(new Map([['Case', 1_000]]))).toBeUndefined();
    expect(
      run.requests?.(
        new Map([
          ['Case', 1_000],
          ['Solution', 1_000],
        ]),
      ),
    ).toBe('sourceRequests');
  });

  it('keeps the terms as they are when neither org bounds the requests', () => {
    const storageOnly = sampleBudgetTermsOf({ storage: { maxMB: 500, remainingMB: 400 } });
    if (!storageOnly) throw new Error('no terms');

    expect(runSampleTermsOf(storageOnly, { restOnly: new Set() })).toBe(storageOnly);
    expect(
      runSampleTermsOf(storageOnly, { source }).requests?.(
        new Map([
          ['Case', 1_000],
          ['Solution', 1_000],
        ]),
      ),
    ).toBe('sourceRequests');
  });
});

describe('sampleBudgetPreviewOf', () => {
  const storage = { maxMB: 5, remainingMB: 4.5 };
  const source = { max: 100_000, remaining: 90_000 };

  it('says what every record takes against what the target has left, and what a sample may take', () => {
    const preview = sampleBudgetPreviewOf({ graph: graph(), options: undefined, storage, source });

    // 18 052 records of 2 KB: about 35 MB for 4.5 MB left.
    expect(preview.wholeOrg).toMatchObject({ verdict: 'exceeds', remainingMB: 4.5, maxMB: 5 });
    expect(preview.wholeOrg.estimateMB).toBeCloseTo((18_052 * 2048) / MB, 5);
    expect(preview.budget).toMatchObject({ bytes: Math.floor(0.8 * 4 * MB), limitedBy: 'storage' });
  });

  it('names the objects a sample copies whole of itself, and why, never those asked', () => {
    const preview = sampleBudgetPreviewOf({
      graph: graph(),
      options: { whole: ['Contact'] },
      storage,
      source,
    });

    expect(preview.whole).toEqual([
      { objectApiName: 'BusinessHours', why: 'referenceData' },
      { objectApiName: 'Product2', why: 'catalog' },
      { objectApiName: 'Region__c', why: 'smallParent' },
    ]);
  });

  it('prices drawing it at a count and the pages of every root spread over the org, a tenth of what the source has left past which it is refused', () => {
    const spread = sampleBudgetPreviewOf({ graph: graph(), options: {}, storage, source });

    // A count of each drawn object's roots; the pages of the ids of the
    // accounts' and the cases', 2 and 4. A contact cannot go without its
    // account: none is a root, and none is read.
    expect(spread.planReads.source).toMatchObject({
      verdict: 'fits',
      estimate: 1 + 2 + 1 + 1 + 4,
      remaining: 90_000,
    });
    expect(spread.planReads.seconds).toBe(9);

    const poor = sampleBudgetPreviewOf({
      graph: graph(),
      options: {},
      storage,
      source: { max: 100_000, remaining: 60 },
    });
    expect(poor.planReads.source.verdict).toBe('exceeds');
  });

  it('prices a draw of the most recent at the newest the budget holds, fewer pages than every root', () => {
    // 3.2 MB hold 3 276 roots of 1 KB: two pages of the 8 000 cases, not four.
    const recent = sampleBudgetPreviewOf({
      graph: graph(),
      options: { draw: 'recent' },
      storage,
      source,
    });

    expect(recent.planReads.source.estimate).toBe(1 + 2 + 1 + 1 + 2);
  });

  // Review priced a draw held to a window as one of every root, and said
  // nothing of the count of each object's roots of the source it sends besides.
  it('prices a window or a filter on the roots with a count more of each object it holds, and says it reads that at most', () => {
    const spread = sampleBudgetPreviewOf({ graph: graph(), options: {}, storage, source });
    const windowed = sampleBudgetPreviewOf({
      graph: graph(),
      options: { window: { field: 'CreatedDate', lastDays: 30 } },
      storage,
      source,
    });
    const filtered = sampleBudgetPreviewOf({
      graph: graph(),
      options: { rootWhere: { case: "Status = 'New'" } },
      storage,
      source,
    });
    const stratified = sampleBudgetPreviewOf({
      graph: graph(),
      options: { strata: ['Account.Type'] },
      storage,
      source,
    });

    // Accounts, contacts and cases counted again without the window; the
    // cases alone without their filter.
    expect(windowed.planReads.source.estimate).toBe(spread.planReads.source.estimate + 3);
    expect(windowed.planReads.atMost).toBe(true);
    expect(filtered.planReads.source.estimate).toBe(spread.planReads.source.estimate + 1);
    expect(filtered.planReads.atMost).toBe(true);
    // Strata keep every root in the draw: a count by value in place of one.
    expect(stratified.planReads).toEqual(spread.planReads);
  });

  it('says no budget when the target would not say its storage and no MB is asked, and the draw is not priced past what the source would not say', () => {
    const preview = sampleBudgetPreviewOf({
      graph: graph(),
      options: {},
      storage: { unread: 'INSUFFICIENT_ACCESS' },
      source: { unread: 'timed out' },
    });

    expect(preview).not.toHaveProperty('budget');
    expect(preview.wholeOrg.verdict).toBe('unread');
    expect(preview.planReads.source).toMatchObject({ verdict: 'unread', unread: 'timed out' });
  });

  it('leaves out of every record the objects the user left out', () => {
    const preview = sampleBudgetPreviewOf({
      graph: graph(),
      options: {},
      excludedObjects: ['Contact'],
      storage,
      source,
    });

    expect(preview.wholeOrg.estimateMB).toBeCloseTo((12_052 * 2048) / MB, 5);
  });
});
