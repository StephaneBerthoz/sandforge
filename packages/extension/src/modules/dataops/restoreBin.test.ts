import { describe, expect, it, vi } from 'vitest';

import type { Connection } from 'jsforce';
import { PartsBroughtBack, bringBackDeleted, parentsAmong } from './restoreBin.js';

async function* batchesOf(...ids: string[][]): AsyncGenerator<Array<{ Id: string }>> {
  for (const batch of ids) yield batch.map((Id) => ({ Id }));
}

/** An org whose recycle bin holds `bin`; it refuses to give `stuck` back. */
function orgOf(bin: string[], stuck: string[] = []) {
  const query = vi.fn(async (soql: string, _options?: unknown) => ({
    records: bin.filter((id) => soql.includes(`'${id}'`)).map((Id) => ({ Id })),
  }));
  const undelete = vi.fn(async (ids: string[]) =>
    ids.map((id) => ({ id, success: !stuck.includes(id) })),
  );
  const conn = { query, soap: { undelete } } as unknown as Pick<Connection, 'query' | 'soap'>;
  return { query, undelete, conn };
}

const parentLookup = (...referenceTo: string[]) => ({ fields: [{ referenceTo }] });

describe('parentsAmong', () => {
  it('names, of the objects of a backup, those each points at, whatever the case they are asked in', async () => {
    const describes = vi.fn(async (name: string) => {
      if (name === 'contact') return parentLookup('Account', 'Contact', 'User');
      if (name === 'Gone__c') throw new Error('NOT_FOUND');
      return { fields: [{ referenceTo: null }, {}] };
    });
    expect(await parentsAmong(['contact', 'Account', 'Gone__c'], describes)).toEqual(
      new Map([
        ['contact', new Set(['account'])],
        ['account', new Set()],
        ['gone__c', new Set()],
      ]),
    );
  });

  it('asks nothing of the org for a backup of one object', async () => {
    const describes = vi.fn();
    expect(await parentsAmong(['Contact'], describes)).toEqual(new Map([['contact', new Set()]]));
    expect(describes).not.toHaveBeenCalled();
  });
});

describe('PartsBroughtBack', () => {
  const parents = new Map([
    ['casecomment', new Set(['case'])],
    ['case', new Set(['contact', 'account'])],
    ['contact', new Set(['account'])],
    // An org's own lookup may close a circle.
    ['account', new Set(['contact'])],
    ['lead', new Set<string>()],
  ]);
  const part = (objectApiName: string, slice = 1) => ({ objectApiName, slice });

  it('brings a part back after every part of what it points at, however far up, each once', async () => {
    const parts = [
      part('CaseComment'),
      part('Lead'),
      part('Case'),
      part('Case', 2),
      part('Account'),
    ];
    const order: string[] = [];
    const back = new PartsBroughtBack(parts, parents, async (p) => {
      order.push(`${p.objectApiName} ${p.slice}`);
      return 1;
    });
    await back.before(parts[0]);
    expect(order).toEqual(['Account 1', 'Case 1', 'Case 2', 'CaseComment 1']);
    for (const p of parts) await back.before(p);
    expect(order).toEqual([...order.slice(0, 4), 'Lead 1']);
    expect(back.total).toBe(5);
  });

  it('ends on two objects that point at each other', async () => {
    const parts = [part('Contact'), part('Account')];
    const order: string[] = [];
    const back = new PartsBroughtBack(parts, parents, async (p) => {
      order.push(p.objectApiName);
      return 0;
    });
    await back.before(parts[0]);
    expect(order).toEqual(['Account', 'Contact']);
  });
});

describe('bringBackDeleted', () => {
  const hooks = () => ({ stopped: () => false, log: vi.fn() });

  it('asks for the deleted records alone, and counts those the bin gave back', async () => {
    const { conn, query, undelete } = orgOf(['b', 'c'], ['c']);
    expect(await bringBackDeleted(conn, 'Contact', batchesOf(['a', 'b'], ['c']), hooks())).toBe(1);
    expect(query).toHaveBeenCalledTimes(2);
    expect(query.mock.calls[0][1]).toEqual({ scanAll: true });
    expect(undelete.mock.calls).toEqual([[['b', 'c']]]);
  });

  it('leaves an object whose deleted rows cannot be read to the write, and says why', async () => {
    const { conn, query, undelete } = orgOf([]);
    query.mockRejectedValueOnce(new Error('INVALID_TYPE'));
    const told = hooks();
    expect(await bringBackDeleted(conn, 'Contact', batchesOf(['a']), told)).toBe(0);
    expect(told.log).toHaveBeenCalledWith(expect.stringContaining('INVALID_TYPE'));
    expect(undelete).not.toHaveBeenCalled();
  });

  it('says the records of each call before it goes, and brings none back when that fails', async () => {
    const { conn, undelete } = orgOf(['a', 'b']);
    const before = vi.fn(async (ids: readonly string[]) => {
      expect(undelete).not.toHaveBeenCalled();
      if (ids.includes('b')) throw new Error('ENOSPC');
    });
    await expect(
      bringBackDeleted(conn, 'Contact', batchesOf(['a', 'b']), { ...hooks(), before }),
    ).rejects.toThrow('ENOSPC');
    expect(before).toHaveBeenCalledWith(['a', 'b']);
    expect(undelete).not.toHaveBeenCalled();
  });

  it('brings nothing back once stopped', async () => {
    const { conn, undelete } = orgOf(['a']);
    const stopped = { stopped: () => true, log: vi.fn() };
    expect(await bringBackDeleted(conn, 'Contact', batchesOf(['a']), stopped)).toBe(0);
    expect(undelete).not.toHaveBeenCalled();
  });
});
