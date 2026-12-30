import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CALL_PRINTS } from '../src/core/common/callPrints.js';
import { readRunFile, type SyncRunKept } from '../src/modules/sync/SyncRunCreations.js';
import { withBrokenCallsOfRunFile } from './summaryBrokenCalls.js';

const AT = '2026-12-01T10:00:00.000Z';

/** A run's file, of `runId`, ended after a call of 3 Contact that broke once out. */
function fileOf(path: string, runId: string): string {
  writeFileSync(
    path,
    [
      {
        run: {
          runId,
          configId: 'c',
          configName: 'c',
          sourceOrgId: 'S',
          targetOrgId: 'T',
          startedAt: AT,
        },
      },
      { sending: { object: 'Contact', rows: 3, at: AT } },
      { broken: { object: 'Contact', rows: 3, at: AT, brokeAt: '2026-12-01T10:00:02.000Z' } },
      { end: { at: '2026-12-01T10:00:03.000Z', status: 'partial' } },
    ]
      .map((line) => JSON.stringify(line))
      .join('\n') + '\n',
  );
  return path;
}

/** The run as its summary builds it, naming no call. */
const fromSummary = (runId: string): SyncRunKept => ({
  runId,
  configId: 'c',
  configName: 'c',
  sourceOrgId: 'S',
  targetOrgId: 'T',
  startedAt: AT,
  created: [],
});

describe('withBrokenCallsOfRunFile', () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'summary-broken-'));
    mkdirSync(join(dir, 'runs'), { recursive: true });
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('reads the calls that broke of the file of that same run, with its store', () => {
    const file = fileOf(join(dir, 'runs', 'run-1.ndjson'), 'run-1');

    const { run, callStore } = withBrokenCallsOfRunFile(fromSummary('run-1'), file);

    expect(run.brokenCalls).toEqual([{ objectApiName: 'Contact', rows: 3, at: AT }]);
    expect(callStore).toBeDefined();
  });

  it('reads the upserts whose every record the file names, for the removal to look for them', () => {
    const file = join(dir, 'runs', 'run-1.ndjson');
    const held = '003000000000001AAA';
    writeFileSync(
      file,
      [
        { run: { ...fromSummary('run-1'), created: undefined } },
        { overwriting: { object: 'Contact', backup: 'sync-1', ids: [held], at: AT } },
        { sending: { object: 'Contact', rows: 1, at: AT, upsert: true } },
        { broken: { object: 'Contact', rows: 1, at: AT, brokeAt: AT } },
        { end: { at: '2026-12-01T10:00:03.000Z', status: 'partial' } },
      ]
        .map((line) => JSON.stringify(line))
        .join('\n') + '\n',
    );

    const { run, callStore } = withBrokenCallsOfRunFile(fromSummary('run-1'), file);

    expect(run.brokenCalls).toBeUndefined();
    expect(run.upsertsNamed).toEqual([
      expect.objectContaining({ objectApiName: 'Contact', rows: 1, ids: [held], broke: true }),
    ]);
    expect(callStore).toBeDefined();
  });

  it('reads what tells the records of those calls, kept beside the file', () => {
    const file = fileOf(join(dir, 'runs', 'run-1.ndjson'), 'run-1');
    const call = { at: AT, fields: ['LastName'], shapes: [{ of: [0], prints: ['abcdefghijkl'] }] };
    const key = 'k'.repeat(43);
    writeFileSync(
      join(dir, 'runs', 'run-1.prints.json'),
      JSON.stringify({ version: 1, key, calls: [{ object: 'Contact', ...call }] }),
    );

    const { run } = withBrokenCallsOfRunFile(fromSummary('run-1'), file);

    expect(run[CALL_PRINTS]).toEqual([{ objectApiName: 'Contact', key, ...call }]);
  });

  it('reads how far the org’s clock stood as the run wrote, of a run no call of which broke', () => {
    const clock = [{ at: AT, ahead: 300_000 }];
    const file = join(dir, 'runs', 'run-1.ndjson');
    writeFileSync(
      file,
      [
        { run: { ...fromSummary('run-1'), created: undefined } },
        { writing: { object: 'Contact', rows: 3, at: AT } },
        { clock: clock[0] },
        { end: { at: '2026-12-01T10:00:03.000Z', status: 'success' } },
      ]
        .map((line) => JSON.stringify(line))
        .join('\n') + '\n',
    );

    expect(withBrokenCallsOfRunFile(fromSummary('run-1'), file)).toEqual({
      run: { ...fromSummary('run-1'), clock },
    });
    // The file of another run says nothing of this one's.
    expect(withBrokenCallsOfRunFile(fromSummary('run-2'), file)).toEqual({
      run: fromSummary('run-2'),
    });
  });

  it('reads the update of its own records and the delete a run had no answer of, which the org may have dated after it ended', () => {
    const [own, held] = ['003000000000001AAA', '003000000000002AAA'];
    const file = join(dir, 'runs', 'run-1.ndjson');
    writeFileSync(
      file,
      [
        { run: { ...fromSummary('run-1'), created: undefined } },
        { object: 'Contact', created: [own], at: AT },
        {
          overwritingAgain: {
            object: 'Contact',
            ids: [own],
            at: AT,
            sent: { fields: ['ReportsToId'], digests: ['0123456789abcdef'] },
          },
        },
        { writing: { object: 'Contact', rows: 1, at: AT } },
        { deleting: { object: 'Contact', ids: [held], at: AT } },
        { end: { at: '2026-12-01T10:00:03.000Z', status: 'partial' } },
      ]
        .map((line) => JSON.stringify(line))
        .join('\n') + '\n',
    );
    const kept = readRunFile(readFileSync(file, 'utf8'));

    const { run, callStore } = withBrokenCallsOfRunFile(fromSummary('run-1'), file);

    expect(run.updatesOpen).toEqual([
      expect.objectContaining({ objectApiName: 'Contact', ids: [own] }),
    ]);
    expect(run.deletesOpen).toEqual([
      expect.objectContaining({ objectApiName: 'Contact', ids: [held] }),
    ]);
    expect(run).toMatchObject({ updatesOpen: kept?.updatesOpen, deletesOpen: kept?.deletesOpen });
    expect(callStore).toBeUndefined();
  });

  it('reads nothing, and gives no store to write with, of the run’s file under another name', () => {
    // Settled there, the mark would land in a copy the run's removals never read.
    const file = fileOf(join(dir, 'runs', 'copy.ndjson'), 'run-1');

    const { run, callStore } = withBrokenCallsOfRunFile(fromSummary('run-1'), file);

    expect(run.brokenCalls).toBeUndefined();
    expect(callStore).toBeUndefined();
  });

  it('reads nothing, and gives no store to write with, of the file of another run, under this run’s name', () => {
    // Named as the run's, the file is another run's: its calls are not this one's.
    const file = fileOf(join(dir, 'runs', 'run-1.ndjson'), 'run-2');
    const before = readFileSync(file, 'utf8');

    const { run, callStore } = withBrokenCallsOfRunFile(fromSummary('run-1'), file);

    expect(run.brokenCalls).toBeUndefined();
    expect(callStore).toBeUndefined();
    expect(readRunFile(readFileSync(file, 'utf8'))?.brokenCalls).toHaveLength(1);
    expect(readFileSync(file, 'utf8')).toBe(before);
  });
});
