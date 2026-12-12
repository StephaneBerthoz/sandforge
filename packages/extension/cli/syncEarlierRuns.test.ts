import { afterEach, describe, expect, it, vi } from 'vitest';
import { join, resolve } from 'node:path';
import { cliEarlierRuns } from './syncEarlierRuns.js';
import { commandOf, typedWord } from './invocation.js';

const runs = {
  list: async () => [],
  pathOf: (runId: string) => join(resolve('/journal'), 'sync-runs', `${runId}.ndjson`),
};

describe('cliEarlierRuns', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("reads a dry run's earlier runs in the command's own folder of runs, which it keeps none in", async () => {
    const journal = resolve('/journal-of-the-line');
    vi.stubEnv('SANDFORGE_JOURNAL_DIR', journal);

    const earlier = cliEarlierRuns(undefined, undefined, 'TGT');

    expect(earlier.pathOf('sandforge-sync-1')).toBe(
      join(journal, 'sync-runs', 'sandforge-sync-1.ndjson'),
    );
    expect(await earlier.list()).toEqual([]);
  });

  it('matches the target by the Organization id the org said, beside the alias it was given', () => {
    expect(cliEarlierRuns(runs, { id: '00D000000000001AAA' }, 'TGT').target).toEqual({
      targetOrgId: '00D000000000001AAA',
      targetOrganizationId: '00D000000000001AAA',
    });
    expect(cliEarlierRuns(runs, undefined, 'TGT').target).toEqual({ targetOrgId: 'TGT' });
  });

  it('lists a run stopped during a call by its sweep first, then takes it back with it', () => {
    const file = runs.pathOf('sandforge-sync-1');
    const removal = `${commandOf('sync')} --remove ${typedWord(file)} --target ${typedWord('MY ORG')}`;

    expect(cliEarlierRuns(runs, undefined, 'MY ORG').wayOut(file, new Set(['call']))).toBe(
      `list what it left with ${removal} --sweep-list, then take it back with ${removal} --sweep`,
    );
    expect(cliEarlierRuns(runs, undefined, 'MY ORG').wayOut(file, new Set(['job']))).toContain(
      `${removal} --sweep-list`,
    );
  });

  it('lists a run that ended after a call that broke once out by its sweep first: a removal alone settles nothing', () => {
    const file = runs.pathOf('sandforge-sync-1');
    const removal = `${commandOf('sync')} --remove ${typedWord(file)} --target TGT`;

    expect(
      cliEarlierRuns(runs, undefined, 'TGT').wayOut(file, new Set(['broken']), { created: true }),
    ).toBe(
      `list what it left with ${removal} --sweep-list, then take it back with ${removal} --sweep`,
    );
  });

  it('takes back by its removal a run whose records no pair names', () => {
    const file = runs.pathOf('sandforge-sync-1');

    expect(cliEarlierRuns(runs, undefined, 'TGT').wayOut(file, new Set(['unpaired']))).toBe(
      `take it back with ${commandOf('sync')} --remove ${typedWord(file)} --target TGT`,
    );
  });
});
