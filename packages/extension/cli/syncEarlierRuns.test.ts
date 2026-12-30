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

  it('names the source by its Organization id beside the alias, when its session says it', () => {
    const source = '00D000000000009AAA';
    expect(
      cliEarlierRuns(runs, undefined, 'TGT', undefined, { sourceOrganizationId: source })
        .sourceOrganizationId,
    ).toBe(source);
    expect(cliEarlierRuns(runs, undefined, 'TGT')).not.toHaveProperty('sourceOrganizationId');
    const sourcesBefore = [{ sourceOrgId: 'prod', sourceOrganizationId: source }];
    expect(cliEarlierRuns(runs, undefined, 'TGT', undefined, { sourcesBefore })).toMatchObject({
      sourcesBefore,
    });
  });

  it('lists a run stopped during a call by its sweep first, then takes it back with it', () => {
    const file = runs.pathOf('sandforge-sync-1');
    const removal = `${commandOf('sync')} --remove ${typedWord(file)} --target ${typedWord('MY ORG')}`;

    expect(cliEarlierRuns(runs, undefined, 'MY ORG').wayOut(file, new Set(['call']))).toBe(
      `list what it left with ${removal} --sweep-list, then delete or give it back with ${removal} --sweep`,
    );
    expect(cliEarlierRuns(runs, undefined, 'MY ORG').wayOut(file, new Set(['job']))).toContain(
      `${removal} --sweep-list`,
    );
  });

  it('lists a run that ended after a call that broke once out by its sweep first: a removal alone settles nothing', () => {
    const file = runs.pathOf('sandforge-sync-1');
    const removal = `${commandOf('sync')} --remove ${typedWord(file)} --target TGT`;

    expect(
      cliEarlierRuns(runs, undefined, 'TGT').wayOut(file, new Set(['broken']), { inHistory: true }),
    ).toBe(
      `list what it left with ${removal} --sweep-list, then delete or give it back with ${removal} --sweep`,
    );
  });

  it('names, for a call no sweep can check, the removal that settles it at your word', () => {
    // Its window dated by nothing of the run left in the org, no sweep
    // settles it: named nowhere, the gesture that does was no way out.
    const file = runs.pathOf('sandforge-sync-1');
    const removal = `${commandOf('sync')} --remove ${typedWord(file)} --target TGT`;
    const at = '2026-12-05T13:42:11.598Z';

    expect(
      cliEarlierRuns(runs, undefined, 'TGT').wayOut(file, new Set(['broken']), undefined, [
        { objectApiName: 'Contact', at },
      ]),
    ).toContain(
      "; when nothing the run created is left in the org to date a call's window, or it holds " +
        `what the call or someone made, which you looked at, ${removal} ` +
        `--accept-unread-call Contact@${at} settles it at your word, deleting nothing of the ` +
        'call, as that removal undoes the rest of the run: what it wrote over given back, what ' +
        'it deleted brought back',
    );
  });

  it('takes back by its removal a run whose records no pair names', () => {
    const file = runs.pathOf('sandforge-sync-1');

    expect(cliEarlierRuns(runs, undefined, 'TGT').wayOut(file, new Set(['unpaired']))).toBe(
      `delete or give back what it wrote with ${commandOf('sync')} --remove ${typedWord(file)} --target TGT`,
    );
  });

  it('tells the store of the configuration of what the removal takes: the runs are its own', () => {
    // Without it, the line left in the store the links of the records it
    // deleted, which the next run points its lookups at.
    const file = runs.pathOf('sandforge-sync-1');
    const store = join(resolve('/kept here'), 'store');
    const removal =
      `${commandOf('sync')} --remove ${typedWord(file)} --target TGT ` +
      `--store ${typedWord(store)}`;
    const { wayOut } = cliEarlierRuns(runs, undefined, 'TGT', store);

    expect(wayOut(file, new Set(['unpaired']))).toBe(
      `delete or give back what it wrote with ${removal}`,
    );
    expect(wayOut(file, new Set(['call']))).toBe(
      `list what it left with ${removal} --sweep-list, then delete or give it back with ${removal} --sweep`,
    );
  });
});
