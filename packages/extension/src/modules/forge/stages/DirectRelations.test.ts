import { describe, it, expect } from 'vitest';
import {
  DirectRelations,
  forgeDirectRelationsWords,
  type RelationsToLink,
} from './DirectRelations.js';
import { RELATIONS_PER_UPDATE } from './RelationUpdates.js';
import { limitSplitting } from '../../../core/common/governorLimit.js';
import { CHANGED_SINCE_REFUSAL } from '../../../core/common/updateUnlessChanged.js';
import type { FieldInfo, ForgeExecutorDeps } from '../ForgeExecutor.js';

const RELATION = 'AccountContactRelation';
const accountOf = (n: number): string => `001T${String(n).padStart(11, '0')}`;
const contactOf = (n: number): string => `003T${String(n).padStart(11, '0')}`;
const relationOf = (n: number): string => `07kT${String(n).padStart(11, '0')}`;

const field = (name: string, updateable = true): FieldInfo => ({
  name,
  queryable: true,
  createable: true,
  updateable,
  isReference: false,
});

/** A target that holds the direct relation of `count` contacts, and keeps what it is sent. */
function target(count: number, held: Record<string, unknown> = {}) {
  const relations = Array.from({ length: count }, (_, n) => ({
    Id: relationOf(n),
    AccountId: accountOf(n),
    ContactId: contactOf(n),
    IsActive: true,
    Roles: null,
    ...held,
  }));
  const reads: string[] = [];
  const calls: Array<Record<string, unknown>[]> = [];
  const deps: Pick<ForgeExecutorDeps, 'queryRecords' | 'describeFields'> & {
    updateRecords: NonNullable<ForgeExecutorDeps['updateRecords']>;
  } = {
    describeFields: async () => [field('Roles'), field('IsActive')],
    queryRecords: async (_org, soql) => {
      reads.push(soql);
      return relations.filter(({ ContactId }) => soql.includes(`'${ContactId}'`));
    },
    updateRecords: async (_org, _object, rows) => {
      calls.push(rows);
      return rows.map((row) => ({ id: String(row['Id']), success: true, errors: [] }));
    },
  };
  const rows = relations.map((relation, n) => ({
    source: { Id: `07kS${n}`, ContactId: `source-${n}` },
    record: { AccountId: relation.AccountId, ContactId: relation.ContactId, Roles: 'Evaluator' },
  }));
  const input: RelationsToLink = {
    targetOrgId: 'tgt',
    records: rows.map(({ record }) => record),
    sources: rows.map(({ source }) => source),
    contactOf: () => ({ created: true }),
  };
  return { deps, input, reads, calls };
}

