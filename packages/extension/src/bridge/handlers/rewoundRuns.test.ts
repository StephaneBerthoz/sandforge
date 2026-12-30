import { describe, expect, it, vi } from 'vitest';
import type { CheckpointRewindListed, ForgeExecutionResult } from '@sandforge/shared';

import { rewoundRunsIn } from './rewoundRuns.js';

const { warn } = vi.hoisted(() => ({ warn: vi.fn() }));
vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn, error: vi.fn(), debug: vi.fn() },
}));

const REWIND = {
  kind: 'rewind',
  rewindId: 'rw-20260924-120000-aaaa',
  checkpointId: 'ck-20260924-090000-aaaa',
  checkpointName: 'Before UAT',
  organizationId: '00D000000000001EAA',
  mode: 'everything',
  objects: ['Account'],
  readFrom: '2026-09-24T09:00:00.000Z',
  takenAt: '2026-09-24T09:05:00.000Z',
  startedAt: '2026-09-24T12:00:00.000Z',
  endedAt: '2026-09-24T12:10:00.000Z',
  status: 'success',
  totals: { deleted: 1, restored: 0, undeleted: 0, recreated: 0 },
  orgIds: ['tgt-org'],
} as unknown as CheckpointRewindListed;

/** A clone into the org that ended at `timestamp`, a minute after it began. */
const ran = (timestamp: string): ForgeExecutionResult =>
  ({
    forgeId: 'forge-1',
    targetOrgId: 'tgt-org',
    timestamp,
    duration: 60_000,
    createdCount: 1,
    idRemapCount: 1,
    idRemapCreated: [{ objectApiName: 'Account', sourceIds: ['001000000000001AAA'] }],
  }) as unknown as ForgeExecutionResult;

describe('what the rewinds of an org did of its runs', () => {
  it('is told of each by the ledger of that org, asked once', async () => {
    const kept = vi.fn(() => Promise.resolve([REWIND]));
    const rewound = await rewoundRunsIn('tgt-org', kept);
    expect(rewound(ran('2026-09-24T10:00:00.000Z'))).toEqual({
      whole: true,
      at: '2026-09-24T12:10:00.000Z',
    });
    expect(rewound(ran('2026-09-24T08:00:00.000Z'))).toBeUndefined();
    expect(kept.mock.calls).toEqual([[['tgt-org']]]);
  });

  it('is nothing where no ledger is read, which the log says of one that could not be', async () => {
    const after = ran('2026-09-24T10:00:00.000Z');
    expect((await rewoundRunsIn('tgt-org', undefined))(after)).toBeUndefined();
    expect(warn).not.toHaveBeenCalled();
    const refused = () => Promise.reject(new Error('EACCES: permission denied'));
    expect((await rewoundRunsIn('tgt-org', refused))(after)).toBeUndefined();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('EACCES'));
  });
});
