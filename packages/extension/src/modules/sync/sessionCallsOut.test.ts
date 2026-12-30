import type { Connection } from 'jsforce';
import { describe, expect, it, vi } from 'vitest';

import { runsUnderway } from '../checkpoint/runsUnderway.js';
import { removalOrg, type RemovalOrg } from '../forge/ForgeRunRemoval.js';
import { callsOutIn, type CallOut } from './callsOut.js';
import { writesNoted } from './sessionCallsOut.js';

const ORG = '00D000000000001AAA';
const JOB = '750000000000001AAA';
const IDS = ['003000000000001AAA', '003000000000002AAA'];

const left = (): Array<Partial<CallOut>> =>
  callsOutIn(ORG).map(({ by, doing, objectApiName, rows, job }) => ({
    by,
    doing,
    objectApiName,
    rows,
    ...(job !== undefined ? { job } : {}),
  }));

/** An org that answers each write as `answer` says, and says who writes to it. */
function connection(answer: () => unknown): {
  conn: Connection;
  getUserInfo: ReturnType<typeof vi.fn>;
} {
  const getUserInfo = vi.fn(async () => ({ userId: '005000000000001AAA', organizationId: ORG }));
  const conn = {
    limitInfo: {},
    soap: { getUserInfo },
    sobject: () => ({ update: async () => answer(), destroy: async () => answer() }),
  } as unknown as Connection;
  return { conn, getUserInfo };
}

const lost = (): never => {
  throw Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
};

describe('the writes of the removal of a run', () => {
  it.each([
    ['delete', (org: ReturnType<typeof removalOrg>) => org.destroy('Contact', IDS)],
    [
      'update',
      (org: ReturnType<typeof removalOrg>) =>
        org.update(
          'Contact',
          IDS.map((Id) => ({ Id })),
        ),
    ],
  ] as const)('are noted, a %s, while they are out', async (doing, write) => {
    const seen: unknown[] = [];
    const { conn } = connection(() => {
      seen.push(...left());
      return [];
    });

    await write(removalOrg(conn, 'sandforge sync --remove'));

    expect(seen).toEqual([{ by: 'removal', doing, objectApiName: 'Contact', rows: 2 }]);
    expect(left()).toEqual([]);
  });

  it('keep the date an update is held to', async () => {
    const update = vi.fn(async () => []);
    const session = writesNoted(
      { update, destroy: vi.fn() } as Pick<RemovalOrg, 'update' | 'destroy'>,
      {
        by: 'removal',
        runId: 'run-1',
        orgId: async () => ORG,
      },
    );
    const rows = [{ Id: IDS[0] }];

    await session.update('Contact', rows, { unmodifiedSince: 1_000 });

    expect(update).toHaveBeenCalledExactlyOnceWith('Contact', rows, { unmodifiedSince: 1_000 });
  });

  it('stay noted when no answer came: a rewind of the org waits for them', async () => {
    const { conn } = connection(lost);

    await expect(removalOrg(conn, 'forge:undo').destroy('Contact', IDS)).rejects.toThrow(
      'socket hang up',
    );

    const now = new Date().toISOString();
    expect(
      await runsUnderway({
        organizationId: ORG,
        orgName: 'DEV-ED',
        org: { serverTime: async () => new Date().toISOString() },
        readAt: now,
        nothingDone: 'No record was written.',
        takes: {
          checkpoint: { objects: [{ objectApiName: 'Contact' }] } as never,
          bodies: new Map(),
        },
      }),
    ).toEqual([
      {
        code: 'RUN_WRITING',
        message: expect.stringContaining(
          'may still be running them: the deletion of what a run wrote, 2 Contact record(s): ',
        ) as string,
        retryAt: expect.any(String) as string,
      },
    ]);
  });

  it('leave no note once the org refused the call', async () => {
    const { conn } = connection(() => {
      throw Object.assign(new Error('no such column'), { errorCode: 'INVALID_FIELD' });
    });

    await expect(removalOrg(conn, 'forge:undo').destroy('Contact', IDS)).rejects.toThrow();

    expect(left()).toEqual([]);
  });

  it('ask the org who writes once, with the user the removal reads', async () => {
    const { conn, getUserInfo } = connection(() => []);
    const org = removalOrg(conn, 'forge:undo');

    expect(await org.userId()).toBe('005000000000001AAA');
    await org.destroy('Contact', IDS);
    await org.destroy('Account', IDS);

    expect(getUserInfo).toHaveBeenCalledTimes(1);
  });

  it('go all the same, noted nowhere, where the org does not say its id', async () => {
    const answer = vi.fn(lost);
    const { conn, getUserInfo } = connection(answer);
    getUserInfo.mockRejectedValue(new Error('no answer'));

    await expect(removalOrg(conn, 'forge:undo').destroy('Contact', IDS)).rejects.toThrow(
      'socket hang up',
    );

    expect(answer).toHaveBeenCalledTimes(1);
    expect(left()).toEqual([]);
  });

  it('are not those of a rewind, which notes its calls as its journal names them', async () => {
    const { conn, getUserInfo } = connection(lost);

    await expect(
      removalOrg(conn, 'Checkpoint rewind', false).destroy('Contact', IDS),
    ).rejects.toThrow('socket hang up');

    expect(getUserInfo).not.toHaveBeenCalled();
    expect(left()).toEqual([]);
  });
});

describe('a delete of a session by a Bulk API job', () => {
  const session = (
    end: () => Promise<{ kind: 'untouched'; reason: string; requests: number }>,
  ): Pick<RemovalOrg, 'bulkDestroy'> =>
    writesNoted<Pick<RemovalOrg, 'update' | 'destroy' | 'bulkDestroy'>>(
      {
        update: vi.fn(),
        destroy: vi.fn(),
        bulkDestroy: async (_object, _ids, _signal, opened) => {
          await opened?.(JOB);
          return end();
        },
      },
      { by: 'removal', runId: 'run-1', orgId: async () => ORG },
    );

  it('is noted with its job, told its journal as before, until the org answered', async () => {
    const opened = vi.fn(async (_job: string) => {
      expect(left()).toEqual([
        { by: 'removal', doing: 'delete', objectApiName: 'Contact', rows: 2, job: JOB },
      ]);
    });

    await session(async () => ({ kind: 'untouched', reason: 'no', requests: 1 })).bulkDestroy?.(
      'Contact',
      IDS,
      undefined,
      opened,
    );

    expect(opened).toHaveBeenCalledWith(JOB);
    expect(left()).toEqual([]);
  });

  it('stays noted when it is lost sight of: the org runs it to its end', async () => {
    await expect(session(lost).bulkDestroy?.('Contact', IDS)).rejects.toThrow('socket hang up');

    expect(left()).toEqual([
      { by: 'removal', doing: 'delete', objectApiName: 'Contact', rows: 2, job: JOB },
    ]);
  });
});
