import { describe, expect, it } from 'vitest';
import { callsLeftOpen } from './callsLeftOpen.js';
import type { ForgeRunJournal } from './ForgeRunJournal.js';

/** Journals whose run `forge-1` left a call of two leads open, answered as `over` says. */
function journals(over: Partial<ForgeRunJournal> = {}): ForgeRunJournal {
  return {
    lastEnd: async () => ({ forgeId: 'forge-1' }),
    pathOf: (journalId: string) => `/runs/${journalId}.jsonl`,
    calledObjectsAt: () => ['Lead'],
    openCallsAt: (_file: string, named: ReadonlySet<string> = new Set()) => [
      {
        objectApiName: 'Lead',
        rows: ['row-1', 'row-2'].filter((id) => !named.has(id)).length,
        at: '2026-12-01T10:00:00.000Z',
      },
    ],
    ...over,
  } as unknown as ForgeRunJournal;
}

const RUN = { forgeId: 'forge-1', journalId: 'j1' };
const LOST = [{ objectApiName: 'Case', sourceIds: ['a', 'b', 'c'] }];

describe('callsLeftOpen', () => {
  it('names the object of the call a run was stopped during, and its rows', async () => {
    expect(await callsLeftOpen(RUN, journals())).toMatchObject({
      calledObjects: ['Lead'],
      unansweredRows: [{ objectApiName: 'Lead', rows: 2 }],
    });
  });

  it('counts no more a row whose record the target was found to hold', async () => {
    const found = { ...RUN, idRemapTable: { 'row-1': '00Q000000000001AAA' } };

    expect((await callsLeftOpen(found, journals())).unansweredRows).toMatchObject([{ rows: 1 }]);
  });

  it('adds the object of an upsert the run alone tells of, never its rows twice', async () => {
    const lost = [...LOST, { objectApiName: 'lead', sourceIds: ['row-1', 'row-2'] }];

    expect(await callsLeftOpen({ ...RUN, mayHaveBeenWritten: lost }, journals())).toMatchObject({
      calledObjects: ['Lead', 'Case'],
      unansweredRows: [
        { objectApiName: 'Lead', rows: 2 },
        { objectApiName: 'Case', rows: 3 },
      ],
    });
  });

  it.each([
    ['names no call open', journals({ calledObjectsAt: () => [] })],
    [
      'was written last by another part of the run',
      journals({ lastEnd: async () => ({ forgeId: 'forge-2' }) } as never),
    ],
    [
      'cannot be read',
      journals({
        calledObjectsAt: () => {
          throw new Error('EACCES');
        },
      }),
    ],
    ['is not kept', undefined],
  ])('takes the run at its word when its journal %s', async (_when, kept) => {
    expect(await callsLeftOpen({ ...RUN, mayHaveBeenWritten: LOST }, kept)).toEqual({
      calledObjects: ['Case'],
      unansweredRows: [{ objectApiName: 'Case', rows: 3 }],
    });
    expect(await callsLeftOpen(RUN, kept)).toEqual({});
  });
});
