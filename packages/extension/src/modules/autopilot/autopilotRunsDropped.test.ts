import { mkdtempSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  AUTOPILOT_RUNS_DROPPED_FILE,
  autopilotRunDropped,
  autopilotRunDroppedWords,
  autopilotRunsDropped,
} from './autopilotRunsDropped.js';
import { AUTOPILOT_RUNS_DIR, AutopilotRunKeeper, autopilotRuns } from './autopilotRuns.js';

const fakeId = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;
const TARGET = '00D000000000002AAA';

/** Keep a run of three accounts under `folder`; its records are all taken back when `deleted`. */
async function run(
  folder: string,
  runId: string,
  deleted: boolean,
  ...more: [Parameters<typeof autopilotRuns>[1]?, Parameters<typeof autopilotRuns>[2]?]
): Promise<void> {
  // Each a minute after the one before: begun in the same millisecond, neither is the oldest.
  vi.setSystemTime(Date.now() + 60_000);
  const runs = autopilotRuns(folder, ...more);
  const keeper = new AutopilotRunKeeper(runs, {
    runId,
    sourceOrgId: '00D000000000001AAA',
    targetOrgId: 'tgt',
    targetAlias: 'DEV',
    targetOrganizationId: TARGET,
  });
  await keeper.insert('Account', [{ Name: 'A' }, { Name: 'B' }, { Name: 'C' }], async () =>
    [1, 2, 3].map((n) => ({ id: fakeId('001', n), success: true, errors: [] })),
  );
  await keeper.end({ status: 'success' });
  if (deleted) {
    await runs.updateRemoval(runId, () => ({
      undo: {
        removedAt: new Date().toISOString(),
        deleted: 3,
        alreadyGone: 0,
        kept: 0,
        refused: 0,
      },
      removalLeft: [],
    }));
  }
}
const store = (): string => mkdtempSync(join(tmpdir(), 'autopilot-dropped-'));
const filesOf = (folder: string): string[] =>
  readdirSync(join(folder, AUTOPILOT_RUNS_DIR)).filter((name) => name.endsWith('.ndjson'));
/** What the files of the runs take. */
const bytesOf = (folder: string): number =>
  readdirSync(join(folder, AUTOPILOT_RUNS_DIR)).reduce(
    (sum, name) => sum + statSync(join(folder, AUTOPILOT_RUNS_DIR, name)).size,
    0,
  );

describe('the Autopilot runs the bound on their files dropped', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-01T10:00:00Z') });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('keeps of one with nothing left that it was settled, once the soft bound dropped its file', async () => {
    const folder = store();
    const onDropped = vi.fn();
    await run(folder, 'gone', true);
    await run(folder, 'held', false);

    await run(folder, 'next', false, onDropped, { maxBytes: 10, hardMaxBytes: 1_000_000 });

    expect(filesOf(folder).sort()).toEqual(['held.ndjson', 'next.ndjson']);
    expect(await autopilotRunsDropped(folder).all()).toEqual([
      expect.objectContaining({ runId: 'gone', left: [] }),
    ]);
    expect(onDropped).not.toHaveBeenCalled();
  });

  it('names one the hard bound dropped while its records are in its org, with the line that lists them', async () => {
    const folder = store();
    const onDropped = vi.fn();
    await run(folder, 'held', false);
    await run(folder, 'later', false);
    // Room for one of the two: the oldest goes.
    const bounds = { maxBytes: 10, hardMaxBytes: Math.ceil(bytesOf(folder) * 0.75) };

    await run(folder, 'next', false, onDropped, bounds);

    expect(filesOf(folder)).not.toContain('held.ndjson');
    expect(onDropped).toHaveBeenCalledTimes(1);
    const [dropped] = onDropped.mock.calls[0] ?? [];
    expect(dropped).toMatchObject({
      runId: 'held',
      targetAlias: 'DEV',
      left: [{ objectApiName: 'Account', count: 3 }],
    });
    const words = autopilotRunDroppedWords(dropped, 'npx sandforge cleanup');
    expect(words).toContain('the record of the Autopilot run held, started ');
    expect(words).toContain('3 of its records still in DEV: Account (3).');
    expect(words).toMatch(
      /npx sandforge cleanup --target DEV --since \d{4}-\d\d-\d\d --objects Account --max 3 --dry-run$/,
    );
    // Counts and dates alone: the bound dropped its ids.
    const index = readFileSync(join(folder, AUTOPILOT_RUNS_DROPPED_FILE), 'utf8');
    expect(index).toContain('"runId":"held"');
    expect(index).not.toContain(fakeId('001', 1));
  });

  it('says nothing of a run that created nothing', () => {
    expect(
      autopilotRunDropped({
        runId: 'empty',
        targetOrgId: 'tgt',
        startedAt: '2026-12-01T10:00:00.000Z',
        created: [],
      } as unknown as Parameters<typeof autopilotRunDropped>[0]),
    ).toBeUndefined();
  });
});
