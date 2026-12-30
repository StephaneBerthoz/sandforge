import { afterEach, describe, expect, it, vi } from 'vitest';
import { commandOf } from '../invocation.js';
import { RELAYED_BY_VARIABLE } from '../scriptRunner.js';
import { parentsLeftAloneLines } from './parentsLeftAloneLines.js';

const CONTACT = '003000000000001AAA';
const parentsLeftAlone = [{ objectApiName: 'Contact', rows: 1, ids: [CONTACT] }];
const real = { dryRun: false, target: 'UAT', file: 'run.json' };

describe('what a clone says of the parents left alone in the target', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('names them by id, with the command that deletes them', () => {
    const [blank, alone, removal] = parentsLeftAloneLines({ parentsLeftAlone }, real);

    expect(blank).toBe('');
    expect(alone).toBe(
      'left alone in UAT, the records they were brought along for not going in: ' +
        `Contact 1 (${CONTACT})`,
    );
    expect(removal).toBe(
      `  ${commandOf('clone')} --remove run.json --target UAT deletes them, with the rest this run created`,
    );
  });

  it('says how many more there are past those the run names', () => {
    const many = [{ objectApiName: 'Contact', rows: 23, ids: [CONTACT] }];

    expect(parentsLeftAloneLines({ parentsLeftAlone: many }, real)[1]).toContain(
      `Contact 23 (${CONTACT}, and 22 more)`,
    );
  });

  it('names the summary to keep when the run has written no file', () => {
    const lines = parentsLeftAloneLines({ parentsLeftAlone }, { dryRun: false, target: 'UAT' });

    expect(lines[2]).toContain('--remove <its --json summary> --target UAT');
  });

  it('gives a dry run no command: it leaves nothing to delete', () => {
    expect(parentsLeftAloneLines({ parentsLeftAlone }, { ...real, dryRun: true })).toEqual([
      '',
      'would be left alone in UAT, the records they are brought along for not going in: ' +
        `Contact 1 (${CONTACT})`,
    ]);
  });

  it("names an environment's destroy to the reader of one, who has no such file", () => {
    vi.stubEnv(RELAYED_BY_VARIABLE, 'sandforge env');

    expect(parentsLeftAloneLines({ parentsLeftAlone }, real)[2]).toBe(
      "  the environment's destroy deletes them, with the rest this run created",
    );
  });

  it('says nothing when none was left alone', () => {
    expect(parentsLeftAloneLines({}, real)).toEqual([]);
  });
});
