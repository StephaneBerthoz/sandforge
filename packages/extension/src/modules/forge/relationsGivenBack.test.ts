import { relationsLeftOf } from '@sandforge/shared';
import { describe, expect, it, vi } from 'vitest';

import { MEMORY_ORG_USER } from '../../test/memoryRemovalOrg.js';
import { MemoryRestoreOrg } from '../../test/memoryRestoreOrg.js';
import { removeRunRecords, type RunRemovalOptions } from './ForgeRunRemoval.js';
import { relationsGivenBackWords, removalStatusWithRelations } from './relationsGivenBack.js';

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

/*
 * A run gave the relations of contacts the target held the fields they held
 * empty. Its removal empties them again and deletes none of them: they were
 * there before it, and so were their contacts.
 */

const RELATION = 'AccountContactRelation';
const id = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;
const COLLEAGUE = id('005', 2);
const MADE = id('001', 1);

const BEFORE = '2026-12-01T08:00:00.000Z';
const DURING = '2026-12-02T10:02:00.000Z';
/** Written once the run's last record was, and before the run ended. */
const AT_THE_END = '2026-12-02T10:05:08.000Z';
const SINCE = '2026-12-02T11:00:00.000Z';

/** The target: an account the run made, and relations of its own contacts the run gave a role. */
function target(relations: ReadonlyArray<{ n: number; at?: string; by?: string }>) {
  const org = new MemoryRestoreOrg({}, { now: () => Date.parse('2026-12-03T09:00:00.000Z') });
  org.add('Account', { Id: MADE, Name: 'Made' }, DURING);
  for (const { n, at = AT_THE_END, by = MEMORY_ORG_USER } of relations) {
    org.add(
      RELATION,
      {
        Id: id('07k', n),
        AccountId: id('001', 100 + n),
        ContactId: id('003', n),
        IsDirect: true,
        IsActive: true,
        Roles: 'Decision Maker',
        StartDate: '2026-01-05',
      },
      BEFORE,
    );
    const row = org.all(RELATION).find((held) => held.Id === id('07k', n));
    Object.assign(row ?? {}, { LastModifiedDate: at, LastModifiedById: by });
  }
  return org;
}

const options = (more: Partial<RunRemovalOptions> = {}): RunRemovalOptions => ({
  runStartedAt: new Date('2026-12-02T10:00:00.000Z'),
  runEndedAt: new Date('2026-12-02T10:05:00.000Z'),
  runUserId: MEMORY_ORG_USER,
  runRecordedAheadMs: 0,
  includeChanged: false,
  ...more,
});

/** What the run filled of the relations `numbers`: their role alone. */
const filled = (...numbers: number[]): RunRemovalOptions['relationsFilled'] => ({
  relations: numbers.map((n) => ({ id: id('07k', n), fields: ['Roles'] })),
  recordedAt: new Date('2026-12-02T10:05:10.000Z'),
});

const PLAN = [{ objectApiName: 'Account', ids: [MADE] }];
const roleOf = (org: MemoryRestoreOrg, n: number): unknown =>
  org.all(RELATION).find((row) => row.Id === id('07k', n))?.['Roles'];

