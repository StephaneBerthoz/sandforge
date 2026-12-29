import { describe, expect, it, vi } from 'vitest';
import { RowsLeftToThePlatform } from '../../../core/common/platformRecords.js';
import { leaveUntied } from './EmailRelationsTied.js';
import type { CleanedRecord } from './RecordCleaner.js';

const RELATION = 'EmailMessageRelation';
const COPIED = '003000000000001AAA';
const COPY = '003000000000901AAA';
const HELD = '005000000000001AAA';
const GONE = '003000000000002AAA';

/** A relation as the cleaning leaves it: tied to a copy, or to nobody, the lookup in its lists. */
function relation(id: string, read: string, sent?: string): CleanedRecord {
  return {
    source: { Id: id, RelationId: read },
    cleaned: { RelationType: 'ToAddress', ...(sent && { RelationId: sent }) },
    nullifiedFks: sent
      ? []
      : [{ field: 'RelationId', sourceRefId: read, targetObjects: ['Contact', 'Lead', 'User'] }],
    ...(!sent && {
      lookupsNotCarried: ['RelationId'],
      userLookups: { kept: 0, leftEmpty: 1 },
    }),
  };
}

/** What a run of these rows knows, and a target that holds the user alone. */
function run(rows: readonly CleanedRecord[]) {
  const asked: string[] = [];
  return {
    asked,
    state: {
      leftToThePlatform: new RowsLeftToThePlatform(),
      readByObject: new Map([[RELATION, rows.length]]),
    },
    write: {
      query: async (soql: string) => {
        asked.push(soql);
        return soql.includes(HELD) ? [{ Id: HELD }] : [];
      },
      carries: () => true,
    },
  };
}

describe('leaveUntied', () => {
  it('keeps the relations tied to a copy or to a record held, and takes the others out', async () => {
    const rows = [
      relation('r1', COPIED, COPY),
      relation('r2', HELD),
      relation('r3', GONE),
      relation('r4', COPIED, COPY),
    ];
    const { state, write, asked } = run(rows);

    await leaveUntied(RELATION, rows, state, write);

    expect(rows.map(({ source, cleaned }) => [source['Id'], cleaned['RelationId']])).toEqual([
      ['r1', COPY],
      ['r2', HELD],
      ['r4', COPY],
    ]);
    // Tied under its own id, the relation is owed nothing and reported empty nowhere.
    expect(rows[1]).toMatchObject({
      nullifiedFks: [],
      lookupsNotCarried: [],
      userLookups: { kept: 1, leftEmpty: 0 },
    });
    expect(state.leftToThePlatform.has('r3')).toBe(true);
    expect(state.readByObject.get(RELATION)).toBe(3);
    expect(asked).toHaveLength(2);
  });

  it('ties a user the target holds under another id to them, and looks for no contact so', async () => {
    const AGENT = '005000000000002AAA';
    const SAME_AGENT = '005000000000902AAA';
    const NOBODY = '005000000000003AAA';
    const rows = [
      relation('r1', AGENT),
      relation('r2', NOBODY),
      relation('r3', GONE),
      relation('r4', HELD),
      relation('r5', COPIED, COPY),
    ];
    const { state, write } = run(rows);
    const learn = vi.fn(async () => undefined);

    await leaveUntied(RELATION, rows, state, {
      ...write,
      sameUsers: { learn, userId: (id) => (id === AGENT ? SAME_AGENT : undefined) },
    });

    expect(learn.mock.calls).toEqual([[[AGENT, NOBODY], { absentById: true }]]);
    expect(rows.map(({ source, cleaned }) => [source['Id'], cleaned['RelationId']])).toEqual([
      ['r1', SAME_AGENT],
      ['r4', HELD],
      ['r5', COPY],
    ]);
    expect(rows[0]).toMatchObject({ nullifiedFks: [], lookupsNotCarried: [] });
    expect(state.leftToThePlatform.counts(RELATION).map(({ count }) => count)).toEqual([2]);
    expect(state.readByObject.get(RELATION)).toBe(3);
  });

  it('leaves them all to the platform when the write does not send whom they are tied to', async () => {
    const rows = [relation('r1', COPIED, COPY)];
    const { state, write, asked } = run(rows);

    const learn = vi.fn(async () => undefined);

    await leaveUntied(RELATION, rows, state, {
      ...write,
      carries: () => false,
      sameUsers: { learn, userId: () => HELD },
    });

    expect(learn).not.toHaveBeenCalled();
    expect(rows).toEqual([]);
    expect(state.readByObject.get(RELATION)).toBe(0);
    expect(asked).toEqual([]);
  });

  it('leaves the rows of another object alone', async () => {
    const rows = [relation('r1', GONE)];
    const { state, write, asked } = run(rows);

    await leaveUntied('TaskRelation', rows, state, write);

    expect(rows).toHaveLength(1);
    expect(asked).toEqual([]);
  });
});
