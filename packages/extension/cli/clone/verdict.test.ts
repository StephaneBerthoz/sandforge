import { describe, expect, it } from 'vitest';
import { cloneDryRunVerdict } from './verdict.js';

const words = ['--record', 'REC', '--source', 'SRC', '--target', 'DEV', '--dry-run'];

describe('what a clone’s dry run ends on', () => {
  it('counts what its gate counted, and gives the dry run’s line without --dry-run', () => {
    const verdict = cloneDryRunVerdict({
      target: 'DEV',
      words,
      plan: { objects: [{ objectApiName: 'Contact', rows: 1 }] },
      failed: 0,
      refusals: [],
      exists: () => false,
    });

    expect(verdict.writes).toEqual({
      verb: 'write',
      objects: [{ objectApiName: 'Contact', count: 1 }],
      failed: 0,
    });
    expect(verdict.realRun).toEqual({ tool: 'clone', words: words.slice(0, -1) });
    expect(verdict.notes).toBeUndefined();
  });

  it('counts what its simulation would insert rather than what its gate counted at most', () => {
    const rows = (Contact: number) => [{ objectApiName: 'Contact', rows: Contact }];
    const of = (simulated?: ReturnType<typeof rows>) =>
      cloneDryRunVerdict({
        target: 'DEV',
        words,
        plan: { objects: rows(17) },
        simulated,
        refusals: [],
        exists: () => false,
      }).writes?.objects;

    expect(of(rows(15))).toEqual([{ objectApiName: 'Contact', count: 15 }]);
    expect(of([])).toEqual([]);
    // One of a whole org stops at its gate.
    expect(of()).toEqual([{ objectApiName: 'Contact', count: 17 }]);
  });

  it('leaves out the files the dry run wrote, which a run refuses to write over, and says it', () => {
    const verdict = cloneDryRunVerdict({
      target: 'DEV',
      words: [...words, '--summary', 'dry.json', '--remap-csv', 'ids.csv'],
      refusals: [],
      exists: (path) => path === 'dry.json',
    });

    expect(verdict.realRun.words).toEqual([...words.slice(0, -1), '--remap-csv', 'ids.csv']);
    expect(verdict.notes).toEqual([
      "  --summary left out: this dry run wrote its file, which a run does not write over. Give another to keep the run's.",
    ]);
  });

  it('names the plan of ids a sample’s dry run drew, which the run then writes', () => {
    const whole = [
      '--source',
      'SRC',
      '--target',
      'DEV',
      '--depth',
      'all',
      '--fit',
      'share',
      '--dry-run',
    ];

    const drawn = cloneDryRunVerdict({
      target: 'DEV',
      words: whole,
      refusals: [],
      samplePlan: { path: 'plans/abc', drawnBy: 'dryRun' },
      exists: () => false,
    });
    const replayed = cloneDryRunVerdict({
      target: 'DEV',
      words: [...whole, '--fit-plan', 'plans/abc'],
      refusals: [],
      samplePlan: { path: 'plans/abc', drawnBy: 'dryRun' },
      exists: () => false,
    });

    expect(drawn.realRun.words).toEqual([...whole.slice(0, -1), '--fit-plan', 'plans/abc']);
    expect(replayed.realRun.words).toEqual([...whole.slice(0, -1), '--fit-plan', 'plans/abc']);
  });
});
