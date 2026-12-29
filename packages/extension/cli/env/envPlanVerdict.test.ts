import { describe, expect, it } from 'vitest';
import type { EnvAction, EnvActionKind, EnvPlan } from '@sandforge/shared';
import { dryRunVerdictLines } from '../dryRunVerdict.js';
import { commandOf } from '../invocation.js';
import { applyWords, envPlanVerdict } from './envPlanVerdict.js';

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
          '--accept-staging',
        ],
        'p.json',
      ),
    ).toEqual(['apply', '--org', 'DEV', '--plan', 'p.json']);
  });
});

const action = (resource: string, kind: EnvActionKind): EnvAction => ({
  resource,
  kind: 'seed',
  action: kind,
  why: 'applied',
  objects: [],
});
const plan = (over: Partial<EnvPlan> = {}): EnvPlan => ({
  env: 'case-flow',
  org: { organizationId: '00Dxx0000001gPLEAY', kind: 'sandbox', alias: 'uat' },
  state: { found: true, serial: 2 },
  actions: [action('accounts', 'keep')],
  totals: { create: 0, keep: 1, replace: 0, delete: 0, drifted: 0, blocked: 0 },
  gates: { apiRequests: { estimate: 0, partial: false }, storage: { bytes: 0 }, emails: [] },
  ...over,
});
const endOf = (planned: EnvPlan): string[] =>
  dryRunVerdictLines(envPlanVerdict(planned, ['plan', '--org', 'uat'])).slice(2);
const CHECKPOINT = 'ck-20261025-090330-a1b2';

describe('what a plan that would change nothing ends on', () => {
  it('sends to the line of a resource whose records stay with what a lower mode wrote, offering a replace for the others alone', () => {
    const left = {
      ...action('customers', 'drifted'),
      personalDataLeft: [{ object: 'Account', records: 2 }],
    };
    const stays =
      'Records of customers stay with the personal data a lower mode wrote, and an apply ends ' +
      'in exit 3 while they are there: its line above names what takes them back.';
    expect(endOf(plan({ actions: [left] })).at(-1)).toBe(stays);
    expect(endOf(plan({ actions: [left, action('accounts', 'drifted')] })).at(-1)).toBe(
      `To apply it again: env apply with --replace accounts or --replace-drifted. ${stays}`,
    );
  });

  it('says the org holds the environment as the file says when nothing drifted', () => {
    expect(endOf(plan())).toEqual([
      'An apply would change nothing: uat holds the environment as the file says.',
    ]);
  });

  it('names a drifted resource, which an apply leaves as it is, and the flags that apply it again', () => {
    expect(
      endOf(plan({ actions: [action('accounts', 'keep'), action('customers', 'drifted')] })),
    ).toEqual([
      'An apply would change nothing, but uat no longer holds the environment as applied: ' +
        '1 resource drifted (customers), which an apply leaves as it is.',
      'To apply it again: env apply with --replace customers or --replace-drifted.',
    ]);
    expect(
      endOf(plan({ actions: [action('accounts', 'drifted'), action('contacts', 'drifted')] })),
    ).toEqual([
      'An apply would change nothing, but uat no longer holds the environment as applied: ' +
        '2 resources drifted (accounts, contacts), which an apply leaves as they are.',
      'To apply them again: env apply with --replace-drifted, or --replace and one of them.',
    ]);
  });

  it('offers no --replace of a resource whose replace would be refused now, and names the others one by one', () => {
    // `--replace-drifted` was offered under a line that said it would be refused.
    const refused = (codes: string[]): EnvAction => ({
      ...action('testers', 'drifted'),
      kind: 'users',
      replaceRefusalCodes: codes,
    });
    expect(endOf(plan({ actions: [refused(['USERS_LICENSE'])] }))).toEqual([
      'An apply would change nothing, but uat no longer holds the environment as applied: ' +
        '1 resource drifted (testers), which an apply leaves as it is.',
      'env apply with --replace testers would be refused now (USERS_LICENSE): do first what its ' +
        'line above names.',
    ]);
    expect(
      endOf(
        plan({
          actions: [
            action('accounts', 'drifted'),
            refused(['USERS_LICENSE', 'AUTOMATION_NOT_ACCEPTED']),
          ],
        }),
      ).at(-1),
    ).toBe(
      'To apply it again: env apply with --replace accounts. env apply with --replace testers ' +
        'would be refused now (USERS_LICENSE, AUTOMATION_NOT_ACCEPTED): do first what its line ' +
        'above names.',
    );
    expect(
      endOf(
        plan({
          actions: [
            action('accounts', 'drifted'),
            action('contacts', 'drifted'),
            refused(['USERS_LICENSE']),
          ],
        }),
      ).at(-1),
    ).toContain(
      'To apply them again: env apply with --replace accounts --replace contacts. env apply with ' +
        '--replace testers would be refused now',
    );
  });

  it('says a whole org that differs from the checkpoint after the last apply, and the reset that takes it back', () => {
    const differs = {
      checkpoint: CHECKPOINT,
      differs: true,
      toDelete: 1,
      toGiveBack: 1,
      toBringBack: 0,
    };

    expect(endOf(plan({ drift: differs }))).toEqual([
      'An apply would change nothing, but uat no longer holds the environment as applied: ' +
        'the whole org differs from the checkpoint after the last apply.',
      'To take the whole org back to that checkpoint: env reset.',
    ]);
    expect(endOf(plan({ actions: [action('accounts', 'drifted')], drift: differs }))).toEqual([
      'An apply would change nothing, but uat no longer holds the environment as applied: ' +
        '1 resource drifted (accounts), which an apply leaves as it is, and the whole org ' +
        'differs from the checkpoint after the last apply.',
      'To apply it again: env apply with --replace accounts or --replace-drifted. ' +
        'To take the whole org back to that checkpoint: env reset.',
    ]);
  });

  it('never says the org holds the environment when the whole org could not be compared', () => {
    expect(
      endOf(plan({ drift: { checkpoint: CHECKPOINT, differs: false, unread: 'PERMISSIONS' } })),
    ).toEqual([
      'An apply would change nothing, but whether uat still holds the environment as applied ' +
        'is not known: the whole org could not be compared with the checkpoint after the last apply.',
    ]);
  });
});

