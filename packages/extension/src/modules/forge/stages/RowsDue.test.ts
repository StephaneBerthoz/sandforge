import { describe, expect, it, vi } from 'vitest';
import type { ForgeWriteBoundary } from '../ForgeExecutor.js';
import { rowsLeftKept, RowsDue } from './RowsDue.js';

const id = (prefix: string, n: number): string => `${prefix}S${String(n).padStart(11, '0')}AAA`;
const ACCOUNT = id('001', 1);
const DEALS = [1, 2, 3].map((n) => id('006', n));

/** What a source answers that holds `held`, and the statements it was sent. */
function sourceHolding(...held: string[]) {
  const sent: string[] = [];
  const read = async (_object: string, soql: string) => {
    sent.push(soql);
    return held.filter((one) => soql.includes(one)).map((Id) => ({ Id }));
  };
  return { sent, read };
}

const notArchived = (): boolean => false;
const written = (...ids: string[]) => {
  const inTarget = new Set(ids);
  return (one: string): boolean => inTarget.has(one);
};

/** What the gate of a run lets through. */
const atTheGate = (object: string, ...ids: string[]): ForgeWriteBoundary['objects'] => [
  { objectApiName: object, rows: ids.map((Id) => ({ Id })) } as never,
];

describe('the rows a clone taken up was still to write', () => {
  it('names those the source no longer holds, and asks it of those not read alone', async () => {
    const due = new RowsDue([{ objectApiName: 'Opportunity', sourceIds: DEALS }], written());
    due.read(DEALS[0]);
    const { sent, read } = sourceHolding();

    const [report, ...others] = await due.reports(read, notArchived);

    expect(others).toEqual([]);
    expect(sent).toEqual([`SELECT Id FROM Opportunity WHERE Id IN ('${DEALS[1]}', '${DEALS[2]}')`]);
    expect(report).toMatchObject({
      objectApiName: 'Opportunity',
      stage: 'scope',
      failedCount: 0,
      goneFromSource: { rows: 2, ids: [DEALS[1], DEALS[2]] },
    });
    expect(report.samples[0].messages).toEqual([
      '2 Opportunity records this run was still to write are no longer in the source org, or the ' +
        `user connected there no longer sees them: they are not copied (${DEALS[1]}, ${DEALS[2]}). ` +
        'Restored from its recycle bin, they go in when the run is taken up or retried.',
    ]);
  });

  it('asks nothing of a run whose every row was read, or written since', async () => {
    const due = new RowsDue(
      [{ objectApiName: 'Opportunity', sourceIds: DEALS }],
      written(DEALS[1], DEALS[2]),
    );
    due.read(DEALS[0]);
    const { sent, read } = sourceHolding();

    expect(await due.reports(read, notArchived)).toEqual([]);
    expect(sent).toEqual([]);
  });

  it('takes a row there still for a note, which costs the run nothing', async () => {
    const due = new RowsDue([{ objectApiName: 'Opportunity', sourceIds: DEALS }], written());

    const reports = await due.reports(sourceHolding(DEALS[0], DEALS[1]).read, notArchived);

    expect(reports).toHaveLength(2);
    expect(reports[0].goneFromSource).toEqual({ rows: 1, ids: [DEALS[2]] });
    expect(reports[1].goneFromSource).toBeUndefined();
    expect(reports[1].samples[0].messages[0]).toBe(
      '2 Opportunity records this run was still to write are in the source org, and no longer ' +
        `among those it reads: they are not copied (${DEALS[0]}, ${DEALS[1]}).`,
    );
  });

  it('leaves the recycle bin out of an object read with its archived rows', async () => {
    const task = id('00T', 1);
    const due = new RowsDue([{ objectApiName: 'Task', sourceIds: [task] }], written());
    const { sent, read } = sourceHolding();

    await due.reports(read, (object) => object === 'Task');

    expect(sent).toEqual([`SELECT Id FROM Task WHERE Id IN ('${task}') AND IsDeleted = false`]);
  });

  it('says the record the clone starts from with the rows of its object, once', async () => {
    const other = id('001', 2);
    const due = new RowsDue([{ objectApiName: 'Account', sourceIds: [other] }], written());
    due.startedFromGone('Account', [ACCOUNT]);

    const reports = await due.reports(sourceHolding().read, notArchived);

    expect(reports).toHaveLength(1);
    expect(reports[0].goneFromSource).toEqual({ rows: 1, ids: [other], startedFrom: [ACCOUNT] });
    expect(reports[0].samples[0].messages[0]).toBe(
      '1 Account record this clone starts from is no longer in the source org, or the user ' +
        'connected there no longer sees it: what is left to copy of it, and of what was deleted ' +
        `with it, is not copied (${ACCOUNT}). Restored from its recycle bin, it is read again ` +
        'when the run is taken up or retried.',
    );
  });

  it('takes the rows of an object the user no longer sees for gone', async () => {
    const due = new RowsDue([{ objectApiName: 'Opportunity', sourceIds: DEALS }], written());
    const read = vi.fn(async () => {
      throw Object.assign(new Error("sObject type 'Opportunity' is not supported."), {
        errorCode: 'INVALID_TYPE',
      });
    });

    const [report] = await due.reports(read, notArchived);

    expect(report.goneFromSource?.rows).toBe(3);
  });

  it('says nothing of rows over a call cut: the run stops on it, and writes nothing', async () => {
    const due = new RowsDue([{ objectApiName: 'Opportunity', sourceIds: DEALS }], written());
    const read = async (): Promise<never> => {
      throw Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
    };

    await expect(due.reports(read, notArchived)).rejects.toThrow('socket hang up');
  });

  it('says of a run retried how many rows its entry does not name', async () => {
    const due = new RowsDue(
      [{ objectApiName: 'Opportunity', sourceIds: [DEALS[0]], more: 40 }],
      written(DEALS[0]),
    );

    const [note, ...others] = await due.reports(sourceHolding().read, notArchived);

    expect(others).toEqual([]);
    expect(note.goneFromSource).toBeUndefined();
    expect(note.samples[0].messages[0]).toContain('left 40 more Opportunity records to write');
  });

  it('names two hundred of many, and counts them all', async () => {
    const many = Array.from({ length: 450 }, (_, n) => id('003', n));
    const due = new RowsDue([{ objectApiName: 'Contact', sourceIds: many }], written());

    const [report] = await due.reports(sourceHolding().read, notArchived);

    expect(report.goneFromSource?.rows).toBe(450);
    expect(report.goneFromSource?.ids).toHaveLength(200);
  });
});

