import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';

import { ANOTHER_PID } from '../../test/otherProcesses.js';
import { noteRunWritten } from '../audit/auditTrail';
import { storageWrittenDirOf } from '../forge/storageWritten';
import { MaskingNoted, maskingUnderWay, maskingsElsewhere } from './maskingElsewhere';

const ORG = '00D000000000001AAA';
/** A process of this machine that is not this one and runs: what started this one. */
const OTHER_PROCESS = process.ppid;
const at = (minutes: number): Date => new Date(Date.UTC(2026, 11, 29, 9, 0) + minutes * 60_000);

describe('the maskings of an org under way in other programs of this machine', () => {
  let home: string;
  let before: string | undefined;

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'sandforge-masking-elsewhere-'));
    before = process.env['SANDFORGE_JOURNAL_DIR'];
    process.env['SANDFORGE_JOURNAL_DIR'] = home;
  });

  afterEach(() => {
    if (before === undefined) delete process.env['SANDFORGE_JOURNAL_DIR'];
    else process.env['SANDFORGE_JOURNAL_DIR'] = before;
    rmSync(home, { recursive: true, force: true });
  });

  const file = (): string => join(storageWrittenDirOf(), `${ORG.slice(0, 15)}.ndjson`);
  const lines = (): Array<Record<string, unknown>> =>
    readFileSync(file(), 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as Record<string, unknown>);
  /** Another program's note, as it leaves it in the file both read. */
  const noteOfOther = (note: Record<string, unknown> = {}): void => {
    mkdirSync(storageWrittenDirOf(), { recursive: true });
    const begun = {
      at: at(0).toISOString(),
      begunMB: 0,
      run: 'run-other',
      pid: OTHER_PROCESS,
      host: hostname(),
      action: 'anonymize_execute',
      side: 'extension',
      ...note,
    };
    appendFileSync(file(), `${JSON.stringify(begun)}\n`);
  };
  const options = (minutes: number) => ({ now: at(minutes), alive: () => true });

  it('names a masking another program noted, and none of this one nor of another act', () => {
    noteOfOther();
    noteOfOther({ run: 'run-restore', action: 'backup_restore' });
    new MaskingNoted({ operationId: 'run-own', orgId: ORG }, options(1)).begins();

    expect(maskingsElsewhere(ORG, options(2))).toEqual([
      {
        runId: 'run-other',
        startedAt: at(0).toISOString(),
        pid: OTHER_PROCESS,
        side: 'extension',
      },
    ]);
    expect(maskingsElsewhere(ORG, { now: at(2), alive: () => false })).toEqual([]);
  });

  it('has the last noted of two that begin together stop, whatever their clocks say', () => {
    const first = new MaskingNoted({ operationId: 'run-first', orgId: ORG }, options(5));
    expect(first.begins()).toBeUndefined();

    // Dated before the other, and added to the file after it.
    noteOfOther({ run: 'run-late', at: at(4).toISOString() });
    const again = new MaskingNoted({ operationId: 'run-first', orgId: ORG }, options(6));
    expect(again.begins()).toBeUndefined();
    const last = new MaskingNoted({ operationId: 'run-last', orgId: ORG }, options(3));
    expect(last.begins()?.runId).toBe('run-late');
  });

  it('notes itself again as it goes on, an hour at least apart, and once it ended no more', () => {
    const noted = new MaskingNoted({ operationId: 'run-long', orgId: ORG }, options(0));
    noted.goesOn(at(300));
    noted.begins();
    noted.goesOn(at(59));
    noted.goesOn(at(61));
    noted.goesOn(at(62));
    expect(lines().map((line) => line['at'])).toEqual([at(0), at(61)].map((d) => d.toISOString()));

    noted.ended();
    noted.goesOn(at(300));
    expect(lines()).toHaveLength(3);
    expect(lines().at(-1)).toMatchObject({ run: 'run-long', wrote: {} });
    expect(maskingsElsewhere(ORG, options(301))).toEqual([]);
  });

  it('notes no second end for a run its entry of the trail ended', () => {
    const run = { operationId: 'run-ended', orgId: ORG };
    const noted = new MaskingNoted(run, options(0));
    noted.begins();
    noteRunWritten({ ...run, action: 'anonymize_execute' });
    noted.ended();

    expect(lines().filter((line) => 'wrote' in line)).toHaveLength(1);
  });

  it('says what each voice can do about it', () => {
    const run = { runId: 'run-7', startedAt: at(0).toISOString(), pid: ANOTHER_PID };
    const said = maskingUnderWay([{ ...run, side: 'extension' }], 'uat');
    expect(said).toContain('Another masking of uat is under way: run run-7');
    expect(said).toContain(`by a VS Code window of this machine (process ${ANOTHER_PID})`);
    expect(said).toContain('Nothing was written.');
    expect(said).toContain('add --accept-other-masking');

    expect(maskingUnderWay([run], 'uat', 'page')).toContain("tick the confirmation's box");
    const step = maskingUnderWay([run], 'uat', 'step');
    expect(step).toContain('then run the pipeline again');
    for (const other of ['page', 'step'] as const) {
      expect(maskingUnderWay([run], 'uat', other)).not.toContain('--accept');
    }
  });
});
