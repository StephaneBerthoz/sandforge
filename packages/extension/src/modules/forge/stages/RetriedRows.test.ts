import { describe, it, expect, vi } from 'vitest';

import type { PendingFkUpdate } from './BatchWriter.js';
import type { ExecutionObjectError } from '../ForgeExecutor.js';
import {
  heldInTheTarget,
  lookupsStillEmpty,
  lookupsToFillInNote,
  sayLookupsOfARunGone,
} from './RetriedRows.js';

const target = (n: number): string => `003TGT${String(n).padStart(9, '0')}AAA`;

/** A target holding `rows`, by id. */
function org(rows: Record<string, Record<string, unknown>>, failsFrom = Infinity) {
  let calls = 0;
  const queryRecords = vi.fn(async (_org: string, soql: string) => {
    if (++calls >= failsFrom) throw new Error('UNABLE_TO_LOCK_ROW: not now');
    return [...soql.matchAll(/'([^']+)'/g)].flatMap(([, id]) =>
      rows[id] ? [{ Id: id, ...rows[id] }] : [],
    );
  });
  return { queryRecords, targetOrgId: 'tgt' };
}

const lookup = (n: number, over: Partial<PendingFkUpdate> = {}): PendingFkUpdate => ({
  objectApiName: 'Contact',
  newId: target(n),
  sourceId: `source-${String(n)}`,
  fieldName: 'ReportsToId',
  sourceRefId: 'written',
  ...over,
});

describe('what the target holds of the rows of a run retried', () => {
  it('reads each record once, two hundred a call', async () => {
    const ids = Array.from({ length: 401 }, (_, i) => target(i));
    const asked = org({ [target(3)]: { Status: 'Draft' } });

    const { held, unread } = await heldInTheTarget(
      asked,
      'Order',
      [...ids, target(3).slice(0, 15)],
      ['Status'],
    );

    expect(asked.queryRecords).toHaveBeenCalledTimes(3);
    expect(asked.queryRecords.mock.calls[0]?.[1]).toMatch(/^SELECT Id, Status FROM Order WHERE Id/);
    expect([...held.values()]).toEqual([{ Id: target(3), Status: 'Draft' }]);
    expect(unread.size).toBe(0);
  });

  it('reads the task the target archived, which a plain query leaves out', async () => {
    const task = '00T000000000001AAA';
    const queryRecords = vi.fn(async () => []);
    const queryPages = async function* (
      _org: string,
      soql: string,
      how?: { all?: true },
    ): AsyncGenerator<Record<string, unknown>[]> {
      yield how?.all && soql.endsWith(' AND IsDeleted = false')
        ? [{ Id: task, WhatId: '500000000000001AAA' }]
        : [];
    };

    const { held } = await heldInTheTarget(
      { queryRecords, queryPages, targetOrgId: 'tgt' },
      'Task',
      [task],
      ['WhatId'],
    );

    expect([...held.values()]).toEqual([{ Id: task, WhatId: '500000000000001AAA' }]);
  });

  it('says which records it was never answered for, and asks no more', async () => {
    const asked = org({ [target(0)]: { Status: 'Draft' } }, 2);

    const { held, unread, why } = await heldInTheTarget(
      asked,
      'Order',
      Array.from({ length: 401 }, (_, i) => target(i)),
      ['Status'],
    );

    expect(held.size).toBe(1);
    expect(unread.size).toBe(201);
    expect(why).toContain('UNABLE_TO_LOCK_ROW');
    expect(asked.queryRecords).toHaveBeenCalledTimes(2);
  });
});

describe('the lookups a retry fills in', () => {
  const written = (): boolean => false;

  it('are those still empty, never one that holds a value', async () => {
    const { owed, unread } = await lookupsStillEmpty(
      org({ [target(1)]: { ReportsToId: null }, [target(2)]: { ReportsToId: target(9) } }),
      'Contact',
      [lookup(1), lookup(2)],
      written,
    );

    expect(owed.map(({ newId }) => newId)).toEqual([target(1)]);
    expect(unread).toBeUndefined();
  });

  it('are, of a row the target no longer shows, those the run retried never had the record of', async () => {
    const { owed } = await lookupsStillEmpty(
      org({}),
      'Contact',
      [lookup(1), lookup(1, { fieldName: 'AccountId', sourceRefId: 'never' })],
      (sourceId) => sourceId === 'never',
    );

    expect(owed.map(({ fieldName }) => fieldName)).toEqual(['AccountId']);
  });

  it('are none of those the target would not say are empty, which are reported', async () => {
    const { owed, unread } = await lookupsStillEmpty(
      org({}, 1),
      'Contact',
      [lookup(1), lookup(2)],
      () => true,
    );

    expect(owed).toEqual([]);
    expect(unread).toMatchObject({ objectApiName: '__pass2__', stage: 'query', failedCount: 2 });
    expect(unread?.samples[0]?.recordSummary).toBe('Contact: 2 lookups not looked at');
    expect(unread?.samples[0]?.messages[0]).toContain('UNABLE_TO_LOCK_ROW: not now');
  });

  it('ask the target nothing when there are none', async () => {
    const asked = org({});
    expect(await lookupsStillEmpty(asked, 'Contact', [], written)).toEqual({ owed: [] });
    expect(asked.queryRecords).not.toHaveBeenCalled();
  });
});

describe('what a dry run says of them', () => {
  it('counts them in a note, which fails no record', () => {
    expect(lookupsToFillInNote('Contact', 2)).toMatchObject({
      objectApiName: 'Contact',
      stage: 'scope',
      failedCount: 0,
      samples: [{ recordSummary: 'Contact (2 lookups empty in the target)' }],
    });
  });
});

describe('the lookups of the records of a run gone from the history', () => {
  it('are said once an object, those empty in the target or not read, page after page', async () => {
    const errors: ExecutionObjectError[] = [];
    const held = org({ [target(1)]: { ReportsToId: null }, [target(2)]: { ReportsToId: '003' } });
    await sayLookupsOfARunGone(held, 'Contact', [lookup(1), lookup(2)], errors);
    await sayLookupsOfARunGone(org({}, 1), 'Contact', [lookup(3)], errors);

    expect(errors).toEqual([
      {
        objectApiName: 'Contact',
        stage: 'scope',
        failedCount: 0,
        attemptedCount: 0,
        samples: [
          {
            recordSummary: 'Contact (2 lookups left as they are)',
            messages: [
              expect.stringContaining('a run no longer in the history wrote'),
              `${target(1)} ReportsToId is empty`,
            ],
          },
        ],
      },
    ]);
  });

  it('are said nowhere when every one holds a value', async () => {
    const errors: ExecutionObjectError[] = [];
    await sayLookupsOfARunGone(
      org({ [target(1)]: { ReportsToId: '003' } }),
      'Contact',
      [lookup(1)],
      errors,
    );
    expect(errors).toEqual([]);
  });
});
