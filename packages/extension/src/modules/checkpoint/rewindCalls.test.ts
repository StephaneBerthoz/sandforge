import { describe, expect, it, vi } from 'vitest';
import * as z from 'zod';

import { sendUntilAnswered } from '../../core/engine/sameSentTwice.js';
import {
  CallNaming,
  callOnLine,
  countedJobs,
  lastInsertOf,
  RewindCalls,
  type CallOnLine,
  type UnansweredRewindCall,
} from './rewindCalls.js';

const JOB = '750000000000001AAA';
const ID = (n: number): string => `001${String(n).padStart(12, '0')}AAA`;
const AT = (minute: number): string => `2026-10-22T14:${String(minute).padStart(2, '0')}:00.000Z`;

/** The calls no line answers of a journal of `lines`, one a minute, begun by a rewind that names its calls. */
function leftOf(
  lines: Array<{ kind: string } & Record<string, unknown>>,
  names: { calls?: true } = { calls: true },
): UnansweredRewindCall[] {
  const calls = new RewindCalls();
  calls.read({ kind: 'head', at: AT(0), ...names });
  lines.forEach((line, minute) => calls.read({ at: AT(minute + 1), ...line }));
  return calls.left();
}

const deleting = { kind: 'deleting', step: 1, objectApiName: 'Account', ids: [ID(1), ID(2)] };
const call = { doing: 'delete' as const, objectApiName: 'Account', rows: 2 };

describe('the calls a journal answers nowhere', () => {
  it('is the last to go, dated by its own line and named by its job', () => {
    expect(leftOf([deleting, { kind: 'wrote', call }, { kind: 'wrote', job: JOB }])).toEqual([
      { ...call, at: AT(2), job: JOB },
    ]);
  });

  it('is none once a line comes after it: calls go one at a time', () => {
    expect(leftOf([deleting, { kind: 'wrote', call }, { kind: 'wrote' }])).toEqual([]);
    expect(
      leftOf([
        { kind: 'wrote', call },
        { kind: 'deleted', step: 1 },
      ]),
    ).toEqual([]);
    expect(
      leftOf([
        { kind: 'wrote', call },
        { kind: 'wrote', call },
      ]),
    ).toHaveLength(1);
    expect(leftOf([{ kind: 'wrote', call }, { kind: 'end' }])).toEqual([]);
  });

  it('keeps one that broke, and the one its pass stopped during, whatever comes after', () => {
    const broke = { kind: 'wrote', broke: true };
    expect(
      leftOf([
        { kind: 'wrote', call },
        broke,
        { kind: 'deleted', step: 1 },
        { kind: 'wrote', call: { ...call, rows: 1 } },
        { kind: 'resumed', calls: true },
        { kind: 'wrote' },
        { kind: 'end' },
      ]),
    ).toEqual([
      { ...call, at: AT(1) },
      { ...call, rows: 1, at: AT(4) },
    ]);
  });

  it('is not answered by an undo, which wrote nothing of the rewind', () => {
    expect(leftOf([{ kind: 'wrote', call }, { kind: 'linksUndone' }, { kind: 'undo' }])).toEqual([
      { ...call, at: AT(1) },
    ]);
  });

  it('is not answered by what someone changed while it waits', () => {
    const changed = { kind: 'changedAsItWrote', objectApiName: 'Account', ids: [ID(1)] };
    expect(leftOf([{ kind: 'wrote', call }, changed])).toEqual([{ ...call, at: AT(1) }]);
  });

  it('is none of a removal named whose calls had yet to go', () => {
    expect(leftOf([deleting, { kind: 'goingAlong', step: 1 }])).toEqual([]);
  });

  it('is told by the lines of its step in a journal of an earlier version', () => {
    const contacts = { ...deleting, objectApiName: 'Contact', ids: ['003000000000001AAA'] };
    expect(leftOf([deleting, deleting, contacts, { kind: 'goingAlong', step: 1 }], {})).toEqual([
      { ...call, rows: 4, at: AT(2) },
      { ...call, objectApiName: 'Contact', rows: 1, at: AT(3) },
    ]);
    expect(leftOf([deleting, { kind: 'deleted', step: 1 }], {})).toEqual([]);
    expect(leftOf([{ kind: 'deleted', step: 1 }, deleting, deleting], {})[0]?.rows).toBe(4);
  });

  it.each([
    ['bringingBack', 'undelete', true],
    ['givingBack', 'update', true],
    ['recreating', 'insert', false],
  ])('is told by a %s line, right before its %s', (kind, doing, names) => {
    const line = { kind, objectApiName: 'Account', ids: [ID(1)] };
    const wrote = names ? { wrote: [{ objectApiName: 'Account', ids: [ID(1)] }] } : {};
    const left = [{ doing, objectApiName: 'Account', rows: 1, at: AT(2), ...wrote }];
    expect(leftOf([line, line])).toEqual(left);
    expect(leftOf([line, line], {})).toEqual(left);
  });

  it('holds the records an update or an undelete dates anew, those that come back with others too', () => {
    const accounts = { objectApiName: 'Account', ids: [ID(1)] };
    const contacts = { objectApiName: 'Contact', ids: ['003000000000001AAA'] };
    const undelete = { doing: 'undelete', objectApiName: 'Account', rows: 1 };
    const lines = [
      { kind: 'withParent', ...contacts },
      { kind: 'bringingBack', ...accounts },
      { kind: 'wrote', call: undelete },
    ];
    expect(leftOf(lines)).toEqual([{ ...undelete, at: AT(3), wrote: [accounts, contacts] }]);
    // Answered, they are of no call after it.
    const update = { doing: 'update', objectApiName: 'Account', rows: 2 };
    expect(leftOf([...lines, { kind: 'wrote' }, { kind: 'wrote', call: update }])).toEqual([
      { ...update, at: AT(5) },
    ]);
  });

  it('is told by the links about to go or to change', () => {
    const links = [{ Id: '06A000000000001AAA' }];
    expect(leftOf([{ kind: 'unlinking', links }])).toMatchObject([
      { doing: 'delete', objectApiName: 'ContentDocumentLink', rows: 1 },
    ]);
    expect(leftOf([{ kind: 'linksUpdating', links }])).toMatchObject([{ doing: 'update' }]);
  });

  it('gives the last insert of records, not of links', () => {
    const insert = { doing: 'insert' as const, objectApiName: 'Contact', rows: 3, at: AT(1) };
    const links = { ...insert, objectApiName: 'ContentDocumentLink', at: AT(3) };
    expect(lastInsertOf([insert, { ...insert, at: AT(2) }, links])).toEqual({
      objectApiName: 'Contact',
      rows: 3,
      at: AT(2),
    });
    expect(lastInsertOf([{ ...call, at: AT(1) }, links])).toBeUndefined();
  });
});

