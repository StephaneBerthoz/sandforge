import { rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { Connection } from 'jsforce';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { storageWrittenDirOf } from '../../src/modules/forge/storageWritten.js';
import { JOBS_SETTLED_FOLDER, jobSettled } from '../../src/modules/sync/settledJobs.js';
import { RELAYED_BY_VARIABLE } from '../scriptRunner.js';
import { settleOwnJobs, unreadJobsLines } from './ownJobsUnread.js';

const JOB = '750000000000001AAA';
const OTHER = '750000000000002AAA';

afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(join(dirname(storageWrittenDirOf()), JOBS_SETTLED_FOLDER), {
    recursive: true,
    force: true,
  });
});

describe('unreadJobsLines', () => {
  it('says what settles the jobs a removal waits for, and nothing when it waits for none', () => {
    expect(unreadJobsLines({})).toEqual([]);
    expect(unreadJobsLines({ unreadJobs: [JOB, OTHER] })).toEqual([
      "Once Bulk Data Load Jobs in the org's Setup says they have ended, " +
        `--accept-unread-job ${JOB} --accept-unread-job ${OTHER} says so to every command of ` +
        'this machine.',
    ]);
  });

  it('names whose line takes the flag to the reader of a command that does not', () => {
    vi.stubEnv(RELAYED_BY_VARIABLE, 'sandforge mcp');
    expect(unreadJobsLines({ unreadJobs: [JOB] })[0]).toContain(
      `ended, this script's own removal with --accept-unread-job ${JOB} says so`,
    );
  });
});

describe('settleOwnJobs', () => {
  it('takes the word for a job of the run that deleted records, and leaves the others to its file', async () => {
    const asked: string[] = [];
    const conn = {
      bulk2: {
        job: (_type: string, { id }: { id: string }) => {
          asked.push(id);
          return {
            check: async () => {
              throw new Error('INSUFFICIENT_ACCESS: not your job');
            },
          };
        },
      },
    } as unknown as Connection;
    const at = '2026-12-01T08:00:00.000Z';
    const run = { deletesOpen: [{ objectApiName: 'Contact', ids: ['003A'], at, job: JOB }] };

    await settleOwnJobs(run, [JOB, OTHER], conn);

    expect([jobSettled(JOB), jobSettled(OTHER)]).toEqual([true, false]);
    expect(new Set(asked)).toEqual(new Set([JOB]));
  });
});
