import { describe, expect, it, vi } from 'vitest';
import type { ForgeExecutionResult, ForgeGraphNode, ForgeRemovalPlan } from '@sandforge/shared';
import type { PagedReads } from '../../core/common/soqlQueryHelper.js';
import { earlierClonesOf, type PanelClone } from './forgeSecondClone.js';

const ACCOUNT = '001000000000001AAA';
const COPY = '001000000009001AAA';
const CONTACT = '003000000000001AAA';
const CONTACT_COPY = '003000000009001AAA';

const entry = (over: Partial<ForgeExecutionResult> = {}): ForgeExecutionResult =>
  ({
    forgeId: 'forge-1',
    status: 'success',
    sourceOrgId: 'src',
    targetOrgId: 'tgt',
    timestamp: '2026-12-01T10:00:10.000Z',
    duration: 10_000,
    idRemapCount: 2,
    idRemapTable: { [ACCOUNT]: COPY, [CONTACT]: CONTACT_COPY },
    idRemapCreated: [
      { objectApiName: 'Account', sourceIds: [ACCOUNT] },
      { objectApiName: 'Contact', sourceIds: [CONTACT] },
    ],
    ...over,
  }) as ForgeExecutionResult;

function clone(history: ForgeExecutionResult[], over: Partial<PanelClone> = {}) {
  const query = vi.fn(async (soql: string) => ({
    totalSize: soql.split("','").length,
    done: true,
    records: [],
  }));
  const onSent = vi.fn();
  return {
    query,
    onSent,
    run: {
      config: { sourceOrgId: 'src', targetOrgId: 'tgt', inputMode: 'record' },
      graph: {
        nodes: [
          { objectApiName: 'Account', level: 0 },
          { objectApiName: 'Contact', level: 1 },
        ] as ForgeGraphNode[],
      },
      history,
      plans: async () => [],
      withIdsOf: async (kept) => ({ entry: kept }),
      recordsOf: async () => ({ gone: 'its journal is not there' }),
      target: async () => ({ query, queryMore: vi.fn() }) as unknown as PagedReads,
      onSent,
      ...over,
    } satisfies PanelClone as PanelClone,
  };
}

const rows = {
  objects: [
    { objectApiName: 'Account', rows: [{ Id: ACCOUNT }] },
    { objectApiName: 'Contact', rows: [{ Id: CONTACT }] },
  ],
};

