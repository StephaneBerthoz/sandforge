import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { ANOTHER_PID } from '../src/test/otherProcesses.js';
import { offDiskResult, summaryWords } from './mcpRunOffDisk.js';
import type { RunOnDisk } from './mcpRuns.js';

const HANDLE = 'mr-20261114-190012-a1b2';

let journalDir: string;

beforeEach(() => {
  journalDir = mkdtempSync(join(tmpdir(), 'sandforge-mcp-off-disk-'));
});

afterEach(() => {
  rmSync(journalDir, { recursive: true, force: true });
});

const onDisk = (over: Partial<RunOnDisk> = {}): RunOnDisk => ({
  meta: {
    handle: HANDLE,
    tool: 'clone_org',
    target: 'TGT',
    plan: 'co-20261114-190000-abcd',
    startedAt: '2026-11-14T19:00:12.000Z',
  },
  summary: {
    state: 'running',
    journal: '/runs/run.ndjson',
    written: 2,
    failed: 0,
    objectsWritten: 1,
  },
  ...over,
});

const read = async (run: RunOnDisk, stop = false) => {
  const result = await offDiskResult(journalDir, HANDLE, run, stop);
  return { ...result, text: result.content[0]?.text ?? '' };
};

describe('a run another server handed back', () => {
  it('is one that server still runs: said so, stopped there, its calls for once it has ended', async () => {
    const run = onDisk({ heldBy: { pid: ANOTHER_PID } });

    const status = await read(run);
    const stop = await read(run, true);

    expect(status.isError).toBe(false);
    expect(status.text).toContain('started it at 2026-11-14T19:00:12.000Z and still runs it');
    expect(status.text).toContain('So far: 2 records written, of 1 objects');
    expect(status.text).toContain('run_stop there, or closing that session');
    expect(status.text.indexOf('Once it has ended, and not before:')).toBeLessThan(
      status.text.indexOf('resume: true'),
    );
    expect(status.structuredContent.run).toMatchObject({
      state: 'elsewhere',
      process: ANOTHER_PID,
    });
    expect(stop.isError).toBe(true);
    expect(stop.text).toContain('Nothing was stopped');
    expect(stop.structuredContent.refusal).toMatchObject({ code: 'RUN_ELSEWHERE' });
  });

  it('is one not known yet to go on: said so, when to ask again, and its calls held back', async () => {
    const run = onDisk({ unsure: { pid: 4244, againInSeconds: 75 } });

    const status = await read(run);
    const stop = await read(run, true);

    expect(status.isError).toBe(false);
    expect(status.text).toContain('whether it goes on is not known yet');
    expect(status.text).toContain('Ask again in 75 seconds');
    expect(status.text).not.toContain('which stopped it as Ctrl-C stops it');
    expect(status.text.indexOf('Once it has ended, and not before:')).toBeLessThan(
      status.text.indexOf('resume: true'),
    );
    expect(status.structuredContent.run).toMatchObject({
      state: 'unconfirmed',
      process: 4244,
      askAgainInSeconds: 75,
    });
    expect(stop.isError).toBe(true);
    expect(stop.text).toContain('Nothing was stopped');
    expect(stop.structuredContent.refusal).toMatchObject({ code: 'RUN_ELSEWHERE' });
  });

  it('is one whose script goes on after its server was killed: named by its process', async () => {
    const { text } = await read(onDisk({ heldBy: { pid: 4243, script: true } }), true);

    expect(text).toContain('has ended without stopping it, and its script still writes');
    expect(text).toContain('by ending process 4243 on this machine');
  });

  it('is one that server saw end, or that ended with it, its calls given at once', async () => {
    const meta = { ...onDisk().meta, endedAt: '2026-11-14T19:30:00.000Z' };

    const ended = await read(onDisk({ meta }), true);
    const gone = await read(onDisk());

    expect(ended.isError).toBe(false);
    expect(ended.text).toContain('saw it end at 2026-11-14T19:30:00.000Z');
    expect(ended.text).not.toContain('which stopped it');
    expect(gone.text).toContain('has ended, which stopped it as Ctrl-C stops it');
    expect(gone.text).toContain('it was cut without saying it stopped: 2 records written');
    expect(gone.text).toContain('run_remove with module "forge", org "TGT"');
    expect(gone.structuredContent.run).toMatchObject({ state: 'gone', target: 'TGT' });
  });

  it('offers no call of a run that wrote no journal and follows no plan', async () => {
    const { text } = await read({
      meta: { handle: HANDLE, tool: 'checkpoint_take', startedAt: '2026-11-14T19:00:12.000Z' },
    });

    expect(text.split('\n')).toHaveLength(1);
    expect(text).toContain('no summary of it is left.');
  });
});

describe('what a run wrote so far', () => {
  it('counts against its plan, with what the org refused and the journal', () => {
    expect(
      summaryWords(
        { state: 'running', journal: '/r.ndjson', written: 5, failed: 1, objectsWritten: 2 },
        9,
      ),
    ).toBe(
      '5 records written of the 9 its plan counted, of 2 objects, 1 refused by the org; its journal is /r.ndjson',
    );
  });
});
