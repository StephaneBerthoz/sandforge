import { describe, expect, it, vi } from 'vitest';

import { tiedTargetOrg, type TiedRow } from '../../test/tiedTargetOrg.js';
import { removalOrg, removeRunRecords } from './ForgeRunRemoval.js';

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

/*
 * Salesforce archives a closed task once it is old, within the hour of its
 * creation for one written with its dates, and a plain query answers it no
 * more: a removal of the run that wrote it took it for gone, and left it.
 */

const USER = '005000000000001AAA';
const CONTACT = '003000000000001AAA';
const LIVE = '00T000000000001AAA';
const ARCHIVED = '00T000000000002AAA';
const DURING = '2026-10-15T09:01:00.000+0000';

const row = (Id: string, more: Record<string, unknown> = {}): TiedRow => ({
  Id,
  Name: Id,
  CreatedById: USER,
  CreatedDate: DURING,
  LastModifiedDate: DURING,
  LastModifiedById: USER,
  SystemModstamp: DURING,
  ...more,
});

describe('a removal of tasks the target archived since', () => {
  it('deletes them with the others, and says each deleted', async () => {
    const org = tiedTargetOrg(USER);
    org.shape('Contact', { children: [{ childSObject: 'Task', field: 'WhoId' }] });
    org.shape('Task', { references: { WhoId: ['Contact'] } });
    org.add('Contact', row(CONTACT));
    org.add(
      'Task',
      row(LIVE, { WhoId: CONTACT }),
      row(ARCHIVED, { WhoId: CONTACT, IsArchived: true }),
    );

    const outcome = await removeRunRecords(
      removalOrg(org.conn as never, 'test'),
      [
        { objectApiName: 'Contact', ids: [CONTACT] },
        { objectApiName: 'Task', ids: [LIVE, ARCHIVED] },
      ],
      {
        runStartedAt: new Date('2026-10-15T09:00:00.000Z'),
        runEndedAt: new Date('2026-10-15T09:02:00.000Z'),
        includeChanged: false,
      },
    );

    expect(outcome.objects.map((o) => [o.objectApiName, o.planned, o.deleted])).toEqual([
      ['Task', 2, 2],
      ['Contact', 1, 1],
    ]);
    expect(org.ids('Task')).toEqual([]);
  });
});
