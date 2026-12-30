import { describe, expect, it, vi } from 'vitest';

import { monotonicNow } from '../../core/common/monotonic.js';
import { conditionSent } from '../../test/memoryRemovalOrg.js';
import { MemoryRestoreOrg } from '../../test/memoryRestoreOrg.js';
import { addKept, RestoreWrites, type RestoreWritesInput } from './restoreWrites.js';

/** A fake id: the object's prefix and a counter, the length of a real one. */
const fakeId = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;
const account = (n: number): string => fakeId('001', n);
const contact = (n: number): string => fakeId('003', n);

/** What ties the two objects of the backup: a contact names its account, which no contact sums. */
const DESCRIBES: Readonly<Record<string, unknown>> = {
  Account: {
    fields: [{ name: 'LastModifiedById', type: 'reference', referenceTo: ['User'] }],
    childRelationships: [{ childSObject: 'Contact', field: 'AccountId', cascadeDelete: true }],
  },
  Contact: {
    fields: [
      { name: 'AccountId', type: 'reference', referenceTo: ['Account'] },
      { name: 'LastModifiedById', type: 'reference', referenceTo: ['User'] },
    ],
  },
};

const RESTORING = fakeId('005', 1);
const COLLEAGUE = fakeId('005', 2);
/** When the Sync run last wrote, an hour before the restore. */
const RUN_END = Date.parse('2026-11-05T08:00:00.000Z');
const BEFORE = '2026-11-05T07:59:00.000Z';

type Update = (records: Row[], options?: { headers?: Record<string, string> }) => Promise<unknown>;
type Row = Record<string, unknown>;

/** An org of two accounts the run wrote over, and the writes of a restore into it. */
function restoring(since: RestoreWritesInput['since'] | 'none' = { runEnd: RUN_END, of: {} }) {
  const began = monotonicNow();
  const org = new MemoryRestoreOrg(
    {},
    { now: () => RUN_END + 3_600_000 + (monotonicNow() - began) },
  );
  for (const n of [1, 2]) org.add('Account', { Id: account(n), Name: 'By the run' }, BEFORE);
  for (const n of [1, 2]) org.add('Contact', { Id: contact(n), AccountId: account(n) }, BEFORE);
  org.datesAbove.set('Contact', ['AccountId']);
  const watch = { beforeWrite: vi.fn(), wrote: vi.fn() };
  /** What happens in the org as each update, in order, is on its way. */
  const meanwhile: Array<() => void> = [];
  const verbs: string[] = [];
  const held: Array<number | undefined> = [];
  const update: Update = async (records, options) => {
    meanwhile.shift()?.();
    verbs.push('update');
    held.push(conditionSent(options)?.unmodifiedSince);
    return org.update('Account', records, conditionSent(options));
  };
  const upsert = async (records: Row[], _key: string, options?: Parameters<Update>[1]) => {
    meanwhile.shift()?.();
    verbs.push('upsert');
    held.push(conditionSent(options)?.unmodifiedSince);
    return org.update('Account', records);
  };
  const conn = {
    query: (soql: string) => org.query(soql),
    sobject: () => ({ update, upsert }),
    identity: async () => ({ user_id: RESTORING }),
    soap: { getServerTimestamp: async () => ({ timestamp: await org.serverTime() }) },
  } as unknown as RestoreWritesInput['conn'];
  /** The calls noted while they are out, and how each ended. */
  const noted: Array<{ objectApiName: string; rows: number; ended?: 'answered' | 'broke' }> = [];
  const through: RestoreWritesInput['through'] = async ({ objectApiName, rows }, go) => {
    const note: (typeof noted)[number] = { objectApiName, rows: rows.length };
    noted.push(note);
    try {
      const answer = await go();
      note.ended = 'answered';
      return answer;
    } catch (err: unknown) {
      note.ended = 'broke';
      throw err;
    }
  };
  const writes = new RestoreWrites({
    conn,
    ...(since === 'none' ? {} : { since }),
    watch,
    through,
    objects: ['Account', 'Contact'],
    describe: async (objectApiName) => DESCRIBES[objectApiName],
  });
  /** What the restore does first: its contacts, deleted since the run, brought back. */
  const bringBack = async (): Promise<void> => {
    await writes.bringingBack('Contact', () => org.undelete([contact(1), contact(2)]));
  };
  const send = (): ReturnType<RestoreWrites['send']> =>
    writes.send(
      'Account',
      [1, 2].map((n) => ({ Id: account(n), Name: 'Before the run' })),
    );
  const names = (): unknown[] => org.all('Account').map((row) => row.Name);
  return { org, writes, bringBack, send, names, meanwhile, verbs, held, watch, noted };
}

