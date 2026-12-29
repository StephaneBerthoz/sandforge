import type { Connection } from 'jsforce';
import { describe, expect, it, vi } from 'vitest';

import type { MaskingsTold } from './maskingsTold.js';
import { inTheOrgFrom, tellingRestore } from './restoreAlong.js';

const ACCOUNT = '001000000000001AAA';
const CONTACTS = [1, 2, 3].map((n) => `00300000000000${n}AAA`);
const FROM = '2026-03-01T10:00:00.000Z';

const lookup = (name: string, ...referenceTo: string[]) => ({ name, referenceTo });
const describes = async (name: string): Promise<unknown> => ({
  fields: name === 'Contact' ? [lookup('AccountId', 'Account')] : [],
});

/** An org whose recycle bin holds an account and the contacts that went with it, its clock two minutes ahead. */
function orgOf() {
  const query = vi.fn(async (soql: string, _options?: unknown) => {
    const rows = soql.includes(' FROM Contact ') ? CONTACTS : [];
    const after = /Id > '(\w+)'/.exec(soql)?.[1] ?? '';
    const records = rows.filter((id) => id > after).map((Id) => ({ Id, AccountId: ACCOUNT }));
    return { totalSize: records.length, records };
  });
  const conn = {
    query,
    describeGlobal: async () => ({
      sobjects: [
        { name: 'Contact', keyPrefix: '003' },
        { name: 'Account', keyPrefix: '001' },
      ],
    }),
    soap: {
      getServerTimestamp: async () => ({
        timestamp: new Date(Date.now() + 120_000).toISOString(),
      }),
    },
  } as unknown as Connection;
  return { conn, query };
}

/** The maskings left stopped, past the objects given, and what they are told. */
function stoppedOn(objects: string[]) {
  const told: Array<{ object: string; ids: string[]; undeleted?: boolean; heldAt?: string }> = [];
  const maskings: Pick<MaskingsTold, 'before' | 'goneThrough'> = {
    goneThrough: () => objects,
    before: vi.fn<MaskingsTold['before']>(async (object, rows, undeleted, heldAt) => {
      told.push({ object, ids: rows.map(({ id }) => id), undeleted, heldAt });
    }),
  };
  return { told, maskings };
}

describe('what a restore tells the maskings left stopped as it brings records back', () => {
  it('is what the backup holds, and first what comes back with it that the backup does not hold', async () => {
    const { conn, query } = orgOf();
    const { told, maskings } = stoppedOn(['Contact']);
    const telling = tellingRestore(maskings, conn, describes, FROM);

    await telling.before('Account', [ACCOUNT]);

    expect(told).toEqual([
      { object: 'Contact', ids: CONTACTS, undeleted: true, heldAt: FROM },
      { object: 'Account', ids: [ACCOUNT], undeleted: true },
    ]);
    // Looked for from when the backup was read, on the org's clock.
    expect(query.mock.calls[0]?.[0]).toMatch(/SystemModstamp >= 2026-03-01T10:01:(49|50|51)Z/);
    expect(query.mock.calls[0]?.[1]).toEqual({ scanAll: true });
    expect(telling.notes()).toEqual([]);
  });

  it('is each record once, whether the backup holds it, it comes back with another, or both', async () => {
    // A masking in slices counts each it is told of past its last slice.
    const { conn } = orgOf();
    const { told, maskings } = stoppedOn(['Contact']);
    const telling = tellingRestore(maskings, conn, describes, FROM);

    await telling.before('Contact', CONTACTS.slice(0, 2));
    await telling.before('Account', [ACCOUNT]);
    await telling.before('Contact', CONTACTS);

    expect(told.map(({ object, ids }) => [object, ids])).toEqual([
      ['Contact', CONTACTS.slice(0, 2)],
      ['Contact', CONTACTS.slice(2)],
      ['Account', [ACCOUNT]],
    ]);
  });

  it('is told again of a record the maskings could not be told of', async () => {
    const { conn } = orgOf();
    const { told, maskings } = stoppedOn([]);
    vi.mocked(maskings.before).mockRejectedValueOnce(new Error('ENOSPC'));
    const telling = tellingRestore(maskings, conn, describes, FROM);

    await expect(telling.before('Contact', CONTACTS)).rejects.toThrow('ENOSPC');
    await telling.before('Contact', CONTACTS);

    expect(told.map(({ ids }) => ids)).toEqual([CONTACTS]);
  });

  it('asks nothing more of the org when no masking is left stopped on it', async () => {
    const { conn, query } = orgOf();
    const { maskings } = stoppedOn([]);

    await tellingRestore(maskings, conn, describes, FROM).before('Account', [ACCOUNT]);

    expect(query).not.toHaveBeenCalled();
  });

  it('says what the org would not read, for the maskings it could not tell', async () => {
    const { conn, query } = orgOf();
    query.mockRejectedValue(new Error('QUERY_TIMEOUT'));
    const telling = tellingRestore(stoppedOn(['Contact']).maskings, conn, describes, FROM);

    await telling.before('Account', [ACCOUNT]);

    expect(telling.notes()).toEqual([expect.stringContaining('could not be read (QUERY_TIMEOUT)')]);
  });
});

describe('inTheOrgFrom', () => {
  const read = { readFrom: '2026-03-01T10:00:00.000Z', timestamp: '2026-03-01T11:00:00.000Z' };

  it('is when the set was begun, or the read of the backup', () => {
    expect(inTheOrgFrom(read, { startedAt: '2026-02-01T00:00:00.000Z' })).toBe(
      '2026-02-01T00:00:00.000Z',
    );
    expect(inTheOrgFrom(read)).toBe(read.readFrom);
  });

  it('is when a Sync run first kept a record it wrote over', () => {
    expect(inTheOrgFrom({ timestamp: read.timestamp, origin: 'sync' })).toBe(read.timestamp);
  });

  it('is the first of all dates for a backup that kept only when its read ended', () => {
    // A record read first may have been deleted before then.
    expect(inTheOrgFrom({ timestamp: read.timestamp })).toBe('1970-01-01T00:00:00.000Z');
  });
});
