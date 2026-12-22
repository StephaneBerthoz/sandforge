import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { ForgeGraph, ForgeOwnersReport } from '@sandforge/shared';

vi.mock('../src/core/connection/sfRun.js', () => ({ askSf: vi.fn() }));

import {
  cliRunSetup,
  executeOptions,
  jsonResult,
  ownerLines,
  parseArgs,
  summaryLines,
  tablesRunConfig,
  wholeOrgRunConfig,
} from './sandforge-clone';
import type { ExecutionSummary } from '../src/modules/forge/ForgeExecutor.js';

/*
 * Whose the records of a clone go in as (`--owners same|me`), the words of a
 * checkpoint's replay: by default a clone of a record or from a query gives
 * them the user it writes as, and a clone of whole tables or of the whole org
 * keeps the owners the target holds under their Id. The summary, and the
 * JSON a CI job reads, count what became of them.
 */

/** Thrown in place of `process.exit` so a test can read the code it was given. */
class ExitCalled extends Error {
  constructor(readonly code: number | undefined) {
    super(`process.exit(${String(code)})`);
  }
}

const RECORD = '001000000000001AAA';

/** A clone of one record, with `extra` flags appended. */
function argv(...extra: string[]): string[] {
  return [
    'node',
    'sandforge-clone.ts',
    '--record',
    RECORD,
    '--source',
    'SRC',
    '--target',
    'TGT',
    ...extra,
  ];
}

const GRAPH: ForgeGraph = {
  nodes: [],
  edges: [],
  totalRecords: 0,
  estimatedSizeMB: 0,
  estimatedDurationSeconds: 0,
};

describe('sandforge-clone --owners', () => {
  let stderr: string;
  let dir: string;

  beforeEach(() => {
    stderr = '';
    dir = mkdtempSync(join(tmpdir(), 'sandforge-owners-'));
    vi.spyOn(process, 'exit').mockImplementation((code?: string | number | null) => {
      throw new ExitCalled(typeof code === 'number' ? code : undefined);
    });
    vi.spyOn(process.stderr, 'write').mockImplementation((chunk: string | Uint8Array) => {
      stderr += String(chunk);
      return true;
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    rmSync(dir, { recursive: true, force: true });
  });

  it('asks the run for same or me as given, and says nothing when not given', () => {
    const same = parseArgs(argv('--owners', 'same'));
    expect(same.owners).toBe('same');
    expect(executeOptions(same, GRAPH, []).owners).toBe('same');
    expect(executeOptions(parseArgs(argv('--owners', 'me')), GRAPH, []).owners).toBe('me');

    const unsaid = parseArgs(argv());
    expect(unsaid.owners).toBeUndefined();
    // Left to the run: a clone of a record keeps giving its records the user
    // it writes as.
    expect(executeOptions(unsaid, GRAPH, [])).not.toHaveProperty('owners');
  });

  it('refuses a word that is neither same nor me, before any org is read', () => {
    expect(() => parseArgs(argv('--owners', 'match'))).toThrow(ExitCalled);
    expect(stderr).toContain('--owners takes same');
    expect(stderr).toContain('not "match"');
  });

  it('gives the choice to a clone of whole tables and of the whole org, as their config holds it', () => {
    const tables = parseArgs([
      'node',
      'sandforge-clone.ts',
      '--source',
      'SRC',
      '--target',
      'TGT',
      '--object',
      'Case',
      '--owners',
      'me',
    ]);
    expect(tablesRunConfig(tables, GRAPH).owners).toBe('me');
    const whole = parseArgs([
      'node',
      'sandforge-clone.ts',
      '--source',
      'SRC',
      '--target',
      'TGT',
      '--depth',
      'all',
      '--no-anonymize',
      '--owners',
      'same',
    ]);
    expect(wholeOrgRunConfig(whole).owners).toBe('same');
    expect(wholeOrgRunConfig({ ...whole, owners: undefined })).not.toHaveProperty('owners');
  });

  it('takes the choice of a --config file, and the flag over it', () => {
    const file = join(dir, 'choices.json');
    writeFileSync(file, JSON.stringify({ owners: 'same' }));

    expect(parseArgs(argv('--config', file)).owners).toBe('same');
    expect(parseArgs(argv('--config', file, '--owners', 'me')).owners).toBe('me');
  });

  it('fingerprints the choice only when given, so that a run begun without it is taken up as it was', () => {
    expect(cliRunSetup(parseArgs(argv()), '00D000000000001AAA')).not.toHaveProperty('owners');
    expect(cliRunSetup(parseArgs(argv('--owners', 'same')), '00D000000000001AAA')).toMatchObject({
      owners: 'same',
    });
  });
});

describe('what a clone says of whose its records went in as', () => {
  const SAME: ForgeOwnersReport = {
    choice: 'same',
    kept: 4,
    byUsername: 1,
    toRunningUser: 3,
    reasons: { notInTarget: 1, inactive: 1, queueMissing: 1 },
    userLookups: { kept: 2, leftEmpty: 1 },
  };

  it('counts the owners kept and those given to the user it writes as, each reason said', () => {
    expect(ownerLines(SAME, false)).toEqual([
      'owners (--owners same): 4 kept (1 found by username), 3 to the user the clone writes as — ' +
        '1 whose user the target does not hold; 1 whose user it holds inactive, or not as a ' +
        'standard user; 1 whose queue it holds none of by that name taking the object',
      '  other lookups at a user: 2 kept for the same user, 1 left empty, the target holding no ' +
        'such active user',
    ]);
  });

  it('names under me the choice that keeps them, and says a dry run wrote nothing', () => {
    const me: ForgeOwnersReport = {
      choice: 'me',
      kept: 0,
      byUsername: 0,
      toRunningUser: 2,
      reasons: { notInTarget: 0, inactive: 0, queueMissing: 0 },
    };
    expect(ownerLines(me, true)).toEqual([
      'owners (--owners me; --owners same keeps the owners the target holds the same of): ' +
        '0 kept, 2 to the user the clone writes as (dry run, nothing written)',
    ]);
  });

  it('puts the count in the summary and in the JSON a CI job reads, only for a run that sent an owner', () => {
    const summary = {
      successCount: 7,
      updatedCount: 0,
      linkedCount: 0,
      wouldInsertCount: 0,
      failedCount: 0,
      skippedCount: 0,
      remapCount: 7,
      errors: [],
      truncatedObjects: [],
      remapTable: {},
      existingRecords: [],
      existingSourceIds: [],
      updatedSourceIds: [],
      remapByObject: [],
      createdByObject: [],
      readByObject: [],
      failedReads: [],
      owners: SAME,
    } satisfies ExecutionSummary;

    expect(summaryLines(summary)).toEqual(expect.arrayContaining(ownerLines(SAME, false)));
    expect(jsonResult(summary)).toMatchObject({ owners: SAME });
    expect(jsonResult({ ...summary, owners: undefined })).not.toHaveProperty('owners');
  });
});
