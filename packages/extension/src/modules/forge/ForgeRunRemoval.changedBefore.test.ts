import { describe, expect, it, vi } from 'vitest';

import { MEMORY_ORG_USER, MemoryRemovalOrg } from '../../test/memoryRemovalOrg.js';
import { removeRunRecords, type RunRemovalOptions } from './ForgeRunRemoval.js';

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

/*
 * The records the platform makes with those of a run — the contact role of an
 * opportunity — which the run then gives what the source's held: the org names
 * the run as the last to have modified each, whoever had changed it before.
 */

const COLLEAGUE = '005000000000002AAA';
const PLATFORM = '005000000000009AAA';
const OPPORTUNITY = '006000000000001AAA';
const ROLE = '00K000000000001AAA';
const PLAN = [{ objectApiName: 'Opportunity', ids: [OPPORTUNITY] }];

const minutesAgo = (minutes: number): string =>
  new Date(Date.now() - minutes * 60_000).toISOString();

/** An opportunity a run made ten minutes ago, and the role the platform made with it, which the run wrote to a minute after. */
function target(): MemoryRemovalOrg {
  const org = new MemoryRemovalOrg({
    Opportunity: [
      { childSObject: 'OpportunityContactRole', field: 'OpportunityId', cascadeDelete: true },
    ],
  });
  org.add('Opportunity', { Id: OPPORTUNITY, LastModifiedById: MEMORY_ORG_USER }, minutesAgo(10));
  org.add(
    'OpportunityContactRole',
    {
      Id: ROLE,
      OpportunityId: OPPORTUNITY,
      CreatedById: MEMORY_ORG_USER,
      LastModifiedById: MEMORY_ORG_USER,
      LastModifiedDate: minutesAgo(9),
    },
    minutesAgo(10),
  );
  org.add('User', { Id: COLLEAGUE, UserType: 'Standard' }, minutesAgo(60));
  org.add('User', { Id: PLATFORM, UserType: 'AutomatedProcess' }, minutesAgo(60));
  return org;
}

/** Remove the run, which found the role changed by `by` before it wrote to it. */
const removed = (
  org: MemoryRemovalOrg,
  by: string,
  more: Partial<RunRemovalOptions> = {},
): ReturnType<typeof removeRunRecords> =>
  removeRunRecords(org, PLAN, {
    runStartedAt: new Date(Date.now() - 11 * 60_000),
    runEndedAt: new Date(Date.now() - 8 * 60_000),
    includeChanged: false,
    readWhoChanged: true,
    runUserId: MEMORY_ORG_USER,
    lastModified: [
      {
        objectApiName: 'OpportunityContactRole',
        records: 0,
        by: [],
        before: [{ id: ROLE, at: minutesAgo(9.5), by }],
      },
    ],
    ...more,
  });

describe('what the platform made with the records of a run, which the run wrote to in turn', () => {
  it('holds its opportunity where someone had changed it before the run did', async () => {
    const org = target();

    const outcome = await removed(org, COLLEAGUE);

    expect(outcome.objects).toEqual([
      expect.objectContaining({
        objectApiName: 'Opportunity',
        deleted: 0,
        keptDependents: 1,
        heldBy: ['OpportunityContactRole'],
      }),
    ]);
    expect(org.all('OpportunityContactRole')).toHaveLength(1);
  });

  it.each([
    ['the run had changed it itself', MEMORY_ORG_USER, {}],
    ['the platform had', PLATFORM, {}],
    ['what someone changed is asked for', COLLEAGUE, { includeChanged: true }],
  ])('goes with it where %s', async (_what, by, more) => {
    const org = target();

    const outcome = await removed(org, by, more);

    expect(outcome.objects[0]).toMatchObject({ deleted: 1, keptDependents: 0 });
    expect(org.all('OpportunityContactRole')).toHaveLength(0);
  });
});
