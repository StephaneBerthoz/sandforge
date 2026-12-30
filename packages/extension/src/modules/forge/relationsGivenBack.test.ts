import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { relationsLeftOf } from '@sandforge/shared';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { changedAsItWrote } from '../../core/engine/changedAsItWrote.js';
import { MEMORY_ORG_USER } from '../../test/memoryRemovalOrg.js';
import { MemoryRestoreOrg } from '../../test/memoryRestoreOrg.js';
import { GivenBack, asGivenBack } from '../checkpoint/givenBack.js';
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
const filled = (...numbers: number[]): RunRemovalOptions['relationsFilled'] => [
  {
    relations: numbers.map((n) => ({ id: id('07k', n), fields: ['Roles'] })),
    recordedAt: new Date('2026-12-02T10:05:10.000Z'),
  },
];

const PLAN = [{ objectApiName: 'Account', ids: [MADE] }];
const roleOf = (org: MemoryRestoreOrg, n: number): unknown =>
  org.all(RELATION).find((row) => row.Id === id('07k', n))?.['Roles'];

describe('what a run filled of the relations of contacts the target held', () => {
  let dir: string;
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'sandforge-relations-'));
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  afterEach(() => {
    vi.useRealTimers();
  });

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

  it('leaves the account of the run someone changed before a relation of it is emptied, which signs it anew', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-03T09:00:00.000Z') });
    const org = target([{ n: 1 }]);
    org.changeSchema(RELATION, [
      { name: 'AccountId', label: 'Account', type: 'reference', referenceTo: ['Account'] },
    ]);
    const { query, update } = org;
    org.query = async (soql, ...more) => {
      const answer = await query.call(org, soql, ...more);
      // Once the removal has read its account.
      if (org.updates.length === 0 && soql.includes('FROM AccountContactRelation')) {
        org.edit('Account', MADE, { Name: 'Theirs' }, COLLEAGUE);
      }
      return answer;
    };
    org.update = async (...sent) => {
      const answer = await update.apply(org, sent);
      org.edit('Account', MADE, {}, MEMORY_ORG_USER);
      return answer;
    };

    const outcome = await removeRunRecords(org, PLAN, options({ relationsFilled: filled(1) }));

    expect(outcome.relations).toMatchObject({ planned: 1, givenBack: 1 });
    expect(outcome.objects).toMatchObject([{ objectApiName: 'Account', keptChanged: 1 }]);
    expect(org.all('Account')).toMatchObject([{ Name: 'Theirs' }]);
  });

  it('is emptied of a run that created no record at all', async () => {
    const org = target([{ n: 1 }]);

    const outcome = await removeRunRecords(org, [], options({ relationsFilled: filled(1) }));

    expect(outcome).toMatchObject({ objects: [], relations: { planned: 1, givenBack: 1 } });
    expect(roleOf(org, 1)).toBeNull();
    expect(org.deletes).toEqual([]);
  });

  it('is left where someone wrote to the relation while the run waited to, the run’s own user as much', async () => {
    const org = target([{ n: 1 }, { n: 2 }]);
    const told = options({ relationsFilled: filled(1, 2), changedAsItWrote: [id('07k', 2)] });

    const outcome = await removeRunRecords(org, PLAN, told);

    expect(outcome.relations).toMatchObject({ planned: 2, givenBack: 1, keptChanged: 1 });
    expect([1, 2].map((n) => roleOf(org, n))).toEqual([null, 'Decision Maker']);

    await removeRunRecords(org, PLAN, { ...told, includeChanged: true });
    expect(roleOf(org, 2)).toBeNull();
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
    const org = target([{ n: 1 }, { n: 9 }]);
    await org.destroy(RELATION, [id('07k', 9)]);
    const asked = options({ relationsFilled: filled(1, 9) });
    await removeRunRecords(org, PLAN, asked);

    const second = await removeRunRecords(org, [], asked);

    expect(org.updates).toHaveLength(1);
    expect(second.relations).toMatchObject({ planned: 2, givenBack: 0, alreadyEmpty: 2 });
  });

  it('is left, and said so, where the relation is found neither in the org nor in its recycle bin, until it is said gone', async () => {
    const org = target([{ n: 1 }]);
    const asked = options({ relationsFilled: filled(1, 9) });

    const outcome = await removeRunRecords(org, [], asked);

    expect(outcome.relations).toMatchObject({
      planned: 2,
      givenBack: 1,
      alreadyEmpty: 0,
      notVisible: 1,
    });
    expect(outcome.relations?.binUnread).toBeUndefined();
    expect(relationsLeftOf(outcome.relations!)).toBe(1);

    const settled = await removeRunRecords(org, [], { ...asked, acceptNotVisible: true });
    expect(settled.relations).toMatchObject({ planned: 2, alreadyEmpty: 2 });
    expect(settled.relations?.notVisible).toBeUndefined();
  });

  it('is left where its recycle bin could not be read either, whatever is said gone', async () => {
    const org = target([]);
    org.queryDeleted = async () => {
      throw new Error('REQUEST_LIMIT_EXCEEDED: no more');
    };

    const outcome = await removeRunRecords(
      org,
      [],
      options({ relationsFilled: filled(9), acceptNotVisible: true }),
    );

    expect(outcome.relations).toMatchObject({ alreadyEmpty: 0, notVisible: 1, binUnread: true });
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

  /** Has `change` happen in the org as its first update is on its way. */
  const onItsWay = (org: MemoryRestoreOrg, change: () => void): void => {
    const update = org.update.bind(org);
    let asked = 0;
    org.update = async (...call) => {
      if (++asked === 1) change();
      return update(...call);
    };
  };

  it('is left where a colleague gives it another role between its read and its write, the others emptied', async () => {
    const org = target([{ n: 1 }, { n: 2 }]);
    onItsWay(org, () => org.edit(RELATION, id('07k', 2), { Roles: 'Theirs' }, COLLEAGUE));

    const outcome = await removeRunRecords(org, PLAN, options({ relationsFilled: filled(1, 2) }));

    expect(outcome.relations).toEqual({
      planned: 2,
      givenBack: 1,
      alreadyEmpty: 0,
      keptChanged: 1,
      refused: 0,
      reasons: [],
    });
    expect([1, 2].map((n) => roleOf(org, n))).toEqual([null, 'Theirs']);
    expect(org.updates).toHaveLength(1);
  });

  it('is left where the removal’s own user gives it another role as its update waits for the connection to come back, and by the next removal too', async () => {
    const org = target([{ n: 1 }, { n: 2 }]);
    const update = org.update.bind(org);
    vi.spyOn(org, 'update').mockImplementationOnce(async (object, [first, second], condition) => {
      const [answer] = (await update(object, [first], condition)) as unknown[];
      org.edit(RELATION, String(second.Id), { Roles: 'Theirs' }, MEMORY_ORG_USER);
      changedAsItWrote(RELATION, [String(second.Id)]);
      const errors = [{ statusCode: 'CHANGED_SINCE_SENT', message: 'changed', fields: [] }];
      return [answer, { id: second.Id, success: false, errors }];
    });
    const asked = options({ relationsFilled: filled(1, 2) });

    const { relations, span } = await removeRunRecords(org, PLAN, asked);

    expect(relations).toMatchObject({ givenBack: 1, keptChanged: 1, refused: 0 });
    expect(span?.changedAsItWrote).toEqual([id('07k', 2)]);
    if (!span) throw new Error('the removal said not when it ran');

    // The org dates their change within that removal, by its user.
    const next = await removeRunRecords(org, PLAN, { ...asked, removalSpans: [span] });
    expect(next.relations).toMatchObject({ givenBack: 0, alreadyEmpty: 1, keptChanged: 1 });
    expect(roleOf(org, 2)).toBe('Theirs');

    await removeRunRecords(org, PLAN, { ...asked, removalSpans: [span], includeChanged: true });
    expect(roleOf(org, 2)).toBeNull();
  });

  it('is emptied where the removal’s own calls dated the relation anew meanwhile, and once the records changed since are asked for whoever writes to it', async () => {
    const org = target([{ n: 1 }]);
    onItsWay(org, () => org.edit(RELATION, id('07k', 1), { StartDate: null }, MEMORY_ORG_USER));

    const outcome = await removeRunRecords(org, PLAN, options({ relationsFilled: filled(1) }));

    expect(outcome.relations).toMatchObject({ givenBack: 1, keptChanged: 0, refused: 0 });
    expect(roleOf(org, 1)).toBeNull();

    const asked = target([{ n: 1 }]);
    onItsWay(asked, () => asked.edit(RELATION, id('07k', 1), { Roles: 'Theirs' }, COLLEAGUE));
    const all = options({ relationsFilled: filled(1), includeChanged: true });
    expect((await removeRunRecords(asked, PLAN, all)).relations).toMatchObject({ givenBack: 1 });
    expect(roleOf(asked, 1)).toBeNull();
  });

  it('is emptied in one call, held to the date the org gives the relation, where the removal of another run dated it anew', async () => {
    const org = target([{ n: 1, at: SINCE }]);
    const update = vi.spyOn(org, 'update');
    const moved = join(dir, 'moved.ndjson');
    writeFileSync(moved, `${JSON.stringify({ id: id('07k', 1), was: AT_THE_END, now: SINCE })}\n`);
    const read = asGivenBack(org, () => GivenBack.read(moved));

    const outcome = await removeRunRecords(read, PLAN, options({ relationsFilled: filled(1) }));

    expect(outcome.relations).toMatchObject({ givenBack: 1, keptChanged: 0, refused: 0 });
    expect(update.mock.calls).toEqual([
      [RELATION, [{ Id: id('07k', 1), Roles: null }], { unmodifiedSince: Date.parse(SINCE) }],
    ]);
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
    org.update = async (...call) => {
      stop.abort();
      return update(...call);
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

describe('what the parts of a run cut and taken up filled of them', () => {
  /** When the run was taken up, wrote to its last relation, and ended. */
  const TAKEN_UP = '2026-12-02T12:02:00.000Z';
  const SECOND_END = new Date('2026-12-02T12:05:00.000Z');
  type Filled = NonNullable<RunRemovalOptions['relationsFilled']>[number];
  const part = (recordedAt: Date, ...relations: Filled['relations']): Filled => ({
    relations,
    recordedAt,
  });
  const FIRST_END = new Date('2026-12-02T10:05:10.000Z');
  const fill = (n: number, fields: string[], found?: string, by = MEMORY_ORG_USER) => ({
    id: id('07k', n),
    fields,
    ...(found ? { found: { at: found, by } } : {}),
  });
  /** The removal of both parts, by the run's journal. */
  const both = (first: Filled, second: Filled, more: Partial<RunRemovalOptions> = {}) =>
    options({ relationsFilled: [first, second], runRecordedAt: SECOND_END, ...more });
  const startOf = (org: MemoryRestoreOrg, n: number): unknown =>
    org.all(RELATION).find((row) => row.Id === id('07k', n))?.['StartDate'];

  it('is judged by the end of its own part: what the run’s user wrote between the two stays, unless asked for', async () => {
    const org = target([{ n: 1, at: SINCE }, { n: 2 }, { n: 3, at: TAKEN_UP }]);
    const first = part(FIRST_END, fill(1, ['Roles'], BEFORE), fill(2, ['Roles'], BEFORE));
    const second = part(SECOND_END, fill(3, ['Roles'], BEFORE));

    const outcome = await removeRunRecords(org, PLAN, both(first, second));

    expect(outcome.relations).toMatchObject({ planned: 3, givenBack: 2, keptChanged: 1 });
    expect([1, 2, 3].map((n) => roleOf(org, n))).toEqual(['Decision Maker', null, null]);

    const asked = await removeRunRecords(
      org,
      [],
      both(first, second, { includeChanged: true, runStartedAt: new Date(BEFORE) }),
    );
    expect(asked.relations).toMatchObject({ planned: 3, givenBack: 1, alreadyEmpty: 2 });
    expect(roleOf(org, 1)).toBeNull();
  });

  it('is emptied of both where the second went on with it, and kept where someone wrote to it in between', async () => {
    const org = target([1, 2, 3].map((n) => ({ n, at: TAKEN_UP })));
    const first = part(FIRST_END, ...[1, 2, 3].map((n) => fill(n, ['Roles'], BEFORE)));
    const second = part(
      SECOND_END,
      fill(1, ['StartDate'], AT_THE_END),
      fill(2, ['StartDate'], SINCE),
      fill(3, ['StartDate'], AT_THE_END, COLLEAGUE),
    );

    const outcome = await removeRunRecords(org, PLAN, both(first, second));

    expect(outcome.relations).toMatchObject({ planned: 3, givenBack: 1, keptChanged: 2 });
    expect([1, 2, 3].map((n) => [roleOf(org, n), startOf(org, n)])).toEqual([
      [null, null],
      ['Decision Maker', '2026-01-05'],
      ['Decision Maker', '2026-01-05'],
    ]);
  });

  it('is emptied where the second found empty all the first had set out to fill, whoever wrote to it in between', async () => {
    const org = target([{ n: 1, at: TAKEN_UP }]);

    const outcome = await removeRunRecords(
      org,
      PLAN,
      both(
        part(FIRST_END, fill(1, ['Roles'], BEFORE)),
        part(SECOND_END, fill(1, ['Roles'], SINCE)),
      ),
    );

    expect(outcome.relations).toMatchObject({ givenBack: 1, keptChanged: 0 });
  });

  it('is given back part by part, whichever goes first', async () => {
    const first = part(FIRST_END, fill(1, ['Roles'], BEFORE));
    const second = part(SECOND_END, fill(1, ['StartDate'], AT_THE_END));
    const laterParts = [
      {
        span: { runRecordedAt: SECOND_END, runDurationMs: 0, runRecordedAheadMs: 0 },
        relationsFilled: second,
      },
    ];
    const ofTheFirst = options({ relationsFilled: [first], laterParts });
    const ofTheSecond = options({ relationsFilled: [second], runRecordedAt: SECOND_END });

    for (const order of [
      [ofTheFirst, ofTheSecond],
      [ofTheSecond, ofTheFirst],
    ]) {
      const org = target([{ n: 1, at: TAKEN_UP }]);
      const done = await removeRunRecords(org, [], order[0]);
      expect(done.relations).toMatchObject({ planned: 1, givenBack: 1 });
      expect([roleOf(org, 1), startOf(org, 1)].filter((held) => held === null)).toHaveLength(1);

      const then = await removeRunRecords(org, [], {
        ...order[1],
        removalSpans: done.span ? [done.span] : [],
      });
      expect(then.relations).toMatchObject({ planned: 1, givenBack: 1 });
      expect([roleOf(org, 1), startOf(org, 1)]).toEqual([null, null]);
    }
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
    // Every record refused, two relations emptied all the same: not a removal
    // that did nothing.
    expect(removalStatusWithRelations('failure', said)).toBe('partial');
    expect(removalStatusWithRelations('failure', { ...said, givenBack: 0 })).toBe('failure');
    expect(removalStatusWithRelations('cancelled', said)).toBe('cancelled');
    expect(removalStatusWithRelations('success', { ...said, keptChanged: 0, refused: 0 })).toBe(
      'success',
    );
    expect(removalStatusWithRelations('success', undefined)).toBe('success');
  });

  it('names those this user does not see apart from those gone, and counts them left', () => {
    const unseen = { ...said, keptChanged: 0, refused: 0, planned: 5, notVisible: 2, reasons: [] };
    expect(relationsLeftOf(unseen)).toBe(2);
    expect(removalStatusWithRelations('success', unseen)).toBe('partial');
    expect(relationsGivenBackWords(unseen)[0]).toContain(
      '1 empty already or gone, 2 not visible to this user (neither found nor in the recycle ' +
        'bin), of 5 relation(s)',
    );
    expect(relationsGivenBackWords({ ...unseen, binUnread: true })[0]).toContain(
      '2 not visible to this user (not found, and the recycle bin could not be read)',
    );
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