describe('earlierClonesOf', () => {
  it('says when the last clone of the same records began and what it left, its requests counted', async () => {
    const { run, onSent, query } = clone([entry()]);

    expect(await earlierClonesOf(rows, run)).toEqual({
      startedAt: '2026-12-01T10:00:00.000Z',
      objects: [
        { objectApiName: 'Account', count: 1 },
        { objectApiName: 'Contact', count: 1 },
      ],
      asked: true,
    });
    expect(onSent.mock.calls.reduce((sum, [sent]) => sum + Number(sent), 0)).toBe(
      query.mock.calls.length,
    );
  });

  it('says the rows of a call or of a job the last clone got no answer for, those cloned again alone', async () => {
    const OTHER = '001000000000007AAA';
    const lost = {
      idRemapCount: 0,
      idRemapTable: {},
      idRemapCreated: [],
      mayHaveBeenWritten: [{ objectApiName: 'Account', sourceIds: [ACCOUNT, OTHER] }],
    };
    const { run, query } = clone([entry(lost)]);

    // The account asked for again was in it, and nothing was said.
    expect(await earlierClonesOf(rows, run)).toEqual({
      startedAt: '2026-12-01T10:00:00.000Z',
      objects: [],
      mayHold: [{ objectApiName: 'Account', count: 1 }],
      asked: true,
    });
    expect(query).not.toHaveBeenCalled();
    // A removal that went through that clone looked for them.
    const undo = { removedAt: '2026-12-02T10:00:00.000Z' } as ForgeExecutionResult['undo'];
    expect(await earlierClonesOf(rows, clone([entry({ ...lost, undo })]).run)).toBeUndefined();
  });

  it('is asked of a contact an older clone copied, whatever the last one lost of its account', async () => {
    const lost = entry({
      forgeId: 'newer',
      timestamp: '2026-12-02T10:00:10.000Z',
      idRemapCount: 0,
      idRemapTable: {},
      idRemapCreated: [],
      mayHaveBeenWritten: [{ objectApiName: 'Account', sourceIds: [ACCOUNT] }],
    });
    const { run } = clone([lost, entry()], {
      graph: {
        nodes: [
          { objectApiName: 'Contact', level: 0 },
          { objectApiName: 'Account', level: 1 },
        ] as ForgeGraphNode[],
      },
    });

    // The last one alone was told, whose account is not asked for: the clone went on.
    expect(await earlierClonesOf(rows, run)).toEqual({
      startedAt: '2026-12-02T10:00:00.000Z',
      objects: [],
      mayHold: [{ objectApiName: 'Account', count: 1 }],
      asked: true,
      olderRuns: [
        {
          startedAt: '2026-12-01T10:00:00.000Z',
          objects: [
            { objectApiName: 'Account', count: 1 },
            { objectApiName: 'Contact', count: 1 },
          ],
        },
      ],
    });
  });

  describe('of a clone that created nothing and only lost the answer of its calls', () => {
    const SWEPT = { sweptAt: '2026-12-01T11:00:00.000Z', deleted: 0, keptChanged: 0, refused: 0 };
    const lost = (over: Partial<ForgeExecutionResult> = {}): ForgeExecutionResult =>
      entry({
        status: 'failure',
        idRemapCount: 0,
        idRemapTable: {},
        idRemapCreated: [],
        mayHaveBeenWritten: [{ objectApiName: 'Account', sourceIds: [ACCOUNT] }],
        ...over,
      });

    it('is asked until its rows were looked for', async () => {
      const mayHold = [{ objectApiName: 'Account', count: 1 }];

      expect(await earlierClonesOf(rows, clone([lost()]).run)).toMatchObject({ mayHold });
      // Stopped, or cut from an object it had to read: it did not look everywhere.
      for (const short of [{ stopped: true as const }, { notRead: 1 }]) {
        const { run } = clone([lost({ sweep: { ...SWEPT, ...short } })]);
        expect(await earlierClonesOf(rows, run)).toMatchObject({ mayHold });
      }
    });

    it('is not asked once a sweep looked for them, or its calls were read back', async () => {
      expect(await earlierClonesOf(rows, clone([lost({ sweep: SWEPT })]).run)).toBeUndefined();
      expect(await earlierClonesOf(rows, clone([lost({ mayHaveBeenWritten: [] })]).run)).toBe(
        undefined,
      );
    });
  });

  it('looks at no clone between other orgs, nor at what a removal took', async () => {
    const { run, query } = clone([
      entry({ sourceOrgId: 'other' }),
      entry({ targetOrgId: 'other' }),
      entry({ removalLeft: [] }),
    ]);

    expect(await earlierClonesOf(rows, run)).toBeUndefined();
    expect(query).not.toHaveBeenCalled();
  });

  it('reads the ids of a run from its journal, and passes over one whose journal is gone', async () => {
    const gone = entry({ forgeId: 'gone' });
    const kept = entry({ forgeId: 'kept', idRemapTable: undefined, idRemapCreated: undefined });
    const { run } = clone([gone, kept], {
      withIdsOf: async ({ forgeId }) =>
        forgeId === 'gone' ? { gone: 'its journal is not there' } : { entry: entry() },
    });

    expect(await earlierClonesOf(rows, run)).toMatchObject({ asked: true });
  });

  it('is asked of every object by a clone of the whole org, of its root alone by a clone of a record', async () => {
    const contactsOnly = { objects: [{ objectApiName: 'Contact', rows: [{ Id: CONTACT }] }] };
    const { run } = clone([entry()]);

    expect(await earlierClonesOf(contactsOnly, run)).toMatchObject({ asked: false });
    expect(
      await earlierClonesOf(contactsOnly, { ...run, config: { ...run.config, inputMode: 'org' } }),
    ).toMatchObject({ asked: true });
  });

  describe('of a clone made in two parts', () => {
    /** Stopped once its account was written. */
    const stopped = entry({
      forgeId: 'stopped',
      status: 'partial',
      cancelled: true,
      idRemapTable: { [ACCOUNT]: COPY },
      idRemapCreated: [{ objectApiName: 'Account', sourceIds: [ACCOUNT] }],
    });
    /** What went on from it an hour later: the contact, linked to the account of the first part. */
    const wentOn = (over: Partial<ForgeExecutionResult> = {}): ForgeExecutionResult =>
      entry({
        forgeId: 'went-on',
        retryOf: 'stopped',
        timestamp: '2026-12-01T11:00:10.000Z',
        idRemapExisting: [ACCOUNT],
        idRemapCreated: [{ objectApiName: 'Contact', sourceIds: [CONTACT] }],
        ...over,
      });
    const whole = {
      startedAt: '2026-12-01T10:00:00.000Z',
      objects: [
        { objectApiName: 'Account', count: 1 },
        { objectApiName: 'Contact', count: 1 },
      ],
      asked: true,
    };
    /** The plan kept of the first part, once the history dropped it. */
    const plan: ForgeRemovalPlan = {
      forgeId: 'stopped',
      targetOrgId: 'tgt',
      timestamp: stopped.timestamp,
      duration: stopped.duration,
      status: 'partial',
      objects: [{ objectApiName: 'Account', ids: [COPY] }],
      linked: 0,
    };

    it.each([
      ['resumed', { resumed: true as const }],
      ['whose rest was written', {}],
    ])('asks of what both parts left, of one %s', async (_label, how) => {
      const { run } = clone([wentOn(how), stopped]);

      expect(await earlierClonesOf(rows, run)).toEqual(whole);
    });

    it('asks once the history dropped its first part, from the plan kept of it', async () => {
      const { run } = clone([wentOn()], { plans: async () => [plan] });

      expect(await earlierClonesOf(rows, run)).toEqual(whole);
    });

    it('reads the first part from its journal where its plan names one', async () => {
      const recordsOf = vi.fn(async () => ({
        records: [{ objectApiName: 'Account', ids: [COPY] }],
      }));
      const inJournal = { journalId: 'journal-1', part: 0, left: [] };
      const { run } = clone([wentOn()], {
        plans: async () => [{ ...plan, objects: [], inJournal }],
        recordsOf,
      });

      expect(await earlierClonesOf(rows, run)).toEqual(whole);
      expect(recordsOf).toHaveBeenCalledWith(expect.objectContaining({ inJournal }));
    });

    it('is asked nothing once its first part was deleted, what is left coming with it', async () => {
      const { run } = clone([wentOn(), { ...stopped, removalLeft: [] }]);

      expect(await earlierClonesOf(rows, run)).toMatchObject({
        objects: [{ objectApiName: 'Contact', count: 1 }],
        asked: false,
      });
    });

    it('is not hidden by a later clone of another record that shares its account alone', async () => {
      const another = entry({
        forgeId: 'another',
        timestamp: '2026-12-02T10:00:10.000Z',
        idRemapTable: { [CONTACT]: CONTACT_COPY },
        idRemapCreated: [{ objectApiName: 'Contact', sourceIds: [CONTACT] }],
      });
      const { run } = clone([another, wentOn(), stopped]);

      const { asked, ...older } = whole;
      expect(await earlierClonesOf(rows, run)).toEqual({
        startedAt: '2026-12-02T10:00:00.000Z',
        objects: [{ objectApiName: 'Contact', count: 1 }],
        asked,
        olderRuns: [older],
      });
    });

    it('says the rows a part got no answer for, those another part copied since left out', async () => {
      const mayHaveBeenWritten = [{ objectApiName: 'Contact', sourceIds: [CONTACT] }];
      const lost = { ...stopped, mayHaveBeenWritten };

      expect(await earlierClonesOf(rows, clone([lost]).run)).toEqual({
        startedAt: '2026-12-01T10:00:00.000Z',
        objects: [{ objectApiName: 'Account', count: 1 }],
        mayHold: [{ objectApiName: 'Contact', count: 1 }],
        asked: true,
      });
      expect(await earlierClonesOf(rows, clone([wentOn(), lost]).run)).toEqual(whole);
      const again = wentOn({ idRemapTable: {}, idRemapCreated: [], mayHaveBeenWritten });
      expect(await earlierClonesOf(rows, clone([again, stopped]).run)).toMatchObject({
        objects: [{ objectApiName: 'Account', count: 1 }],
        mayHold: [{ objectApiName: 'Contact', count: 1 }],
      });
    });
  });
});
