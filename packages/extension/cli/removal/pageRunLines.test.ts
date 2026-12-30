import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { SyncRunKept } from '../../src/modules/sync/SyncRunCreations.js';
import { fakeId } from '../../src/test/sampleSource.js';
import { journalDirOf } from '../journalDir.js';
import {
  configurationUntoldLine,
  copiesBeside,
  mappingsUnknownWords,
  maskingsUntoldLines,
  notInStoreLine,
} from './pageRunLines.js';

const PAGE: SyncRunKept = {
  runId: 'run-1',
  configId: 'cfg-1',
  configName: 'Accounts',
  sourceOrgId: fakeId('00D', 1),
  targetOrgId: fakeId('00D', 2),
  startedAt: '2026-10-14T08:00:00.000Z',
  created: [],
};
const LINE: SyncRunKept = { ...PAGE, sourceOrgId: 'SRC', targetAlias: 'TGT' };
/** As a page keeps it, in the storage folder of the extension, and as a command line does, in its own. */
const page = { run: PAGE, runFile: join('/', 'storage', 'sync-runs', 'run-1.ndjson') };
const line = { run: LINE, runFile: join(journalDirOf(), 'sync-runs', 'run-1.ndjson') };

describe('what a command says of a run whose configuration VS Code keeps', () => {
  it('never asks for a --store it does not have, and says how its next run copies the records again', () => {
    const said = configurationUntoldLine(page, 'cfg-1', '--store');

    expect(said).toContain('the configuration Accounts of the Sync page');
    expect(said).toContain('Run full next time');
    expect(said).not.toContain('--store');
    expect(notInStoreLine(page, 'cfg-1', 'dir')).toContain('leave --store out');
    expect(mappingsUnknownWords(page, '--store')).toContain('in the History tab');
    expect(mappingsUnknownWords(page, '--store')).not.toContain('--store');
  });

  it('asks for the --store of a run of the command line', () => {
    expect(configurationUntoldLine(line, 'cfg-1', '--store')).toContain('Give --store with');
    expect(notInStoreLine(line, 'cfg-1', 'dir')).toBe(
      'dir holds no configuration cfg-1: give the --store the run was made with.',
    );
    expect(mappingsUnknownWords(line, '--store')).toContain('give --store to compare');
  });

  it("asks for it too of a pipeline's run an earlier version made in a terminal, whose file names its org as a page's does", () => {
    const pipeline = { ...line, run: PAGE };

    expect(configurationUntoldLine(pipeline, 'cfg-1', '--store')).toContain('Give --store with');
    expect(notInStoreLine(pipeline, 'cfg-1', 'dir')).toContain('give the --store the run was made');
    expect(mappingsUnknownWords(pipeline, '--store')).toContain('give --store to compare');
    expect(maskingsUntoldLines(pipeline, [{}], 'TGT')).toEqual([]);
  });

  it('names no configuration for a Real-Time session, which was of none', () => {
    expect(
      configurationUntoldLine(
        { ...page, run: { ...PAGE, realtime: true } },
        'realtime:run-1',
        '--store',
      ),
    ).toBeUndefined();
  });

  it('says a masking stopped in VS Code is not told of what a page run gets back', () => {
    const [said] = maskingsUntoldLines(page, [{}], 'TGT');
    expect(said).toContain('a masking of TGT left stopped in VS Code is not told');
    expect(said).toContain('from the Sync page instead');
    expect(maskingsUntoldLines(page, [], 'TGT')).toEqual([]);
    expect(maskingsUntoldLines(line, [{}], 'TGT')).toEqual([]);
  });
});

describe("the records each source record became, kept beside a run's file", () => {
  let home: string;
  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'sandforge-copies-beside-'));
  });
  afterEach(() => {
    rmSync(home, { recursive: true, force: true });
  });

  it('are read from there when the extension keeps them, and nowhere made', () => {
    const file = join(home, 'sync-runs', 'run-1.ndjson');
    expect(copiesBeside(file)).toBeUndefined();
    expect(copiesBeside(undefined)).toBeUndefined();

    mkdirSync(join(home, 'sync-links'));
    expect(copiesBeside(file)).toBeDefined();
    expect(copiesBeside(join(home, 'run-1.ndjson'))).toBeUndefined();
  });
});
