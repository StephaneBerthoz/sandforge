import { describe, it, expect } from 'vitest';
import type { SyncObjectResult } from '@sandforge/shared';

import { syncAuditObjects, syncAuditOutcome } from './syncAudit.js';

const result = (over: Partial<SyncObjectResult>): SyncObjectResult =>
  ({
    objectApiName: 'Account',
    operation: 'insert',
    success: 0,
    failed: 0,
    ...over,
  }) as SyncObjectResult;

describe('syncAuditObjects', () => {
  it('counts each object’s successes under its operation, and the deletions a delta carried', () => {
    expect(
      syncAuditObjects([
        result({ operation: 'insert', success: 3, failed: 1 }),
        result({
          objectApiName: 'Contact',
          operation: 'update',
          success: 2,
          delta: { deleted: 1, deleteFailed: 1 } as SyncObjectResult['delta'],
        }),
      ]),
    ).toEqual([
      { objectApiName: 'Account', created: 3, updated: 0, deleted: 0, failed: 1 },
      { objectApiName: 'Contact', created: 0, updated: 2, deleted: 1, failed: 1 },
    ]);
  });

  it('counts the records of an object a stop kept from being sent', () => {
    expect(
      syncAuditObjects([result({ operation: 'update', success: 6, failed: 1, notSent: 8 })]),
    ).toEqual([
      { objectApiName: 'Account', created: 0, updated: 6, deleted: 0, failed: 1, notSent: 8 },
    ]);
  });

  it('names the fields an object matched on fields found its records by, and no value', () => {
    const [counted] = syncAuditObjects([
      result({
        objectApiName: 'Product2',
        operation: 'upsert',
        success: 5,
        failed: 3,
        upsertSplit: { created: 1, updated: 4 },
        matchKey: {
          fields: ['ProductCode'],
          found: 4,
          notFound: 1,
          ambiguous: 1,
          repeated: 2,
          empty: 0,
          keptAsRead: [],
        },
      }),
    ]);

    expect(counted).toEqual({
      objectApiName: 'Product2',
      created: 1,
      updated: 4,
      deleted: 0,
      failed: 3,
      matchedOn: ['ProductCode'],
    });
  });

  it('splits an upsert as the org said, and counts apart what it said neither of', () => {
    expect(
      syncAuditObjects([
        result({ operation: 'upsert', success: 5, upsertSplit: { created: 2, updated: 1 } }),
      ]),
    ).toEqual([
      { objectApiName: 'Account', created: 2, updated: 1, deleted: 0, failed: 0, upserted: 2 },
    ]);
  });
});

describe('syncAuditOutcome', () => {
  const wrote = syncAuditObjects([result({ success: 1 })]);
  const nothing = syncAuditObjects([result({})]);

  it('is the run’s status, cancelled once a stopped run wrote, stopped when it had done nothing', () => {
    expect(syncAuditOutcome({ status: 'partial' }, wrote)).toBe('partial');
    expect(syncAuditOutcome({ status: 'partial', cancelled: true }, wrote)).toBe('cancelled');
    expect(syncAuditOutcome({ status: 'partial', cancelled: true }, nothing)).toBe('stopped');
  });
});