describe('the rows of a Sync run’s backup written back', () => {
  it('go in one update held to when the run last wrote, and read nothing more when nobody changed them', async () => {
    const { org, send, names, verbs, held } = restoring();
    const query = vi.spyOn(org, 'query');

    expect((await send()).map(({ success }) => success)).toEqual([true, true]);

    expect(names()).toEqual(['Before the run', 'Before the run']);
    expect(verbs).toEqual(['update']);
    expect(held).toEqual([RUN_END]);
    expect(query).not.toHaveBeenCalled();
  });

  it.each(['none', undefined] as const)(
    'go in calls noted while they are out, for a restore after this one to wait for',
    async (since) => {
      const { send, noted, meanwhile } = restoring(since);

      await send();
      expect(noted).toEqual([{ objectApiName: 'Account', rows: 2, ended: 'answered' }]);

      meanwhile.push(() => {
        throw new Error('ECONNRESET');
      });
      await expect(send()).rejects.toThrow('ECONNRESET');
      expect(noted[1]).toEqual({ objectApiName: 'Account', rows: 2, ended: 'broke' });
    },
  );

  it('leave the record someone changed since it was read, told apart from those the org refused', async () => {
    const { org, writes, send, names, meanwhile, watch } = restoring();
    meanwhile.push(() => org.edit('Account', account(2), { Name: 'Theirs' }, COLLEAGUE));

    const answers = await send();

    expect(answers).toMatchObject([{ success: true }, { success: false }]);
    expect(names()).toEqual(['Before the run', 'Theirs']);
    expect(watch.wrote).toHaveBeenCalledWith('Account', [account(1)]);
    const kept = [{ objectApiName: 'Contact', count: 3 }];
    const refused = [1, 2].map((n) => ({ row: { Id: account(n) }, errors: undefined }));
    expect(writes.takeLeft('Account', refused, kept)).toEqual([refused[0]]);
    expect(kept).toEqual([
      { objectApiName: 'Contact', count: 3 },
      { objectApiName: 'Account', count: 1 },
    ]);
    // Counted once.
    expect(writes.takeLeft('Account', refused, kept)).toEqual(refused);
  });

  it('leave the record the restore’s own user changed as the call waited for the connection to come back', async () => {
    const { org, writes, send, names } = restoring();
    const update = org.update.bind(org);
    vi.spyOn(org, 'update').mockImplementationOnce(async (...call) => {
      const [first] = (await update(...call)) as unknown[];
      org.edit('Account', account(2), { Name: null }, RESTORING);
      const errors = [{ statusCode: 'MAY_BE_WRITTEN_THEN_CHANGED', message: 'lost', fields: [] }];
      return [first, { id: account(2), success: false, errors }];
    });

    expect((await send()).map(({ success }) => success)).toEqual([true, false]);

    expect(names()).toEqual(['Before the run', null]);
    const kept: Array<{ objectApiName: string; count: number }> = [];
    writes.takeLeft('Account', [], kept);
    expect(kept).toEqual([{ objectApiName: 'Account', count: 1 }]);
  });

  it('go again to the record the restore’s own writes had dated anew', async () => {
    const { org, send, names, meanwhile, verbs, held } = restoring();
    meanwhile.push(() => org.edit('Account', account(2), { Rating: 'Rolled up' }, RESTORING));

    expect((await send()).map(({ success }) => success)).toEqual([true, true]);

    expect(names()).toEqual(['Before the run', 'Before the run']);
    expect(verbs).toEqual(['update', 'update']);
    expect(held[1]).toBeGreaterThan(RUN_END);
  });

  it('are held to an update of the run that landed after it, where one did', async () => {
    const landed = '2026-11-05T08:03:00.000Z';
    const { org, send, names, held } = restoring({
      runEnd: RUN_END,
      of: { late: { [account(1)]: landed } },
    });
    org.touch('Account', account(1), landed);

    expect((await send()).map(({ success }) => success)).toEqual([true, true]);

    expect(held).toEqual([Date.parse(landed)]);
    expect(names()).toEqual(['Before the run', 'Before the run']);
  });

  it('are said not written, with why, when they could not be read again', async () => {
    const { org, send, names, meanwhile } = restoring();
    meanwhile.push(() => {
      org.edit('Account', account(2), { Name: 'Theirs' }, COLLEAGUE);
      org.query = async () => {
        throw new Error('SERVER_UNAVAILABLE: try again');
      };
    });

    expect(await send()).toMatchObject([
      { success: true },
      { success: false, errors: ['SERVER_UNAVAILABLE: try again'] },
    ]);
    expect(names()).toEqual(['Before the run', 'Theirs']);
  });

  it('throw when no answer came for any of them, their duplicates watched for all the same', async () => {
    const { send, meanwhile, watch } = restoring();
    meanwhile.push(() => {
      throw Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
    });

    await expect(send()).rejects.toThrow('socket hang up');
    expect(watch.wrote).toHaveBeenCalledWith('Account', [account(1), account(2)]);
  });
});

