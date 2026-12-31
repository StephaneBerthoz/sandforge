import { beforeEach, describe, expect, it, vi } from 'vitest';

import { tiedTargetOrg, type TiedRow, type TiedTargetOrg } from '../../test/tiedTargetOrg.js';
import { runsUnderway } from '../checkpoint/runsUnderway.js';
import { callsOutIn } from '../sync/callsOut.js';
import { removalOrg, removeRunRecords, type RunRemovalOutcome } from './ForgeRunRemoval.js';

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

/*
 * The removal of a run killed during a delete the org went on with: the
 * removal after it, from the panel or a command line, finished it, and a
 * rewind of the org was refused ten minutes for a call that was over.
 */

const ORG = '00D000000000001AAA';
const USER = '005000000000001AAA';
const CONTACTS = ['003000000000001AAA', '003000000000002AAA'];
const ACCOUNT = '001000000000001AAA';
const DURING = '2026-10-15T09:01:00.000+0000';

const row = (Id: string): TiedRow => ({
  Id,
  Name: Id,
  CreatedById: USER,
  CreatedDate: DURING,
  LastModifiedDate: DURING,
  LastModifiedById: USER,
  SystemModstamp: DURING,
});

let org: TiedTargetOrg;
beforeEach(() => {
  org = tiedTargetOrg(USER);
  org.shape('Account', { children: [{ childSObject: 'Contact', field: 'AccountId' }] });
  org.shape('Contact', { references: { AccountId: ['Account'] } });
  org.add('Account', row(ACCOUNT));
  org.add('Contact', ...CONTACTS.map((id) => ({ ...row(id), AccountId: ACCOUNT })));
  Object.assign(org.conn.soap, {
    getUserInfo: async () => ({ userId: USER, organizationId: ORG }),
  });
});

const remove = (conn: unknown, context: string): Promise<RunRemovalOutcome> =>
  removeRunRecords(
    removalOrg(conn as never, context),
    [
      { objectApiName: 'Account', ids: [ACCOUNT] },
      { objectApiName: 'Contact', ids: CONTACTS },
    ],
    {
      runStartedAt: new Date('2026-10-15T09:00:00.000Z'),
      runEndedAt: new Date('2026-10-15T09:02:00.000Z'),
      includeChanged: false,
    },
  );

/** A removal in a process killed once the delete of its contacts is out. */
async function killedDuringItsDelete(): Promise<void> {
  await new Promise<void>((out) => {
    const conn = {
      ...org.conn,
      sobject: () => ({
        destroy: () => {
          out();
          return new Promise(() => undefined);
        },
      }),
    };
    void remove(conn, 'sandforge sync --remove');
  });
}

/** What a rewind of the org is refused with, for the calls still noted. */
const rewindRefused = () =>
  runsUnderway({
    organizationId: ORG,
    orgName: 'DEV-ED',
    org: { serverTime: async () => new Date().toISOString() },
    readAt: new Date().toISOString(),
    nothingDone: 'No record was written.',
    takes: {
      checkpoint: { objects: [{ objectApiName: 'Contact' }] } as never,
      bodies: new Map(),
    },
  });

describe('a removal killed during a delete, then finished by another one', () => {
  it('holds a rewind no more once the second found what that delete took', async () => {
    await killedDuringItsDelete();
    expect(await rewindRefused()).toMatchObject([{ code: 'RUN_WRITING' }]);
    // The org goes on with the call, which nothing answers any more.
    await org.conn.sobject('Contact').destroy(CONTACTS);

    const second = await remove(org.conn, 'sync:remove');

    expect(second.objects).toMatchObject([
      { objectApiName: 'Contact', deleted: 0, alreadyGone: 2 },
      { objectApiName: 'Account', deleted: 1 },
    ]);
    expect(callsOutIn(ORG)).toEqual([]);
    expect(await rewindRefused()).toEqual([]);
  });

  it('holds a rewind still while the second deleted those records itself: the first call may yet run', async () => {
    await killedDuringItsDelete();

    const second = await remove(org.conn, 'sync:remove');

    expect(second.objects).toMatchObject([{ objectApiName: 'Contact', deleted: 2 }, {}]);
    expect(callsOutIn(ORG)).toMatchObject([
      { by: 'removal', doing: 'delete', objectApiName: 'Contact', rows: 2 },
    ]);
    expect(await rewindRefused()).toMatchObject([{ code: 'RUN_WRITING' }]);
  });
});
