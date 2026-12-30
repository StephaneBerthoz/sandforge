import { describe, expect, it } from 'vitest';
import type { EnvRunResult } from '@sandforge/shared';
import { leftPartWayLines } from './leftPartWay.js';

type Step = EnvRunResult['steps'][number];

const step = (resource: string, status: Step['status'], created: number): Step =>
  ({
    resource,
    phase: 'run',
    status,
    objects: [{ object: 'Account', created, refused: 0, deleted: 0, kept: 0 }],
  }) as unknown as Step;

const result = (status: EnvRunResult['status'], steps: Step[], alias: string | undefined = 'uat') =>
  ({
    status,
    steps,
    plan: { org: { organizationId: '00Dxx0000001gPLEAY', ...(alias ? { alias } : {}) } },
  }) as unknown as EnvRunResult;

const DESTROY = 'sandforge env destroy --org uat';

describe('leftPartWayLines', () => {
  it('names each run left part way once it had created records, and the two ways on', () => {
    expect(
      leftPartWayLines(
        result('partial', [
          step('assets', 'applied', 4),
          step('accounts', 'failed', 2),
          step('contacts', 'partial', 1),
          step('cases', 'failed', 0),
        ]),
        DESTROY,
      ),
    ).toEqual([
      '  what accounts, contacts created stays in uat: apply again deletes it, then runs those ' +
        'resources again; sandforge env destroy --org uat deletes all this environment created there',
    ]);
    expect(
      leftPartWayLines(result('failure', [step('accounts', 'failed', 2)], ''), DESTROY),
    ).toEqual([
      '  what accounts created stays in 00Dxx0000001gPLEAY: apply again deletes it, then runs ' +
        'that resource again; sandforge env destroy --org uat deletes all this environment ' +
        'created there',
    ]);
  });

  it('says nothing of an apply that reached its end, nor of one whose runs created nothing', () => {
    expect(leftPartWayLines(result('success', [step('accounts', 'applied', 2)]), DESTROY)).toEqual(
      [],
    );
    expect(leftPartWayLines(result('failure', [step('accounts', 'failed', 0)]), DESTROY)).toEqual(
      [],
    );
    const removal = { ...step('accounts', 'partial', 3), phase: 'remove' } as unknown as Step;
    expect(leftPartWayLines(result('partial', [removal]), DESTROY)).toEqual([]);
  });
});