describe('DirectRelations, what a clone gives the relations it links', () => {
  it('reads and updates them two hundred at a time', async () => {
    const { deps, input, reads, calls } = target(RELATIONS_PER_UPDATE + 1);
    const relations = new DirectRelations(deps);

    const linked = await relations.link(input);

    expect(linked.size).toBe(RELATIONS_PER_UPDATE + 1);
    expect(reads).toHaveLength(2);
    expect(calls.map((rows) => rows.length)).toEqual([RELATIONS_PER_UPDATE, 1]);
    expect(relations.summary().directRelations).toEqual({
      records: RELATIONS_PER_UPDATE + 1,
      given: RELATIONS_PER_UPDATE + 1,
    });
  });

  it('counts among the calls sent again those without the field the target refused', async () => {
    const { deps, input, calls } = target(2);
    const splitting = limitSplitting();
    const relations = new DirectRelations(
      {
        ...deps,
        updateRecords: async (org, object, rows) =>
          (await deps.updateRecords(org, object, rows)).map((answer, at) =>
            'Roles' in rows[at]
              ? {
                  ...answer,
                  success: false,
                  errors: ['bad value'],
                  errorDetails: [
                    { statusCode: 'INVALID_FIELD', message: 'bad value', fields: ['Roles'] },
                  ],
                }
              : answer,
          ),
      },
      { splitting },
    );

    await relations.link({
      ...input,
      records: input.records.map((record) => ({ ...record, IsActive: false })),
    });

    expect(calls).toHaveLength(2);
    expect(splitting.again.list()).toEqual([{ why: 'fields', calls: 1 }]);
  });

  it('leaves out, once cancelled, those it has not given yet, for the part that takes the run up', async () => {
    const { deps, input, calls } = target(RELATIONS_PER_UPDATE + 1);
    const relations = new DirectRelations(deps);

    const linked = await relations.link({ ...input, stopped: () => calls.length > 0 });

    expect(calls).toHaveLength(1);
    expect(linked.size).toBe(RELATIONS_PER_UPDATE);
    expect(linked.has(RELATIONS_PER_UPDATE)).toBe(false);
    // Not a refusal of the target's: the part taken up gives it.
    expect(relations.summary().directRelations).toEqual({
      records: RELATIONS_PER_UPDATE,
      given: RELATIONS_PER_UPDATE,
    });
  });

  it('leaves to the part that takes the run up those refused on a field, cancelled before they went without it', async () => {
    const { deps, input } = target(2);
    let calls = 0;
    const relations = new DirectRelations({
      ...deps,
      updateRecords: async (_org, _object, rows) => {
        calls++;
        return rows.map((row, at) => ({
          id: String(row['Id']),
          success: at === 0,
          errors: at === 0 ? [] : ['bad value'],
          ...(at === 0
            ? {}
            : {
                errorDetails: [
                  { statusCode: 'INVALID_FIELD', message: 'bad value', fields: ['Roles'] },
                ],
              }),
        }));
      },
    });

    const linked = await relations.link({
      ...input,
      records: input.records.map((record) => ({ ...record, IsActive: false })),
      stopped: () => calls > 0,
    });

    expect(calls).toBe(1);
    expect([...linked.keys()]).toEqual([0]);
    expect(relations.summary().directRelations).toEqual({ records: 1, given: 1 });
  });

  it('says of an update whose answer was lost that the relations are left as they are, with its words', async () => {
    const { deps, input } = target(2);
    const relations = new DirectRelations({
      ...deps,
      updateRecords: async () => {
        throw new Error('socket hang up');
      },
    });

    expect((await relations.link(input)).size).toBe(2);

    const said = relations.summary().directRelations;
    expect(said).toEqual({ records: 2, given: 0, refusal: 'socket hang up' });
    expect(forgeDirectRelationsWords(said).join('\n')).toContain(
      'the others left as they are (socket hang up)',
    );
  });

  it('tells, before the update goes, what it fills of the relations of contacts the target held', async () => {
    const { deps, input, calls } = target(2);
    const told: unknown[] = [];
    const relations = new DirectRelations(deps);

    await relations.link({
      ...input,
      contactOf: (contact) => (contact === 'source-0' ? { created: true } : undefined),
      onFilled: (filled) => told.push([calls.length, filled]),
    });

    expect(told).toEqual([[0, [{ id: relationOf(1), fields: ['Roles'] }]]]);
    expect(relations.summary().directRelations?.filled).toEqual({
      records: 1,
      relations: [{ id: relationOf(1), fields: ['Roles'] }],
    });
  });

  it('keeps the role someone gives a relation the target held as its update goes, and tells it was not filled', async () => {
    const { deps, input } = target(2, { LastModifiedDate: '2026-01-05T10:00:00.000Z' });
    const relations = new Map<string, Record<string, unknown>>();
    const read = async (org: string, soql: string): Promise<Record<string, unknown>[]> => {
      for (const relation of relations.size > 0 ? [] : await deps.queryRecords!(org, soql)) {
        relations.set(String(relation['Id']), { ...relation });
      }
      return [...relations.values()].map((relation) => ({ ...relation }));
    };
    const refused: unknown[] = [];
    let calls = 0;
    let clocks = 0;
    const links = new DirectRelations({
      ...deps,
      queryRecords: read,
      orgTime: async () => {
        clocks++;
        return '2026-01-05T12:00:00.000Z';
      },
      updateRecords: async (_org, _object, rows, condition) => {
        const theirs = relations.get(relationOf(0))!;
        if (++calls === 1) {
          Object.assign(theirs, { Roles: 'Sponsor', LastModifiedDate: '2026-01-05T12:00:00.000Z' });
        }
        return rows.map((row) => {
          const relation = relations.get(String(row['Id']))!;
          const id = String(row['Id']);
          if (
            Date.parse(String(relation['LastModifiedDate'])) > (condition?.unmodifiedSince ?? 0)
          ) {
            const errorDetails = [{ ...CHANGED_SINCE_REFUSAL, fields: [] }];
            return { id, success: false, errors: [CHANGED_SINCE_REFUSAL.message], errorDetails };
          }
          Object.assign(relation, row);
          return { id, success: true, errors: [] };
        });
      },
    });

    await links.link({
      ...input,
      contactOf: () => undefined,
      onNotFilled: (some) => refused.push(...some),
    });

    expect(relations.get(relationOf(0))).toMatchObject({ Roles: 'Sponsor' });
    expect(relations.get(relationOf(1))).toMatchObject({ Roles: 'Evaluator' });
    // A removal of the run empties the other's alone.
    expect(refused).toEqual([{ id: relationOf(0), fields: ['Roles'] }]);
    expect(links.summary().directRelations).toMatchObject({
      records: 2,
      given: 1,
      kept: { records: 1, fields: ['Roles'] },
      filled: { records: 1, relations: [{ id: relationOf(1), fields: ['Roles'] }] },
    });
    expect([calls, clocks]).toEqual([1, 1]);
  });

  describe('of what it said an update fills, once the target answered', () => {
    /** Relations of contacts the target held, given a role and a start date, the target answering as `answer` says. */
    const held = async (
      count: number,
      answer: (row: Record<string, unknown>, at: number) => string[] | undefined,
      stopped?: (calls: number) => boolean,
    ) => {
      const { deps, input, calls } = target(count, { StartDate: null });
      const [filled, refused]: unknown[][] = [[], []];
      const relations = new DirectRelations({
        ...deps,
        describeFields: async () => [field('Roles'), field('StartDate')],
        updateRecords: async (org, object, rows) =>
          (await deps.updateRecords(org, object, rows)).map((taken, at) => {
            const fields = answer(rows[at], at);
            if (!fields) return taken;
            const [statusCode, message] = ['INVALID_FIELD', 'bad value'];
            return {
              ...taken,
              success: false,
              errors: [message],
              errorDetails: [{ statusCode, message, fields }],
            };
          }),
      });
      await relations.link({
        ...input,
        records: input.records.map((record) => ({ ...record, StartDate: '2026-01-01' })),
        contactOf: () => undefined,
        onFilled: (some) => filled.push(...some),
        onNotFilled: (some) => refused.push(...some),
        ...(stopped ? { stopped: () => stopped(calls.length) } : {}),
      });
      return { filled, refused, kept: relations.summary().directRelations?.filled };
    };
    const both = ['Roles', 'StartDate'];

    it('counts none of a relation it refused whole, and the fields it took alone of one it refused another of', async () => {
      const { filled, refused, kept } = await held(3, (row) => {
        if (row['Id'] === relationOf(0)) return Object.keys(row).filter((name) => name !== 'Id');
        return row['Id'] === relationOf(1) && 'Roles' in row ? ['Roles'] : undefined;
      });

      expect(filled).toEqual([0, 1, 2].map((n) => ({ id: relationOf(n), fields: both })));
      expect(refused).toEqual([
        { id: relationOf(0), fields: both },
        { id: relationOf(1), fields: ['Roles'] },
      ]);
      expect(kept).toEqual({
        records: 2,
        relations: [
          { id: relationOf(1), fields: ['StartDate'] },
          { id: relationOf(2), fields: both },
        ],
      });
    });

    it('counts still one whose answer was lost, as the target may hold it', async () => {
      const { refused, kept } = await held(1, () => {
        throw new Error('socket hang up');
      });

      expect(refused).toEqual([]);
      expect(kept).toEqual({ records: 1, relations: [{ id: relationOf(0), fields: both }] });
    });

    it('counts none of those it refused before the run was cancelled', async () => {
      const { refused, kept } = await held(
        1,
        () => ['Name'],
        (calls) => calls > 0,
      );

      expect(refused).toEqual([{ id: relationOf(0), fields: both }]);
      expect(kept).toBeUndefined();
    });
  });

  it('sums the pages it is handed, each line saying what came since the last', async () => {
    const { deps, input } = target(3, { Roles: null });
    const relations = new DirectRelations(deps);
    const page = (from: number, to: number): RelationsToLink => ({
      ...input,
      records: input.records.slice(from, to),
      sources: input.sources.slice(from, to),
    });

    await relations.link(page(0, 2));
    expect(relations.note(RELATION)).toBe(
      ", 2 of the relations linked given the source's fields they lacked",
    );
    await relations.link(page(2, 3));
    expect(relations.note(RELATION)).toBe(
      ", 1 of the relations linked given the source's fields it lacked",
    );
    expect(relations.note(RELATION)).toBe('');
    expect(relations.note('Contact')).toBe('');
    expect(relations.summary().directRelations).toEqual({ records: 3, given: 3 });
  });

  it('only links them where nothing can be updated', async () => {
    const { deps, input } = target(1);
    const relations = new DirectRelations({ ...deps, updateRecords: undefined });

    expect(await relations.link(input)).toEqual(new Map([[0, relationOf(0)]]));
    expect(relations.summary()).toEqual({});
  });
});

