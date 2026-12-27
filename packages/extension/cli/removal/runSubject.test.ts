import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { nodeSyncRunCreations, type SyncRunKept } from '../../src/modules/sync/SyncRunCreations.js';
import {
  removalsPathOf,
  subjectOfRunFile,
  subjectOfSummary,
  sweptOfSummary,
  type SummaryOfRun,
} from './runSubject.js';

const USER = '005000000000001AAA';

/** The run a summary names: two accounts, in TGT. */
function summaryOf(overrides: Partial<SummaryOfRun> = {}): SummaryOfRun {
  return {
    target: 'TGT',
    runId: 'run-1',
    result: { runUserId: USER },
    run: (earlier) =>
      ({
        runId: 'run-1',
        configId: 'cfg',
        configName: 'cfg',
        sourceOrgId: 'TGT',
        targetOrgId: 'TGT',
        startedAt: '2026-12-01T10:00:00.000Z',
        created: [{ objectApiName: 'Account', ids: ['001000000000001AAA'] }],
        ...(earlier ? { removal: earlier } : {}),
      }) as SyncRunKept,
    ...overrides,
  };
}

/** Stop at `process.exit`, with its code and what was written to stderr. */
function stubExit(): { code: () => number | undefined; stderr: () => string } {
  let code: number | undefined;
  let stderr = '';
  vi.spyOn(process, 'exit').mockImplementation(((c?: number) => {
    code = c;
    throw new Error(`exit ${c}`);
  }) as never);
  vi.spyOn(process.stderr, 'write').mockImplementation(((chunk: string) => {
    stderr += chunk;
    return true;
  }) as never);
  return { code: () => code, stderr: () => stderr };
}

describe('the run a removal takes back', () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'sandforge-run-subject-'));
  });

  afterEach(() => {
    vi.restoreAllMocks();
    rmSync(dir, { recursive: true, force: true });
  });

  it('keeps what a removal did beside the summary, whole and its owner’s alone, and the next one reads it', async () => {
    const summaryPath = join(dir, 'run.json');
    writeFileSync(summaryPath, '{}');
    const args = { summaryPath, target: 'TGT' };
    const read = () => ({ summary: summaryOf() });

    const first = await subjectOfSummary({ args, read, say: vi.fn() });
    expect(first.runUserId).toBe(USER);
    await first.updateRemoval((state) => ({ ...state, removalSpans: [] }));

    const file = removalsPathOf(summaryPath);
    expect(JSON.parse(readFileSync(file, 'utf8'))).toMatchObject({ version: 1, runId: 'run-1' });
    if (process.platform !== 'win32') expect(statSync(file).mode & 0o777).toBe(0o600);
    expect((await subjectOfSummary({ args, read, say: vi.fn() })).earlier).toEqual({
      removalSpans: [],
    });
  });

  it('reads no removals of another run, and says so', async () => {
    const summaryPath = join(dir, 'run.json');
    writeFileSync(summaryPath, '{}');
    writeFileSync(removalsPathOf(summaryPath), JSON.stringify({ version: 1, runId: 'other' }));
    const say = vi.fn();

    const subject = await subjectOfSummary({
      args: { summaryPath, target: 'TGT' },
      read: () => ({ summary: summaryOf() }),
      say,
    });

    expect(subject.earlier).toBeUndefined();
    expect(say).toHaveBeenCalledWith(
      `${removalsPathOf(summaryPath)} is of another run: it is not read, and this removal's takes its place`,
    );
  });

  it("reads what the removals kept beside the run's file wrote to its records", async () => {
    // A later run's removal, from its own file, noted here what it gave back.
    const runs = nodeSyncRunCreations(dir, '');
    const stamps = { '001000000000001AAA': '2026-12-01T12:00:00.000Z' };
    const lines = [
      {
        run: {
          runId: 'run-1',
          configId: 'cfg',
          configName: 'cfg',
          sourceOrgId: 'SRC',
          targetOrgId: 'TGT',
          startedAt: '2026-12-01T10:00:00.000Z',
        },
      },
      { object: 'Account', created: ['001000000000001AAA'], at: '2026-12-01T10:00:01.000Z' },
    ];
    const runFile = runs.pathOf('run-1');
    writeFileSync(runFile, lines.map((line) => `${JSON.stringify(line)}\n`).join(''));
    await runs.updateRemoval('run-1', () => ({ removalStamps: stamps, removalLeft: [] }));
    const summaryPath = join(dir, 'run.json');
    writeFileSync(summaryPath, '{}');

    const subject = await subjectOfSummary({
      args: { summaryPath, target: 'TGT' },
      read: () => ({ summary: summaryOf({ runFile }) }),
      say: vi.fn(),
    });

    expect(subject.earlier).toEqual({ removalStamps: stamps });
    expect(subject.run.removal).toEqual({ removalStamps: stamps });
    expect(subject.beside).toMatchObject({ run: { runId: 'run-1' } });
  });

  it('refuses before any org a summary of another target, and one its command refuses', async () => {
    const summaryPath = join(dir, 'run.json');
    writeFileSync(summaryPath, '{}');
    const exit = stubExit();

    await expect(
      subjectOfSummary({
        args: { summaryPath, target: 'OTHER' },
        read: () => ({ summary: summaryOf() }),
        say: vi.fn(),
      }),
    ).rejects.toThrow('exit 2');
    expect(exit.stderr()).toContain('The run wrote to TGT, and what it created is removed from');
    await expect(
      subjectOfSummary({
        args: { summaryPath, target: 'TGT' },
        read: () => ({ refusal: 'is the summary of a dry run.' }),
        say: vi.fn(),
      }),
    ).rejects.toThrow('exit 2');
    expect(exit.stderr()).toContain(`--remove ${summaryPath} is the summary of a dry run.`);
  });

  it('refuses a run file of another command, naming the command', async () => {
    const file = join(dir, 'run-1.ndjson');
    writeFileSync(
      file,
      `${JSON.stringify({
        run: {
          runId: 'run-1',
          configId: 'cfg',
          configName: 'cfg',
          sourceOrgId: 'SRC',
          targetOrgId: 'TGT',
          startedAt: '2026-12-01T10:00:00.000Z',
        },
      })}\n`,
    );
    const exit = stubExit();

    await expect(
      subjectOfRunFile({
        file,
        args: { target: 'TGT' },
        command: 'sandforge seed',
        ofCommand: (run) => run.configId === 'sandforge-seed',
        organizationIdOf: () => undefined,
      }),
    ).rejects.toThrow('exit 2');
    expect(exit.stderr()).toBe(`--remove ${file} names no run of sandforge seed.\n`);
  });

  it('tells the sweep the user and the mute a summary keeps, and leaves out what does not read', () => {
    expect(sweptOfSummary({ runUserId: USER })).toEqual({ runUserId: USER });
    expect(sweptOfSummary({ runUserId: 'not an id', mutedAutomation: 'nothing' })).toEqual({});
  });
});