describe('naming the calls', () => {
  const org = () => ({
    version: '60.0',
    update: vi.fn(async (_object: string, _rows: unknown[]): Promise<unknown> => []),
    create: vi.fn(async (_object: string, _rows: unknown[]): Promise<unknown> => []),
    destroy: vi.fn(async (_object: string, _ids: string[]): Promise<unknown> => []),
    bulkDestroy: vi.fn(
      async (
        _object: string,
        _ids: readonly string[],
        _signal?: AbortSignal,
        opened?: (job: string) => Promise<void>,
      ) => {
        await opened?.(JOB);
        return { kind: 'untouched' as const, reason: 'not closed' };
      },
    ),
  });
  /** What is written of each call, and how many were answered. */
  const naming = (write: (line: CallOnLine) => Promise<void> = async () => undefined) => {
    const lines: CallOnLine[] = [];
    const answered = vi.fn();
    const names = new CallNaming(async (line) => {
      lines.push(line);
      await write(line);
    }, answered);
    return { lines, answered, names };
  };

  it('names each write before it goes, and leaves the reads as they are', async () => {
    const { lines, answered, names } = naming();
    const under = org();
    under.destroy.mockImplementationOnce(async () => {
      expect(lines).toEqual([{ call }]);
      return [];
    });
    const over = names.over(under);

    await over.destroy('Account', [ID(1), ID(2)]);
    await over.update('Account', [{ Id: ID(1) }]);
    await over.create('Contact', [{ LastName: 'Two' }]);

    expect(lines).toEqual([
      { call },
      { call: { doing: 'update', objectApiName: 'Account', rows: 1 } },
      { call: { doing: 'insert', objectApiName: 'Contact', rows: 1 } },
    ]);
    expect(answered).toHaveBeenCalledTimes(3);
    expect(over.version).toBe('60.0');
    expect(names.unanswered).toBe(false);
  });

  it('names one again each time the network breaks it and it goes again: its last line dates it', async () => {
    const { lines, names } = naming();
    const under = org();
    const lost = Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
    under.destroy.mockImplementationOnce(() => {
      let sends = 0;
      return sendUntilAnswered(
        async () => {
          if (++sends < 3) throw lost;
          expect(lines).toEqual([{ call }, { call }, { call }]);
          return [];
        },
        { sameTwice: true, wait: async () => undefined },
      );
    });

    await names.over(under).destroy('Account', [ID(1), ID(2)]);

    expect(lines).toEqual([{ call }, { call }, { call }]);
    // One call all the same, with the records an update or an undelete dates anew.
    const update = { doing: 'update', objectApiName: 'Account', rows: 1 };
    const accounts = { objectApiName: 'Account', ids: [ID(1)] };
    const sent = { kind: 'wrote', call: update };
    expect(leftOf([{ kind: 'givingBack', ...accounts }, sent, sent])).toEqual([
      { ...update, at: AT(3), wrote: [accounts] },
    ]);
  });

  it('says beside an update the fields it fills and a digest of what it sends each record, never a value', async () => {
    const { lines, names } = naming();
    const records = [
      { Id: ID(1), Name: 'Quorvath', Phone: '0102030405' },
      { Id: ID(2), Name: 'Quorvath' },
    ];

    await names.over(org()).update('Account', records);

    // Made under the key of the machine, which the line does not hold: people typed these values.
    const digest = expect.stringMatching(/^k[\w-]{43}$/) as string;
    expect(lines).toEqual([
      {
        call: { doing: 'update', objectApiName: 'Account', rows: 2 },
        sent: [
          { fields: ['Name', 'Phone'], records: [[ID(1), digest]] },
          { fields: ['Name'], records: [[ID(2), digest]] },
        ],
      },
    ]);
    expect(JSON.stringify(lines)).not.toMatch(/Quorvath|0102030405/);
    // Sent again, its line has the call alone: what it sent is the first one's.
    const [{ sent }] = lines as Array<{ sent: unknown }>;
    const { call: update } = lines[0] as { call: { objectApiName: string } };
    const accounts = { objectApiName: 'Account', ids: [ID(1), ID(2)] };
    expect(
      leftOf([
        { kind: 'givingBack', ...accounts },
        { kind: 'wrote', call: update, sent },
        { kind: 'wrote', call: update },
      ]),
    ).toEqual([{ ...update, at: AT(3), wrote: [accounts], sent }]);
  });

  it('reads as one that says nothing of what it sent a line whose digests do not read', () => {
    const line = z.object(callOnLine).parse({ call, sent: [{ fields: 'Name' }] });
    expect(line).toEqual({ call });
  });

  it('names a job by its Id before the org has its records', async () => {
    const { lines, names } = naming();
    const opened = vi.fn(async () => undefined);

    await names.over(org()).bulkDestroy('Account', [ID(1), ID(2)], undefined, opened);

    expect(lines).toEqual([{ call }, { job: JOB }]);
    expect(opened).toHaveBeenCalledWith(JOB);
  });

  it('names a job no more than once: closed again, it is the job its line names', async () => {
    const { lines, names } = naming();
    const under = org();
    const neverSent = Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' });
    under.bulkDestroy.mockImplementationOnce(async (_object, _ids, _signal, opened) => {
      await opened?.(JOB);
      let sends = 0;
      return sendUntilAnswered(
        async () => {
          if (++sends < 2) throw neverSent;
          return { kind: 'answered', results: [] } as never;
        },
        { sameTwice: true, wait: async () => undefined },
      );
    });

    await names.over(under).bulkDestroy('Account', [ID(1), ID(2)]);

    expect(lines).toEqual([{ call }, { job: JOB }]);
    expect(leftOf(lines.map((line) => ({ kind: 'wrote', ...line })))).toEqual([
      { ...call, at: AT(1), job: JOB },
    ]);
  });

  it('does not send a call the disk would not take', async () => {
    const { names } = naming(async () => {
      throw new Error('ENOSPC: no space left on device');
    });
    const under = org();

    await expect(names.over(under).destroy('Account', [ID(1)])).rejects.toThrow('ENOSPC');
    expect(under.destroy).not.toHaveBeenCalled();
  });

  it('says a call broke once it was out, and holds what its delete may have taken', async () => {
    const { lines, answered, names } = naming();
    const under = org();
    under.destroy.mockRejectedValueOnce(new Error('socket hang up'));

    await expect(names.over(under).destroy('Account', [ID(1)])).rejects.toThrow('socket hang up');

    expect(lines.at(-1)).toEqual({ broke: true });
    expect(answered).not.toHaveBeenCalled();
    expect(names.unanswered).toBe(true);
    expect(names.mayHaveDeleted(ID(1).slice(0, 15))).toBe(true);
    expect(names.mayHaveDeleted(ID(2))).toBe(false);
  });

  it('takes a call the org refused, or never had, for answered', async () => {
    const { lines, answered, names } = naming();
    const under = org();
    under.update.mockRejectedValueOnce(
      Object.assign(new Error('getaddrinfo ENOTFOUND'), { code: 'ENOTFOUND' }),
    );

    await expect(names.over(under).update('Account', [{ Id: ID(1) }])).rejects.toThrow('ENOTFOUND');

    expect(lines).toHaveLength(1);
    expect(answered).toHaveBeenCalledTimes(1);
    expect(names.unanswered).toBe(false);
  });

  it('takes a job that threw for one the org runs on, whatever it threw', async () => {
    const { lines, names } = naming();
    const under = org();
    under.bulkDestroy.mockRejectedValueOnce(new Error('INVALID_SESSION_ID: Session expired'));

    await expect(names.over(under).bulkDestroy('Account', [ID(1)])).rejects.toThrow('INVALID');

    expect(lines.at(-1)).toEqual({ broke: true });
    expect(names.mayHaveDeleted(ID(1))).toBe(true);
  });
});

describe('countedJobs', () => {
  it('counts each request of the read of a job', async () => {
    const job = {
      check: async () => ({ state: 'JobComplete' }),
      getSuccessfulResults: async () => [],
      abort: async () => undefined,
    };
    let requests = 0;
    const jobs = countedJobs({ bulk2: { job: () => job } }, (one) => {
      requests++;
      return one();
    });

    const read = jobs.bulk2.job('ingest', { id: JOB });
    await read.check();
    await read.getSuccessfulResults();
    await read.abort();

    expect(requests).toBe(3);
  });
});
