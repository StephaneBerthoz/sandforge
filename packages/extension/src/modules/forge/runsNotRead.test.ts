import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ForgeRemovalPlan } from '@sandforge/shared';
import type { SyncRunKept } from '../sync/SyncRunCreations.js';
import { mayHaveWritten } from './runsBesideCalls.js';
import { filesNotRead, keptRunsRead, plansRead, runNotRead } from './runsNotRead.js';

const MINUTE = 60_000;
const SENT = Date.parse('2026-09-20T10:00:00.000Z');
const CALL = { from: SENT, to: SENT + 10 * MINUTE };

describe('the runs whose file does not read', () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'sandforge-not-read-'));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  const fileOf = (minutes: number): string => {
    const file = join(dir, `run-${minutes}.ndjson`);
    writeFileSync(file, '');
    const at = new Date(SENT + minutes * MINUTE);
    utimesSync(file, at, at);
    return file;
  };

  it('may have written during a call unless its file was last written ten minutes and more before', () => {
    const during = fileOf(2);
    const since = fileOf(90);

    expect(mayHaveWritten(runNotRead(during), 'Lead', CALL)).toEqual({
      notRead: during,
      to: new Date(SENT + 2 * MINUTE).toISOString(),
    });
    expect(mayHaveWritten(runNotRead(since), 'Lead', CALL)).toMatchObject({ notRead: since });
    // Its own last call, sent once the file was written, may have run on.
    expect(mayHaveWritten(runNotRead(fileOf(-9)), 'Lead', CALL)).toBeDefined();
    expect(mayHaveWritten(runNotRead(fileOf(-12)), 'Lead', CALL)).toBeUndefined();
  });

  it('may have written at any time when it is a folder that does not read, or nothing dates it', () => {
    const old = new Date(SENT - 90 * MINUTE);
    utimesSync(dir, old, old);

    // A run adds to its file without a change to the folder's date.
    expect(mayHaveWritten(runNotRead(dir), 'Lead', CALL)).toEqual({ notRead: dir });
    const gone = join(dir, 'gone.ndjson');
    expect(mayHaveWritten(runNotRead(gone), 'Lead', CALL)).toEqual({ notRead: gone });
    expect(mayHaveWritten(runNotRead(), 'Lead', CALL)).toEqual({});
  });

  it('looks at each file that tells of runs, and tells of those there that do not read', () => {
    // A folder where the file goes does not read as one, on every system.
    expect(filesNotRead([undefined, fileOf(2), join(dir, 'gone.ndjson'), dir])).toEqual([
      runNotRead(dir),
    ]);
  });

  it('gives the plans kept, and apart the clones of the org whose plan does not read, up to when each was recorded', async () => {
    const plan = { forgeId: 'f-1', targetOrgId: 'org-1' } as ForgeRemovalPlan;
    const file = fileOf(2);
    const recorded = new Date(SENT - 45 * MINUTE).toISOString();
    const store = {
      list: async () => [plan],
      unreadPlans: async () => [
        { file, forgeId: 'f-2', targetOrgId: 'org-1', timestamp: recorded },
        { file, forgeId: 'f-3', targetOrgId: 'org-2', timestamp: recorded },
        { file, forgeId: 'f-told', targetOrgId: 'org-1' },
        { file },
      ],
    };

    const { plans, notRead } = await plansRead(store, 'org-1', 'f-told');

    expect(plans).toEqual([plan]);
    expect(notRead).toEqual([{ ...runNotRead(file), to: Date.parse(recorded) }, runNotRead(file)]);
    expect(notRead.map((run) => mayHaveWritten(run, 'Lead', CALL) !== undefined)).toEqual([
      false,
      true,
    ]);
    expect(await plansRead(undefined, 'org-1')).toEqual({ plans: [], notRead: [] });
    const refused = { ...store, list: () => Promise.reject(new Error('EACCES')) };
    expect(await plansRead(refused, 'org-1')).toEqual({ plans: [], notRead: [runNotRead()] });
  });

  it('gives the runs a store keeps, and apart those it cannot read, the whole store among them', async () => {
    const run = { runId: 'r-1' } as SyncRunKept;
    const file = fileOf(2);
    const list = vi.fn(async (onUnread?: (path: string, why: string) => void) => {
      onUnread?.(file, 'EACCES');
      return [run];
    });

    expect(await keptRunsRead({ list })).toEqual({ kept: [run], notRead: [runNotRead(file)] });
    expect(await keptRunsRead(undefined)).toEqual({ kept: [], notRead: [] });
    expect(await keptRunsRead({ list: () => Promise.reject(new Error('EIO')) })).toEqual({
      kept: [],
      notRead: [runNotRead()],
    });
  });
});