describe('what the plan of a first apply asked on a terminal ends on', () => {
  const FIRST =
    'No earlier apply of case-flow to uat is known on this machine: the first one asks you to ' +
    'type uat before it writes.';
  const endOfFirst = (over: Partial<EnvPlan> = {}): string[] =>
    dryRunVerdictLines(
      envPlanVerdict(
        plan({ state: { found: false }, actions: [action('accounts', 'create')], ...over }),
        ['plan', '--org', 'uat'],
        true,
      ),
    ).slice(2);

  it('says so in one sentence, then the line to type, then what CI adds to it', () => {
    expect(endOfFirst()).toEqual([
      FIRST,
      'To run it:',
      `  ${commandOf('env')} apply --org uat`,
      'In CI, the first time only, add --yes --accept-no-state.',
    ]);
  });

  it('gives no line where something else refuses the apply, nor from a quick plan', () => {
    expect(
      endOfFirst({ refusal: 'A resource is blocked.', refusalCodes: ['RESOURCE_BLOCKED'] }),
    ).toEqual(['A real run would be refused, 1 reason, said above: RESOURCE_BLOCKED.']);
    expect(endOfFirst({ quick: true })).toEqual([
      FIRST,
      expect.stringMatching(/^A quick plan ran no dry run .*: plan without --quick to know/),
    ]);
  });
});

describe('what a quick plan ends on', () => {
  it('says neither that an apply would go nor that it would change nothing: a quick plan read neither', () => {
    for (const actions of [[action('accounts', 'keep')], [action('accounts', 'create')]]) {
      expect(endOf(plan({ quick: true, actions }))).toEqual([
        'A quick plan ran no dry run and read nothing of what the org holds: plan without ' +
          '--quick to know whether an apply would go.',
      ]);
    }
  });
});