describe('what a colleague changes as the restore brings records back', () => {
  /** The org with the contacts of the accounts deleted since the run. */
  const contactsDeleted = (): ReturnType<typeof restoring> => {
    const made = restoring();
    for (const n of [1, 2]) made.org.trash('Contact', contact(n), RESTORING);
    return made;
  };

  it('stays theirs, though bringing back the contacts signs their account as the restore', async () => {
    const { org, writes, bringBack, send, names } = contactsDeleted();
    org.edit('Account', account(2), { Name: 'Theirs' }, COLLEAGUE);

    await bringBack();
    expect(org.all('Account').map((row) => row.LastModifiedById)).toEqual([RESTORING, RESTORING]);
    const answers = await send();

    expect(answers).toMatchObject([{ success: true }, { success: false }]);
    expect(names()).toEqual(['Before the run', 'Theirs']);
    const kept: Array<{ objectApiName: string; count: number }> = [];
    const refused = [{ row: { Id: account(2) }, errors: undefined }];
    expect(writes.takeLeft('Account', refused, kept)).toEqual([]);
    expect(kept).toEqual([{ objectApiName: 'Account', count: 1 }]);
  });

  it('is not known where the org would not say it: the accounts it signs are left, with why', async () => {
    const { org, bringBack, send, names } = contactsDeleted();
    const query = org.query.bind(org);
    org.query = async (soql) => {
      if (soql.includes('NOT IN')) throw new Error('QUERY_TIMEOUT: too long');
      return query(soql);
    };

    await bringBack();
    const answers = await send();

    expect(answers.map(({ success }) => success)).toEqual([false, false]);
    expect(answers[0].errors).toEqual([expect.stringContaining('QUERY_TIMEOUT: too long')]);
    expect(names()).toEqual(['By the run', 'By the run']);
  });
});

describe('the rows of a DataOps backup written back', () => {
  it('go over whatever the records hold, a change made as they go as one made the day before: held to no date', async () => {
    const { org, send, names, meanwhile, verbs, held } = restoring('none');
    meanwhile.push(() => org.edit('Account', account(2), { Name: 'Theirs' }, COLLEAGUE));

    expect((await send()).map(({ success }) => success)).toEqual([true, true]);

    expect(names()).toEqual(['Before the run', 'Before the run']);
    expect(verbs).toEqual(['upsert']);
    expect(held).toEqual([undefined]);
  });
});

describe('addKept', () => {
  it('counts each object once', () => {
    const kept: Array<{ objectApiName: string; count: number }> = [];
    addKept(kept, 'Contact', 2);
    addKept(kept, 'Account', 0);
    addKept(kept, 'Contact', 1);
    expect(kept).toEqual([{ objectApiName: 'Contact', count: 3 }]);
  });
});