describe('the rows a run leaves to the one that goes on from it', () => {
  it('are those of its gate no copy was made of, kept in its journal before the first is sent', () => {
    const owesRows = vi.fn();
    const due = new RowsDue([], written(DEALS[0]));

    due.toWrite([...atTheGate('Opportunity', ...DEALS), ...atTheGate('Task')], { owesRows });

    expect(owesRows.mock.calls).toEqual([['Opportunity', DEALS]]);
    expect(due.left()).toEqual({
      rowsLeft: [{ objectApiName: 'Opportunity', sourceIds: [DEALS[1], DEALS[2]] }],
    });
  });

  it('hold those it found gone, for the run after it to look for them again', () => {
    const due = new RowsDue([{ objectApiName: 'Opportunity', sourceIds: [DEALS[0]] }], written());
    due.toWrite(atTheGate('Opportunity', DEALS[1]), undefined);

    expect(due.left()).toEqual({
      rowsLeft: [{ objectApiName: 'Opportunity', sourceIds: [DEALS[0], DEALS[1]] }],
    });
  });

  it('are none once every row is in', () => {
    const due = new RowsDue([], written(...DEALS));
    due.toWrite(atTheGate('Opportunity', ...DEALS), undefined);

    expect(due.left()).toEqual({});
  });

  it('are kept in the history up to its bound, each object with how many more it left', () => {
    expect(
      rowsLeftKept(
        [
          { objectApiName: 'Account', sourceIds: [ACCOUNT] },
          { objectApiName: 'Opportunity', sourceIds: DEALS },
          { objectApiName: 'Task', sourceIds: [id('00T', 1)] },
        ],
        2,
      ),
    ).toEqual({
      rowsLeft: [
        { objectApiName: 'Account', sourceIds: [ACCOUNT] },
        { objectApiName: 'Opportunity', sourceIds: [DEALS[0]], more: 2 },
        { objectApiName: 'Task', sourceIds: [], more: 1 },
      ],
    });
    expect(rowsLeftKept([], 2)).toEqual({});
    expect(rowsLeftKept(undefined, 2)).toEqual({});
  });
});
