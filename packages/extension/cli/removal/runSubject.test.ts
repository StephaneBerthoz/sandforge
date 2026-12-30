import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { copyFileSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { nodeSyncRunCreations, type SyncRunKept } from '../../src/modules/sync/SyncRunCreations.js';
import { writtenEarlier } from '../../src/test/writtenBy.js';
import {
  recordsOfSummary,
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

describe('the records a summary names of its run', () => {
  const [A, B] = ['001000000000001AAA', '001000000000002AAA'];

  it('are those of each object it names some of, and those someone changed as it wrote', () => {
    const backup = 'sync-before-run-1';
    expect(
      recordsOfSummary({
        objects: [
          { objectApiName: 'Account', ids: [A] },
          { objectApiName: 'Contact', ids: [] },
        ],
        overwritten: [
          { objectApiName: 'Account', backup, ids: [B] },
          { objectApiName: 'Contact', backup, ids: [] },
        ],
        deleted: [{ objectApiName: 'Contact', ids: [] }],
        changedAsItWrote: [B],
      }),
    ).toEqual({
      created: [{ objectApiName: 'Account', ids: [A] }],
      overwritten: [{ objectApiName: 'Account', backup, ids: [B] }],
      changedAsItWrote: [B],
    });
  });

  it('are none of a summary that says nothing it created', () => {
    expect(recordsOfSummary(undefined)).toEqual({ created: [] });
  });
});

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
    // And the run, what someone had changed before it wrote to it again.
    const at = '2026-12-01T10:00:30.000Z';
    const before = [{ id: '001000000000001AAA', at, by: '005000000000002AAA' }];
    const found = { objectApiName: 'Account', records: 0, by: [], before };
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
      { changedBefore: found },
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
    expect(subject.run.changedBefore).toEqual([found]);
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
    expect(exit.stderr()).toContain('The run wrote to TGT, and what it created is deleted from');
    await expect(
      subjectOfSummary({
        args: { summaryPath, target: 'TGT' },
        read: () => ({ refusal: 'is the summary of a dry run.' }),
        say: vi.fn(),
      }),
    ).rejects.toThrow('exit 2');
    expect(exit.stderr()).toContain(`--remove ${summaryPath} is the summary of a dry run.`);
  });

  it('refuses what earlier removals did once it does not read, beside the summary or the run file', async () => {
    const summaryPath = join(dir, 'run.json');
    writeFileSync(summaryPath, '{}');
    const beside = removalsPathOf(summaryPath);
    writeFileSync(beside, '{"runId":"run-1","removal');
    const exit = stubExit();
    const say = vi.fn();
    const ofSummary = (): Promise<unknown> =>
      subjectOfSummary({
        args: { summaryPath, target: 'TGT' },
        read: () => ({ summary: summaryOf() }),
        say,
      });

    // Cut short, it named no run and was taken for another's, then written over.
    await expect(ofSummary()).rejects.toThrow('exit 2');
    expect(exit.stderr()).toBe(
      `${beside} does not read as what earlier removals did: it is not JSON. ` +
        'Move it aside to have the run read as one no removal deleted anything of.\n',
    );
    expect(say).not.toHaveBeenCalled();
    expect(readFileSync(beside, 'utf8')).toBe('{"runId":"run-1","removal');

    const runId = 'sandforge-seed-40b6a661-932c-4ae8-a39f-a25d6d3fae54';
    const file = join(dir, `${runId}.ndjson`);
    copyFileSync(writtenEarlier('seedRun'), file);
    writeFileSync(join(dir, `${runId}.removal.json`), '{"undo":7}');
    await expect(
      subjectOfRunFile({
        file,
        args: { target: 'TGT' },
        command: 'sandforge seed',
        ofCommand: () => true,
      }),
    ).rejects.toThrow('exit 2');
    expect(exit.stderr()).toMatch(/\.removal\.json, which does not read \(version: .*\)\. Put/);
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
      }),
    ).rejects.toThrow('exit 2');
    expect(exit.stderr()).toBe(`--remove ${file} names no run of sandforge seed.\n`);
  });

  it('tells the sweep the user and the mute a summary keeps, and leaves out what does not read', () => {
    expect(sweptOfSummary({ runUserId: USER })).toEqual({ runUserId: USER });
    expect(sweptOfSummary({ runUserId: 'not an id', mutedAutomation: 'nothing' })).toEqual({});
  });
});
