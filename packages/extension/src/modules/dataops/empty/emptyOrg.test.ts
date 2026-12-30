import { describe, expect, it, vi } from 'vitest';
import jsforce from 'jsforce';
import type { Connection } from 'jsforce';

import { muteOrgOf } from '../../forge/AutomationMuteLease.js';
import { emptyOrgOf } from './emptyOrg.js';

vi.mock('../../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

/**
 * A jsforce connection whose Bulk API job is opened, sent and closed, then
 * cannot be read back: the org answers nothing for its state.
 */
function connectionLosingItsJob(): { conn: Connection; states: string[] } {
  const states: string[] = ['InProgress', 'JobComplete'];
  const job = {
    id: '750000000000001AAA',
    open: vi.fn(async () => ({})),
    uploadData: vi.fn(async () => {}),
    close: vi.fn(async () => {}),
    abort: vi.fn(async () => {}),
    check: vi.fn(async () => {
      throw new Error('socket hang up');
    }),
    getAllResults: vi.fn(async () => ({ successfulResults: [], failedResults: [] })),
  };
  const conn = {
    bulk2: {
      createJob: vi.fn(() => job),
      job: vi.fn(() => ({
        check: vi.fn(async () => ({
          id: '750000000000001AAA',
          state: states.shift() ?? 'JobComplete',
        })),
      })),
    },
    query: vi.fn(async (soql: string, options?: { scanAll?: boolean }) => ({
      totalSize: options?.scanAll ? 7 : 5,
      done: true,
      records: soql.includes('COUNT()') ? [] : [{ Id: '003000000000001AAA' }],
    })),
    tooling: {
      describeGlobal: vi.fn(async () => {
        throw new Error('INSUFFICIENT_ACCESS');
      }),
    },
    request: vi.fn(async () => ({ DailyApiRequests: { Max: 15_000, Remaining: 14_000 } })),
    limitInfo: {},
  } as unknown as Connection;
  return { conn, states };
}

describe('emptyOrgOf', () => {
  it('holds an update to the date it is given', async () => {
    const update = vi.fn().mockResolvedValue([]);
    const { conn } = connectionLosingItsJob();
    const org = emptyOrgOf(
      { ...conn, sobject: () => ({ update }) } as unknown as Connection,
      'org-1',
      'test',
    );
    const records = [{ Id: '801000000000001AAA', Status: 'Activated' }];

    await org.update('Order', records, {
      unmodifiedSince: Date.parse('2026-11-05T09:00:07.000Z'),
    });

    expect(update).toHaveBeenCalledExactlyOnceWith(records, {
      headers: expect.objectContaining({
        'If-Unmodified-Since': 'Thu, 05 Nov 2026 09:00:07 GMT',
      }) as unknown,
    });
  });

  it('keeps the id of a delete job closed and not read back, for the run to wait for before it gives back the mute', async () => {
    const { conn } = connectionLosingItsJob();
    const org = emptyOrgOf(conn, 'org-1', 'test');

    await expect(org.bulkDestroy?.('Contact', ['003000000000001AAA'])).rejects.toThrow(
      'socket hang up',
    );

    expect(org.lostJobs?.()).toEqual([
      { orgId: 'org-1', objectApiName: 'Contact', jobId: '750000000000001AAA' },
    ]);
  });

  it('keeps no job the org never took: one refused before its close holds nothing to delete', async () => {
    const { conn } = connectionLosingItsJob();
    const job = (conn.bulk2.createJob as unknown as () => { close: ReturnType<typeof vi.fn> })();
    job.close.mockRejectedValueOnce(new Error('INVALID_SESSION_ID'));
    const org = emptyOrgOf(conn, 'org-1', 'test');

    const answer = await org.bulkHardDestroy?.('Contact', ['003000000000001AAA']);

    expect(answer).toMatchObject({ kind: 'untouched' });
    expect(org.lostJobs?.()).toEqual([]);
  });

  it('keeps a job whose close got no answer: the org may have taken it, and be deleting', async () => {
    const { conn } = connectionLosingItsJob();
    const job = (conn.bulk2.createJob as unknown as () => { close: ReturnType<typeof vi.fn> })();
    job.close.mockRejectedValueOnce(new Error('socket hang up'));
    const org = emptyOrgOf(conn, 'org-1', 'test');

    await expect(org.bulkDestroy?.('Contact', ['003000000000001AAA'])).rejects.toThrow(
      'socket hang up',
    );

    expect(org.lostJobs?.()).toHaveLength(1);
  });

  it('counts through queryAll when asked, and takes a Tooling API that will not answer for one that serves nothing', async () => {
    const { conn } = connectionLosingItsJob();
    const org = emptyOrgOf(conn, 'org-1', 'test');

    expect(await org.count('SELECT COUNT() FROM Task')).toBe(5);
    expect(await org.countAll('SELECT COUNT() FROM Task')).toBe(7);
    expect(await org.toolingObjects()).toEqual([]);
  });

  it('counts the requests sent through its connection, from its first, whatever sends them', async () => {
    const { conn } = connectionLosingItsJob();
    const org = emptyOrgOf(conn, 'org-1', 'test');

    expect(org.requestsSent?.()).toBe(0);
    await org.limits();
    await conn.request('/sobjects');

    expect(org.requestsSent?.()).toBe(2);
  });

  it('counts the lease of a mute with the run’s requests: its identity, its reads and each permission set assigned and taken back go through the run’s own connection', async () => {
    const conn = new jsforce.Connection({
      instanceUrl: 'https://example.my.salesforce.com',
      accessToken: 'live-session-token',
      version: '66.0',
    });
    const asked: string[] = [];
    conn.request = (async (request: string | { url: string; method?: string }) => {
      const url = typeof request === 'string' ? request : request.url;
      asked.push(url);
      if (url.endsWith('/v66.0')) return { identity: 'https://example.my.salesforce.com/id/x' };
      if (url.includes('/id/')) return { user_id: USER, organization_id: ORG };
      if (url.includes('/query')) return { totalSize: 0, done: true, records: [] };
      return { id: ASSIGNMENT, success: true, errors: [] };
    }) as unknown as Connection['request'];
    const org = emptyOrgOf(conn, 'org-1', 'test');
    // The mute's org, as the handler builds it: on the connection the run reads through.
    const mute = muteOrgOf(conn);

    await mute.identity();
    await mute.query("SELECT Id FROM PermissionSet WHERE Name = 'Bypass'");
    await mute.createAssignment({ AssigneeId: USER, PermissionSetId: SET });
    await mute.deleteAssignment(ASSIGNMENT);

    // The identity reads the API's version root, then the identity URL.
    expect(asked).toHaveLength(5);
    expect(org.requestsSent?.()).toBe(5);
  });
});

const USER = '005000000000001AAA';
const ORG = '00D000000000001AAA';
const SET = '0PS000000000001AAA';
const ASSIGNMENT = '0Pa000000000001AAA';
