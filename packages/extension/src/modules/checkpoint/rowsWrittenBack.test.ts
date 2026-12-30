import { describe, expect, it } from 'vitest';
import type { BackupReader } from '../sync/SyncRunRestore.js';
import { withoutLeft, writtenBack } from './rowsWrittenBack.js';

type Batches = NonNullable<Awaited<ReturnType<BackupReader['batches']>>>;
type Row = Batches extends AsyncIterable<infer Batch> ? Batch : never;

/** A snapshot that holds `batches`, or none of the object. */
const holding = (batches: Array<Array<Record<string, unknown>>> | null): BackupReader => ({
  batches: async () =>
    batches === null
      ? null
      : ({
          async *[Symbol.asyncIterator]() {
            for (const batch of batches) yield batch as Row;
          },
        } as Batches),
});

/** Every batch a reader gives of the accounts. */
async function read(reader: BackupReader): Promise<unknown[] | null> {
  const batches = await reader.batches('op', 'Account', 200);
  if (!batches) return null;
  const found: unknown[] = [];
  for await (const batch of batches) found.push(batch);
  return found;
}

const FIRST = {
  Id: '001000000000001AAA',
  Name: 'Acme',
  ParentId: '001000000000009AAA',
  Gone__c: 1,
};
const SECOND = { Id: '001000000000002AAA', Name: 'Globex', ParentId: null };

describe('writtenBack', () => {
  it('gives each row its id and the fields written back, less the lookups its record leaves', async () => {
    const reader = writtenBack(
      holding([[FIRST, SECOND]]),
      'Account',
      ['Name', 'ParentId'],
      undefined,
      new Map([['001000000000001', new Set(['parentid'])]]),
    );
    expect(await read(reader)).toEqual([[{ Id: FIRST.Id, Name: 'Acme' }, SECOND]]);
  });

  it('gives the rows asked for alone, and no batch left empty', async () => {
    const reader = writtenBack(
      holding([[FIRST], [SECOND]]),
      'Account',
      ['Name'],
      (row) => row.Id === SECOND.Id,
    );
    expect(await read(reader)).toEqual([[{ Id: SECOND.Id, Name: 'Globex' }]]);
  });

  it('holds nothing of an object its snapshot does not', async () => {
    expect(await read(writtenBack(holding(null), 'Account', ['Name']))).toBeNull();
  });
});

describe('withoutLeft', () => {
  it('drops the fields named, whatever their case, and never the id', () => {
    expect(withoutLeft({ ...SECOND }, new Set(['id', 'name']))).toEqual({
      Id: SECOND.Id,
      ParentId: null,
    });
    expect(withoutLeft(FIRST, undefined)).toBe(FIRST);
  });
});
