import { describe, expect, it } from 'vitest';
import type { SeedObjectResult } from '@sandforge/shared';

import { seedAuditObjects } from './seedAudit.js';

const result = (
  objectApiName: string,
  recordsCreated: number,
  recordsFailed = 0,
): SeedObjectResult => ({
  objectApiName,
  recordsCreated,
  recordsFailed,
  createdIds: [],
  errors: [],
});

describe('seedAuditObjects', () => {
  it('counts what a seed created and had refused of each object, and nothing never sent when it reached its end', () => {
    expect(seedAuditObjects({ objectResults: [result('Account', 3, 1)] })).toEqual([
      { objectApiName: 'Account', created: 3, updated: 0, deleted: 0, failed: 1 },
    ]);
  });

  it('counts the records a stop kept from being sent, of the object it cut and of those it never reached', () => {
    expect(
      seedAuditObjects({
        objectResults: [result('Account', 20), result('Contact', 6)],
        notSent: [
          { objectApiName: 'Contact', recordCount: 4 },
          { objectApiName: 'Case', recordCount: 5 },
        ],
      }),
    ).toEqual([
      { objectApiName: 'Account', created: 20, updated: 0, deleted: 0, failed: 0 },
      { objectApiName: 'Contact', created: 6, updated: 0, deleted: 0, failed: 0, notSent: 4 },
      { objectApiName: 'Case', created: 0, updated: 0, deleted: 0, failed: 0, notSent: 5 },
    ]);
  });

  it('counts once what was never sent of an object the template gives twice', () => {
    expect(
      seedAuditObjects({
        objectResults: [result('Account', 5), result('Account', 1)],
        notSent: [{ objectApiName: 'Account', recordCount: 4 }],
      }).map(({ created, notSent }) => [created, notSent]),
    ).toEqual([
      [5, 4],
      [1, undefined],
    ]);
  });
});
