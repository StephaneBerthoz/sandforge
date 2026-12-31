import { describe, expect, it, vi } from 'vitest';

import type { Connection } from 'jsforce';
import { emptyCounts } from '../audit/auditTrail.js';
import { NOT_UNDELETABLE_WORDS } from '../../core/removal/recycleBin.js';
import { BackFromTheBin, PartsBroughtBack, parentsAmong } from './restoreBin.js';

/** A record in a recycle bin; `along`, the record it was deleted with, which its lookup names. */
interface Binned {
  object: string;
  id: string;
  along?: string;
}

/**
 * An org whose recycle bin holds `bin`: a record deleted along with another
 * comes back with it alone, never at its own Id, and one of `stuck` stays.
 */
function orgOf(bin: Binned[], stuck: string[] = []) {
  const query = vi.fn(async (soql: string, _options?: unknown) => {
    const object = / FROM (\w+) /.exec(soql)?.[1];
    const byId = soql.includes(' Id IN (');
    const held = bin.filter(
      (row) => row.object === object && (!byId || soql.includes(`'${row.id}'`)),
    );
    return { records: held.map(({ id, along }) => ({ Id: id, ParentId: along ?? null })) };
  });
  const undelete = vi.fn(async (ids: string[]) =>
    ids.map((id) => {
      const row = bin.find((held) => held.id === id);
      if (!row || row.along !== undefined || stuck.includes(id)) return { id, success: false };
      for (const back of bin.filter((held) => held === row || held.along === id)) {
        bin.splice(bin.indexOf(back), 1);
      }
      return { id, success: true };
    }),
  );
  const conn = { query, soap: { undelete } } as unknown as Pick<
    Connection,
    'query' | 'queryMore' | 'soap'
  >;
  return { query, undelete, conn };
}

/** A part of a backup, and the records it holds, two hundred a batch. */
interface Part {
  objectApiName: string;
  slice: number;
  ids: string[];
}

const part = (objectApiName: string, ids: string[] = [], slice = 1): Part => ({
  objectApiName,
  slice,
  ids,
});

async function* batchesOf(ids: string[]): AsyncGenerator<Array<{ Id: string }>> {
  for (let at = 0; at < ids.length; at += 200) {
    yield ids.slice(at, at + 200).map((Id) => ({ Id }));
  }
}

