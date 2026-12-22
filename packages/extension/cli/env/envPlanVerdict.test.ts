import { describe, expect, it } from 'vitest';
import { applyWords } from './envPlanVerdict.js';

describe('the apply a plan’s line leads to', () => {
  it('is env apply with the plan’s file, org and choices, less what only a plan reads', () => {
    expect(
      applyWords([
        'plan',
        '--file',
        'env.yaml',
        '--org',
        'DEV',
        '--replace',
        'accounts',
        '--accept-no-state',
        '--fail-on-change',
        '--quick',
        '--summary',
        'plan.md',
        '--json',
      ]),
    ).toEqual([
      'apply',
      '--file',
      'env.yaml',
      '--org',
      'DEV',
      '--replace',
      'accounts',
      '--accept-no-state',
      '--json',
    ]);
  });

  it('is apply --plan of the plan kept with --out, which carries its choices', () => {
    expect(
      applyWords(
        [
          'plan',
          '--org',
          'DEV',
          '--out',
          'p.json',
          '--out-in-repository',
          '--replace',
          'accounts',
          '--replace-drifted',
          '--accept-automation',
          '--accept-emails',
        ],
        'p.json',
      ),
    ).toEqual(['apply', '--org', 'DEV', '--plan', 'p.json']);
  });
});
