import { describe, expect, it } from 'vitest';

import type { BackupRecord } from './BackupRecordStore.js';
import { writeBackupDocument } from './backupDocument.js';

/** The document of a backup whose objects hold these batches, and what it says it wrote. */
async function documentOf(objects: Record<string, BackupRecord[][]>, listed?: string[]) {
  let text = '';
  const written = await writeBackupDocument(
    { operationId: 'op-1', orgId: 'org-1' },
    {
      timestamp: '2026-11-01T02:00:00.000Z',
      totalRecords: 3,
      objects: (listed ?? Object.keys(objects)).map((objectApiName) => ({ objectApiName })),
    },
    async (added) => {
      text += added;
    },
    async (object) => ({
      async *[Symbol.asyncIterator]() {
        yield* objects[object] ?? [];
      },
    }),
  );
  return { text, written };
}

describe('writeBackupDocument', () => {
  it('writes a whole JSON document, batch after batch, and says what it wrote of each object', async () => {
    const { text, written } = await documentOf({
      Account: [[{ Id: '001a' }, { Id: '001b' }], [], [{ Id: '001c' }]],
      Contact: [],
    });

    expect(JSON.parse(text)).toEqual({
      sandforgeBackupVersion: 1,
      operationId: 'op-1',
      orgId: 'org-1',
      timestamp: '2026-11-01T02:00:00.000Z',
      totalRecords: 3,
      objects: { Account: [{ Id: '001a' }, { Id: '001b' }, { Id: '001c' }], Contact: [] },
    });
    expect(written).toEqual([
      { objectApiName: 'Account', records: 3 },
      { objectApiName: 'Contact', records: 0 },
    ]);
  });

  it('writes an object listed twice once', async () => {
    const { text, written } = await documentOf({ Account: [[{ Id: '001a' }]] }, [
      'Account',
      'Account',
    ]);
    expect(JSON.parse(text)).toMatchObject({ objects: { Account: [{ Id: '001a' }] } });
    expect(written).toHaveLength(1);
  });
});