describe('what a run filled of the relations of contacts the target held', () => {
  it('is emptied before the records of the run go, their other fields and the relations themselves left', async () => {
    const org = target([{ n: 1 }, { n: 2 }]);

    const outcome = await removeRunRecords(org, PLAN, options({ relationsFilled: filled(1, 2) }));

    expect(outcome.relations).toEqual({
      planned: 2,
      givenBack: 2,
      alreadyEmpty: 0,
      keptChanged: 0,
      refused: 0,
      reasons: [],
    });
    expect(org.updates).toEqual([
      {
        objectApiName: RELATION,
        records: [
          { Id: id('07k', 1), Roles: null },
          { Id: id('07k', 2), Roles: null },
        ],
      },
    ]);
    expect(org.all(RELATION).map((row) => row['StartDate'])).toEqual(['2026-01-05', '2026-01-05']);
    expect(org.deletes).toEqual([{ objectApiName: 'Account', ids: [MADE] }]);
    expect(outcome.span).toBeDefined();
  });

  it('is emptied of a run that created no record at all', async () => {
    const org = target([{ n: 1 }]);

    const outcome = await removeRunRecords(org, [], options({ relationsFilled: filled(1) }));

    expect(outcome).toMatchObject({ objects: [], relations: { planned: 1, givenBack: 1 } });
    expect(roleOf(org, 1)).toBeNull();
    expect(org.deletes).toEqual([]);
  });

  it('is left where someone wrote to the relation since, by when it was written and by whom', async () => {
    const org = target([{ n: 1 }, { n: 2, at: SINCE }, { n: 3, by: COLLEAGUE }]);

    const outcome = await removeRunRecords(
      org,
      PLAN,
      options({ relationsFilled: filled(1, 2, 3) }),
    );

    expect(outcome.relations).toMatchObject({ planned: 3, givenBack: 1, keptChanged: 2 });
    expect([1, 2, 3].map((n) => roleOf(org, n))).toEqual([
      null,
      'Decision Maker',
      'Decision Maker',
    ]);
  });

  it('is emptied there too once the records changed since are asked for', async () => {
    const org = target([{ n: 2, at: SINCE }]);

    const outcome = await removeRunRecords(
      org,
      PLAN,
      options({ relationsFilled: filled(2), includeChanged: true }),
    );

    expect(outcome.relations).toMatchObject({ givenBack: 1, keptChanged: 0 });
    expect(roleOf(org, 2)).toBeNull();
  });

  it('is nothing to do where the relation holds none of it any more, or is gone: played twice, a removal writes once', async () => {
    const org = target([{ n: 1 }]);
    const asked = options({ relationsFilled: filled(1, 9) });
    await removeRunRecords(org, PLAN, asked);

    const second = await removeRunRecords(org, [], asked);

    expect(org.updates).toHaveLength(1);
    expect(second.relations).toMatchObject({ planned: 2, givenBack: 0, alreadyEmpty: 2 });
  });

  it('is said refused with the org’s words where it would not take the update, the others emptied', async () => {
    const org = target([{ n: 1 }, { n: 2 }]);
    org.refuseUpdate.set(id('07k', 1), {
      statusCode: 'FIELD_CUSTOM_VALIDATION_EXCEPTION',
      message: 'A role is required.',
    });

    const outcome = await removeRunRecords(org, PLAN, options({ relationsFilled: filled(1, 2) }));

    expect(outcome.relations).toMatchObject({
      givenBack: 1,
      refused: 1,
      reasons: ['FIELD_CUSTOM_VALIDATION_EXCEPTION: A role is required.'],
    });
  });

  it('is said refused where the relations cannot be read, and nothing of them is written', async () => {
    const org = target([{ n: 1 }]);
    const query = org.query.bind(org);
    org.query = async (soql: string) => {
      if (soql.includes(`FROM ${RELATION}`)) throw new Error("No such column 'Roles'");
      return query(soql);
    };

    const outcome = await removeRunRecords(org, PLAN, options({ relationsFilled: filled(1) }));

    expect(outcome.relations).toMatchObject({
      givenBack: 0,
      refused: 1,
      reasons: ["No such column 'Roles'"],
    });
    expect(org.updates).toEqual([]);
  });

  it('is counted and not written by a preview', async () => {
    const org = target([{ n: 1 }, { n: 2, at: SINCE }]);

    const outcome = await removeRunRecords(
      org,
      PLAN,
      options({ relationsFilled: filled(1, 2), previewOnly: true }),
    );

    expect(outcome.preview).toBeDefined();
    expect(outcome.relations).toMatchObject({ planned: 2, givenBack: 1, keptChanged: 1 });
    expect(org.updates).toEqual([]);
  });

  it('goes two hundred relations a call, and stops before the next one once asked', async () => {
    const numbers = Array.from({ length: 450 }, (_, n) => n + 1);
    const org = target(numbers.map((n) => ({ n })));
    const stop = new AbortController();
    const update = org.update.bind(org);
    org.update = async (objectApiName, records) => {
      stop.abort();
      return update(objectApiName, records);
    };

    const outcome = await removeRunRecords(
      org,
      PLAN,
      options({ relationsFilled: filled(...numbers), signal: stop.signal }),
    );

    expect(org.updates.map(({ records }) => records.length)).toEqual([200]);
    expect(outcome).toMatchObject({
      cancelled: true,
      relations: { planned: 450, givenBack: 200, notReached: 250 },
    });
    expect(org.deletes).toEqual([]);
  });
});

describe('what a removal says of them', () => {
  const said = {
    planned: 6,
    givenBack: 2,
    alreadyEmpty: 1,
    keptChanged: 1,
    refused: 2,
    reasons: ['A role is required.'],
  };

  it('counts those left, which keep a removal from a success', () => {
    expect(relationsLeftOf(said)).toBe(3);
    expect(relationsLeftOf({ ...said, keptChanged: 0, refused: 0 })).toBe(0);
    expect(removalStatusWithRelations('success', said)).toBe('partial');
    expect(removalStatusWithRelations('failure', said)).toBe('failure');
    expect(removalStatusWithRelations('success', { ...said, keptChanged: 0, refused: 0 })).toBe(
      'success',
    );
    expect(removalStatusWithRelations('success', undefined)).toBe('success');
  });

  it('names what it did, what it left and the words of the org', () => {
    expect(relationsGivenBackWords(said)).toEqual([
      '  AccountContactRelation: 2 given back empty, 1 empty already or gone, 1 kept, changed ' +
        'since the run, 2 refused, of 6 relation(s) of contacts the target held whose empty ' +
        'fields the run had filled',
      '      A role is required.',
    ]);
    expect(relationsGivenBackWords({ ...said, givenBack: 1 }, 'preview')[0]).toContain(
      '1 to give back empty',
    );
    expect(relationsGivenBackWords(undefined)).toEqual([]);
  });
});