describe('DirectRelations, a simulation of relations with other accounts', () => {
  /** What a target holds of one contact: its own relation, and one with another account. */
  const HELD = [
    { Id: relationOf(1), AccountId: accountOf(1), ContactId: contactOf(1), IsDirect: true },
    { Id: relationOf(2), AccountId: accountOf(2), ContactId: contactOf(1), IsDirect: false },
  ].map((relation) => ({ ...relation, Roles: null }));

  const simulated = async (written: boolean, accounts: readonly number[]) => {
    const relations = new DirectRelations({
      describeFields: async () => [field('Roles')],
      queryRecords: async () => HELD,
    });
    const linked = await relations.simulate({
      targetOrgId: 'tgt',
      records: accounts.map(() => ({ Roles: 'Evaluator' })),
      contacts: new Map(
        accounts.map((account, at) => [
          at,
          { id: contactOf(1), account: accountOf(account), written },
        ]),
      ),
    });
    return { linked: [...linked.keys()], said: relations.summary().directRelations };
  };

  it('links those the target holds of the contact and the account, and says it would fill its own alone', async () => {
    const { linked, said } = await simulated(false, [2, 1, 3]);

    expect(linked.sort()).toEqual([0, 1]);
    expect(said).toEqual({ records: 1, given: 0, wouldGive: { records: 1, fields: ['Roles'] } });
  });

  it('counts as inserted the one the run’s write of the contact would take the account of', async () => {
    const { linked } = await simulated(true, [2, 1]);

    expect(linked).toEqual([0]);
  });
});
