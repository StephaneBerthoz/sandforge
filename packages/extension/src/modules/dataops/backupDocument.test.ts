import { describe, expect, it } from 'vitest';

import type { BackupRecord } from './BackupRecordStore.js';
import { writeBackupDocument } from './backupDocument.js';
import type { SinceLine } from './keptSince.js';

/** The document of a backup whose objects hold these batches, and what it says it wrote. */
async function documentOf(
  objects: Record<string, BackupRecord[][]>,
  listed?: string[],
  since: Record<string, SinceLine[]> = {},
) {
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
    {
      first: async (object) => objects[object] ?? [],
      since: async (object) => new Map((since[object] ?? []).map((line) => [line.Id, line])),
    },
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

  it('gives of a record changed before it was masked what a restore gives, and apart what it held first', async () => {
    const [first, second, third] = ['001', '002', '003'].map((n) => `003000000000${n}`);
    const { text, written } = await documentOf(
      {
        Contact: [
          [
            { Id: first, Phone: '1', LastName: 'Ash' },
            { Id: second, Phone: '2', LastName: 'Elm' },
            { Id: third, Phone: '3', LastName: 'Oak' },
          ],
        ],
      },
      undefined,
      {
        Contact: [
          { Id: first, now: { Phone: '11' } },
          { Id: second, unsure: { LastName: 'Yew' }, sent: { Phone: 'aaaaaaaa' } },
        ],
      },
    );
    expect(JSON.parse(text)).toMatchObject({
      objects: {
        Contact: [
          { Id: first, Phone: '11', LastName: 'Ash' },
          { Id: second, Phone: '2', LastName: 'Elm' },
          { Id: third, Phone: '3', LastName: 'Oak' },
        ],
      },
      changedSince: {
        Contact: [
          { Id: first, first: { Phone: '1' } },
          { Id: second, unsure: { LastName: 'Yew' } },
        ],
      },
    });
    expect(text).not.toContain('aaaaaaaa');
    expect(written).toEqual([{ objectApiName: 'Contact', records: 3 }]);
  });
});