/** What a restore gives and is told: the records it was told of before, and of those back. */
function binOf(stopped: () => boolean = () => false) {
  return {
    recordsOf: vi.fn(async ({ ids }: Part) => (ids.length > 0 ? batchesOf(ids) : undefined)),
    stopped,
    log: vi.fn(),
    before: vi.fn(async (_object: string, _ids: readonly string[]) => undefined as void),
    back: vi.fn(),
    unsure: vi.fn(),
  };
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

  it('puts an email before the task it points at, which comes back with it', async () => {
    const describes = async (name: string) =>
      name === 'EmailMessage' ? parentLookup('Case', 'Task') : parentLookup('Contact', 'Case');
    expect(await parentsAmong(['Task', 'EmailMessage', 'Case'], describes)).toEqual(
      new Map([
        ['task', new Set(['case', 'emailmessage'])],
        ['emailmessage', new Set(['case'])],
        ['case', new Set()],
      ]),
    );
    expect((await parentsAmong(['Task', 'Case'], describes)).get('task')).toEqual(
      new Set(['case']),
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

  it('brings a part back after every part of what it points at, however far up, each once', async () => {
    const parts = [
      part('CaseComment', ['m1']),
      part('Lead', ['l1']),
      part('Case', ['c1']),
      part('Case', ['c2'], 2),
      part('Account', ['a1']),
    ];
    const { conn, undelete } = orgOf(
      parts.map(({ objectApiName, ids: [id] }) => ({ object: objectApiName, id: String(id) })),
    );
    const back = new PartsBroughtBack(conn, parts, parents, binOf());
    const brought = (): string[] => undelete.mock.calls.flatMap(([ids]) => ids);
    await back.before(parts[0]);
    expect(brought()).toEqual(['a1', 'c1', 'c2', 'm1']);
    for (const p of parts) await back.before(p);
    expect(brought()).toEqual(['a1', 'c1', 'c2', 'm1', 'l1']);
  });

  it('ends on two objects that point at each other', async () => {
    const parts = [part('Contact', ['p1']), part('Account', ['a1'])];
    const { conn, undelete } = orgOf([
      { object: 'Contact', id: 'p1' },
      { object: 'Account', id: 'a1' },
    ]);
    await new PartsBroughtBack(conn, parts, parents, binOf()).before(parts[0]);
    expect(undelete.mock.calls).toEqual([[['a1']], [['p1']]]);
  });

  it('says why a record of an object Salesforce never restores on its own stays deleted', async () => {
    const RELATION = 'AccountContactRelation';
    const parts = [part(RELATION, ['r1', 'r2'])];
    const { conn, undelete } = orgOf([
      { object: RELATION, id: 'r1' },
      { object: RELATION, id: 'r2' },
    ]);
    undelete.mockImplementation(async (ids) =>
      ids.map((id) => ({
        id,
        success: false,
        errors: [
          {
            statusCode: 'CANNOT_INSERT_UPDATE_ACTIVATE_ENTITY',
            message: 'Entity type is not undeletable',
          },
        ],
      })),
    );
    const bin = binOf();
    await new PartsBroughtBack(conn, parts, new Map(), bin).before(parts[0]);
    expect(bin.back).not.toHaveBeenCalled();
    expect(bin.log.mock.calls).toEqual([
      [`[WARN] Rollback on ${RELATION}: 2 record(s) stay deleted — ${NOT_UNDELETABLE_WORDS}`],
    ]);
  });

  it('asks for the deleted records alone, and tells those the bin gave back', async () => {
    const ids = Array.from({ length: 201 }, (_, i) => `p${String(i).padStart(3, '0')}`);
    const contacts = part('Contact', ids);
    const { conn, query, undelete } = orgOf(
      [
        { object: 'Contact', id: 'p001' },
        { object: 'Contact', id: 'p200' },
      ],
      ['p200'],
    );
    const bin = binOf();
    await new PartsBroughtBack(conn, [contacts], new Map(), bin).before(contacts);
    // One read a batch of the backup, and none more: nothing points at them.
    expect(query).toHaveBeenCalledTimes(2);
    expect(query.mock.calls[0][1]).toEqual({ scanAll: true });
    expect(undelete.mock.calls).toEqual([[['p001', 'p200']]]);
    expect(bin.back.mock.calls).toEqual([['Contact', ['p001']]]);
    expect(bin.unsure).not.toHaveBeenCalled();
  });

  it('counts the records deleted along with a parent, which come back with it unasked', async () => {
    const parts = [part('Contact', ['p1', 'p2', 'p3']), part('Account', ['a1'])];
    const { conn, undelete } = orgOf([
      { object: 'Contact', id: 'p1', along: 'a1' },
      { object: 'Contact', id: 'p2' },
      { object: 'Account', id: 'a1' },
    ]);
    const bin = binOf();
    // Told before the call that brings them back: a masking left open is to
    // mask again what comes back with an account, as what is asked for.
    bin.before.mockImplementation(async (object) => {
      if (object === 'Contact') expect(undelete).not.toHaveBeenCalled();
    });

    await new PartsBroughtBack(conn, parts, parents, bin).before(parts[0]);

    expect(undelete.mock.calls).toEqual([[['a1']], [['p2']]]);
    expect(bin.back.mock.calls).toEqual([
      ['Account', ['a1']],
      ['Contact', ['p1']],
      ['Contact', ['p2']],
    ]);
    // Each once.
    expect(bin.before.mock.calls).toEqual([
      ['Contact', ['p1', 'p2']],
      ['Account', ['a1']],
    ]);
  });

  it('brings a task back with the email it went with before its values are written, and counts it', async () => {
    const parts = [part('Task', ['t1', 't2']), part('EmailMessage', ['e1'])];
    const { conn, undelete } = orgOf([
      { object: 'Task', id: 't1', along: 'e1' },
      { object: 'Task', id: 't2' },
      { object: 'EmailMessage', id: 'e1' },
    ]);
    const bin = binOf();
    const below = await parentsAmong(['Task', 'EmailMessage'], async (name) =>
      name === 'EmailMessage' ? parentLookup('Task') : parentLookup('Contact'),
    );

    await new PartsBroughtBack(conn, parts, below, bin).before(parts[0]);

    expect(undelete.mock.calls).toEqual([[['e1']], [['t2']]]);
    expect(bin.back.mock.calls).toEqual([
      ['EmailMessage', ['e1']],
      ['Task', ['t1']],
      ['Task', ['t2']],
    ]);
  });

  it('counts those a parent brought back that were refused before it, of two objects that point at each other', async () => {
    // Asked for first, as the account points at them too: the bin gives back
    // the one deleted apart, and refuses the two that went with the account.
    const parts = [part('Account', ['a1']), part('Contact', ['p1', 'p2', 'p3'])];
    const { conn, undelete } = orgOf([
      { object: 'Contact', id: 'p1', along: 'a1' },
      { object: 'Contact', id: 'p2', along: 'a1' },
      { object: 'Contact', id: 'p3' },
      { object: 'Account', id: 'a1' },
    ]);
    const bin = binOf();

    await new PartsBroughtBack(conn, parts, parents, bin).before(parts[0]);

    expect(undelete.mock.calls).toEqual([[['p1', 'p2', 'p3']], [['a1']]]);
    // Each once, whichever call brought it back.
    expect(bin.back.mock.calls).toEqual([
      ['Contact', ['p3']],
      ['Account', ['a1']],
      ['Contact', ['p1', 'p2']],
    ]);
    expect(bin.before.mock.calls).toEqual([
      ['Account', ['a1']],
      ['Contact', ['p1', 'p2', 'p3']],
    ]);
    expect(bin.unsure).not.toHaveBeenCalled();
  });

  describe('of some slices of a set', () => {
    /** Slices left out of a restore of the accounts alone. */
    const leftOut = (...parts: Part[]) => ({
      parts,
      objects: ['Account', 'Contact'],
      since: '2026-12-01T09:00:00.000Z',
      describe: async () => ({
        fields: [{ name: 'ParentId', referenceTo: ['Account', 'Contact'] }],
      }),
    });

    it('counts, and tells first, those of the slices left out that come back with a parent', async () => {
      const accounts = part('Account', ['a1', 'a2']);
      const { conn, undelete } = orgOf([
        { object: 'Account', id: 'a1' },
        { object: 'Contact', id: 'p1', along: 'a1' },
        { object: 'Contact', id: 'p9', along: 'a9' },
      ]);
      const bin = binOf();
      bin.before.mockImplementation(async () => expect(undelete).not.toHaveBeenCalled());
      const slices = leftOut(part('Contact', ['p1', 'p2', 'p9'], 2));

      await new PartsBroughtBack(conn, [accounts], new Map(), bin, slices).before(accounts);

      // Asked for alone: the restore of the accounts puts no contact back itself.
      expect(undelete.mock.calls).toEqual([[['a1']]]);
      expect(bin.before.mock.calls).toEqual([
        ['Contact', ['p1']],
        ['Account', ['a1']],
      ]);
      expect(bin.back.mock.calls).toEqual([
        ['Account', ['a1']],
        ['Contact', ['p1']],
      ]);
      expect(bin.unsure).not.toHaveBeenCalled();
    });

    it('says it is not sure, and brings back the rest, when the bin of a slice left out is not read', async () => {
      const accounts = part('Account', ['a1']);
      const { conn, query } = orgOf([{ object: 'Account', id: 'a1' }]);
      const answer = query.getMockImplementation()!;
      query.mockImplementation(async (soql: string, options?: unknown) => {
        if (soql.includes(' FROM Contact ')) throw new Error('QUERY_TIMEOUT');
        return answer(soql, options);
      });
      const bin = binOf();
      const slices = leftOut(part('Contact', ['p1'], 2));

      await new PartsBroughtBack(conn, [accounts], new Map(), bin, slices).before(accounts);

      expect(bin.back.mock.calls).toEqual([['Account', ['a1']]]);
      expect(bin.unsure).toHaveBeenCalled();
      expect(bin.log).toHaveBeenCalledWith(expect.stringContaining('QUERY_TIMEOUT'));
    });

    it('asks nothing of the slices left out when it brings no record back', async () => {
      const accounts = part('Account', ['a1']);
      const { conn, query } = orgOf([{ object: 'Contact', id: 'p1' }]);
      const bin = binOf();
      const slices = leftOut(part('Contact', ['p1'], 2));

      await new PartsBroughtBack(conn, [accounts], new Map(), bin, slices).before(accounts);

      expect(query).toHaveBeenCalledTimes(1);
    });
  });

  it('says it is not sure of what came along when it is stopped before it looks', async () => {
    const parts = [part('Contact', ['p1']), part('Account', ['a1'])];
    const { conn, undelete } = orgOf([
      { object: 'Contact', id: 'p1', along: 'a1' },
      { object: 'Account', id: 'a1' },
    ]);
    const bin = binOf(() => undelete.mock.calls.length > 0);

    await new PartsBroughtBack(conn, parts, parents, bin).before(parts[0]);

    expect(bin.back.mock.calls).toEqual([['Account', ['a1']]]);
    expect(bin.unsure).toHaveBeenCalled();
  });

  it('leaves an object whose deleted rows cannot be read to the write, and says why', async () => {
    const contacts = part('Contact', ['p1']);
    const { conn, query, undelete } = orgOf([{ object: 'Contact', id: 'p1' }]);
    query.mockRejectedValueOnce(new Error('INVALID_TYPE'));
    const bin = binOf();
    await new PartsBroughtBack(conn, [contacts], new Map(), bin).before(contacts);
    expect(bin.back).not.toHaveBeenCalled();
    expect(bin.log).toHaveBeenCalledWith(expect.stringContaining('INVALID_TYPE'));
    expect(undelete).not.toHaveBeenCalled();
  });

  it('says the records of each call before it goes, and brings none back when that fails', async () => {
    const contacts = part('Contact', ['p1', 'p2']);
    const { conn, undelete } = orgOf([
      { object: 'Contact', id: 'p1' },
      { object: 'Contact', id: 'p2' },
    ]);
    const bin = binOf();
    bin.before.mockRejectedValue(new Error('ENOSPC'));
    await expect(
      new PartsBroughtBack(conn, [contacts], new Map(), bin).before(contacts),
    ).rejects.toThrow('ENOSPC');
    expect(bin.before.mock.calls).toEqual([['Contact', ['p1', 'p2']]]);
    expect(undelete).not.toHaveBeenCalled();
  });

  it('brings nothing back once stopped, nor for a part the backup holds nothing of', async () => {
    const contacts = part('Contact', ['p1']);
    const { conn, query, undelete } = orgOf([{ object: 'Contact', id: 'p1' }]);
    const bin = binOf(() => true);
    await new PartsBroughtBack(conn, [contacts], new Map(), bin).before(contacts);
    await new PartsBroughtBack(conn, [part('Lead')], new Map(), binOf()).before(part('Lead'));
    expect(query).not.toHaveBeenCalled();
    expect(undelete).not.toHaveBeenCalled();
  });

  it('tells those a call brought back when the next one fails', async () => {
    const ids = Array.from({ length: 201 }, (_, i) => `p${String(i).padStart(3, '0')}`);
    const contacts = part('Contact', ids);
    const { conn, undelete } = orgOf(ids.map((id) => ({ object: 'Contact', id })));
    const answer = undelete.getMockImplementation()!;
    undelete.mockImplementationOnce(answer).mockRejectedValueOnce(new Error('ECONNRESET'));
    const bin = binOf();
    await expect(
      new PartsBroughtBack(conn, [contacts], new Map(), bin).before(contacts),
    ).rejects.toThrow('ECONNRESET');
    expect(bin.back.mock.calls).toEqual([['Contact', ids.slice(0, 200)]]);
  });
});

describe('BackFromTheBin', () => {
  const ID = (n: number): string => `003000000000${String(n).padStart(3, '0')}`;
  const rows = (...n: number[]) => n.map((i) => ({ Id: `${ID(i)}AAA` }));

  it('says nothing of the bin when nothing came back from it', () => {
    const back = new BackFromTheBin();
    back.came('Contact', []);
    expect(back.among('Contact', rows(1, 2), rows(1))).toBe(0);
    expect(back.words(1, 'records ')).toBe('1 records restored');
    expect(back.words(0, 'records ')).toBe('0 records restored');
    expect(back.words(0, '')).toBe('0 restored');
    expect(back.unwrittenWords()).toBe('');
    expect(back.handled(1)).toBe(1);
    const counts = [{ ...emptyCounts('Contact'), updated: 1 }];
    expect(back.counted(counts)).toEqual(counts);
  });

  it('counts those written over among both, and the records handled once', () => {
    const back = new BackFromTheBin();
    // The bin answers with 18 characters or 15: the same record either way.
    back.came('Contact', [ID(1), `${ID(2)}AAA`]);
    back.came('Contact', [ID(3)]);
    expect(back.total).toBe(3);
    expect(back.among('Contact', rows(1, 2, 4, 5), rows(1, 4))).toBe(2);
    expect(back.among('Account', rows(1), [])).toBe(0);
    back.wroteOver('Contact', rows(1, 4));
    expect(back.words(2, 'records ')).toBe(
      '2 records restored, 3 records brought back from the recycle bin, 1 of them written over',
    );
    expect(back.words(2, '')).toBe(
      '2 restored, 3 brought back from the recycle bin, 1 of them written over',
    );
    expect(back.unwrittenWords()).toBe(', 1 of them brought back');
    // Written over: 1 and 4. Brought back and not written: 2 and 3.
    expect(back.handled(2)).toBe(4);
  });

  it('counts as handled those whose write the org refused, or set again', () => {
    const back = new BackFromTheBin();
    back.came('Contact', [ID(1), ID(2), ID(3)]);
    back.among('Contact', rows(1, 2, 3), rows(1, 2, 3));
    // Refused all three: none is among the restored, and the three are back.
    expect(back.handled(0)).toBe(3);
    // Then 2 and 3 saved, 3 held otherwise once read again: one restored.
    back.wroteOver('Contact', rows(2, 3), [`${ID(3)}AAA`]);
    back.wroteOver('Account', rows(1));
    expect(back.handled(1)).toBe(3);
  });

  it('says no restored record when bringing them back was all there was to do', () => {
    const back = new BackFromTheBin();
    back.came('Contact', [ID(1)]);
    expect(back.words(0, 'records ')).toBe('1 record brought back from the recycle bin');
    expect(back.atLeast).toBe(false);
    expect(back.toNotify()).toEqual({ code: 'RECORDS_BROUGHT_BACK', params: { records: 1 } });
    // Stopped before it could look for what came back with it.
    back.unsure();
    expect(back.atLeast).toBe(true);
    expect(back.toNotify().code).toBe('RECORDS_BROUGHT_BACK_AT_LEAST');
    expect(back.words(0, 'records ')).toBe('at least 1 record brought back from the recycle bin');
  });

  it('is not the least there were when none came back', () => {
    const back = new BackFromTheBin();
    back.unsure();
    expect(back.atLeast).toBe(false);
    expect(back.words(0, 'records ')).toBe('0 records restored');
  });

  it('counts them for the audit trail apart from the created, of an object not reached yet too', () => {
    const back = new BackFromTheBin();
    back.came('Contact', [ID(1)]);
    back.came('Account', [ID(2), ID(3)]);
    expect(back.counted([{ ...emptyCounts('Contact'), updated: 5 }, emptyCounts('Case')])).toEqual([
      { ...emptyCounts('Contact'), updated: 5, broughtBack: 1 },
      emptyCounts('Case'),
      { ...emptyCounts('Account'), broughtBack: 2 },
    ]);
  });
});
