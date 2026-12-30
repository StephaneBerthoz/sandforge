import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { EnvPlan, EnvRun, EnvState, EnvStepResult } from '@sandforge/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { commandOf } from '../invocation.js';
import { readEnvFile, type EnvFileResource, type EnvFileResolved } from './envFile.js';
import {
  leftByApply,
  leftInLess,
  modeNow,
  modesOfRuns,
  modesOfState,
  runsInLess,
  wholeDestroyLine,
} from './envModeLeft.js';
import { envPlan, type EnvRunPreview } from './envPlan.js';
import type { ReplayPreviewAnswer } from './kinds/replay.js';

/*
 * What stays in the org of a resource whose mode went up: which runs went in
 * a lower one, read from the files beside the state, and what their removals'
 * previews and answers say is kept.
 */

const SOURCE = { organizationId: '00D000000000008AAA' };
const CHECKPOINT = { checkpointId: 'ck-20261114-174750-5e38', ...SOURCE };
const DESTROY = `${commandOf('env')} destroy --org uat --include-changed`;

let folder: string;
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'sandforge-env-mode-'));
});
afterEach(() => {
  rmSync(folder, { recursive: true, force: true });
});
const fileOf = (path: string): string => join(folder, ...path.split('/'));
const put = (path: string, content: unknown): void => {
  mkdirSync(dirname(fileOf(path)), { recursive: true });
  writeFileSync(fileOf(path), typeof content === 'string' ? content : JSON.stringify(content));
};

/** A file of one resource, `data`, resolved with its source and its checkpoint read. */
function resolvedOf(
  resource: Record<string, unknown>,
  over: Record<string, unknown> = {},
): EnvFileResolved {
  const read = readEnvFile(
    {
      version: 1,
      name: 'qa',
      orgs: { uat: { alias: 'UAT' } },
      resources: { data: resource },
      ...over,
    },
    join(folder, 'project'),
    {},
    { sources: { data: SOURCE }, checkpoints: { data: CHECKPOINT } },
  );
  if ('refusals' in read) throw new Error(JSON.stringify(read.refusals));
  return read.resolved;
}
function resourceOf(resource: Record<string, unknown>): EnvFileResource {
  const [one] = resolvedOf(resource).resources;
  if (one === undefined) throw new Error('no resource');
  return one;
}
const clone = (over: Record<string, unknown> = {}) => ({
  kind: 'forge',
  source: 'uat',
  tables: [{ object: 'Account', where: "Name = 'SFENV'" }],
  ...over,
});
const replay = (over: Record<string, unknown> = {}) => ({
  kind: 'replay',
  checkpoint: { id: CHECKPOINT.checkpointId },
  ...over,
});
const run = (n: number, over: Partial<EnvRun> = {}): EnvRun => ({
  n,
  script: 'sandforge-clone',
  startedAt: '2026-10-25T09:00:00.000Z',
  exitCode: 0,
  objects: [],
  ...over,
});

describe('the mode a run went in', () => {
  it('is what its summary says, a clone’s or a replay’s, else what it was given', () => {
    put('runs/data/1.summary.json', { anonymize: false, anonymizationMode: 'standard' });
    put('runs/data/2.summary.json', { anonymize: true, anonymizationMode: 'standard' });
    put('runs/data/3.summary.json', { anonymize: true, anonymizationMode: 'everything' });
    // Stopped before it answered: its template alone is there.
    put('templates/data.4.json', { config: { anonymizePII: true } });
    // Neither reads: nothing is said of its mode.
    put('runs/data/5.summary.json', 'cut off part w');
    const runs = [1, 2, 3, 5]
      .map((n) => run(n, { summary: `runs/data/${n}.summary.json` }))
      .concat(run(4));
    expect([...modesOfRuns('data', { kind: 'forge', runs }, fileOf)].sort()).toEqual([
      [1, 'none'],
      [2, 'standard'],
      [3, 'everything'],
      [4, 'standard'],
    ]);

    put('runs/back/1.summary.json', { choices: { mask: false } });
    put('runs/back/2.summary.json', { choices: { mask: true } });
    put('templates/back.3.json', { choices: { mask: true, anonymizationMode: 'everything' } });
    const replays = [
      run(1, { summary: 'runs/back/1.summary.json' }),
      run(2, { summary: 'runs/back/2.summary.json' }),
      run(3),
    ];
    const state = {
      resources: {
        back: { kind: 'replay', runs: replays },
        accounts: { kind: 'seed', runs: [run(1)] },
      },
    } as unknown as EnvState;
    const modes = modesOfState(state, fileOf);
    expect(Object.keys(modes)).toEqual(['back']);
    expect([...(modes['back'] ?? [])]).toEqual([
      [1, 'none'],
      [2, 'standard'],
      [3, 'everything'],
    ]);
  });

  it('is held to the one its resource goes in now: only the runs below it, and not taken back, are left in less', () => {
    const everything = { everything: true };
    expect(modeNow(resourceOf(clone()))).toBe('none');
    expect(modeNow(resourceOf(clone({ anonymize: { rules: {} } })))).toBe('standard');
    expect(modeNow(resourceOf(clone({ anonymize: everything })))).toBe('everything');
    const whole = { kind: 'forge', source: 'uat', depth: 'all' };
    expect(modeNow(resourceOf(whole))).toBe('none');
    expect(modeNow(resourceOf({ ...whole, anonymize: { rules: {} } }))).toBe('standard');
    expect(modeNow(resourceOf({ ...whole, anonymize: everything }))).toBe('everything');
    expect(modeNow(resourceOf(replay()))).toBe('none');
    expect(modeNow(resourceOf(replay({ mask: true })))).toBe('standard');
    expect(modeNow(resourceOf(replay({ mask: everything })))).toBe('everything');

    const runs = [run(1), run(2), run(3), run(4, { takenBack: true }), run(5)];
    // Run 5 says nothing of its mode: in everything alone, that is not enough.
    const modes = new Map([
      [1, 'none'],
      [2, 'standard'],
      [3, 'everything'],
      [4, 'none'],
    ] as const);
    const less = (over: Record<string, unknown>, kind: 'forge' | 'replay' = 'forge') => [
      ...runsInLess(resourceOf(clone(over)), { kind, runs }, modes),
    ];
    expect(less({ anonymize: everything })).toEqual([1, 2, 5]);
    expect(less({ anonymize: { rules: {} } })).toEqual([1]);
    expect(less({})).toEqual([]);
    // Another kind until now: its runs are taken back whole before it runs.
    expect(less({ anonymize: everything }, 'replay')).toEqual([]);
  });
});

describe('what those runs left', () => {
  const preview = (over: Record<string, unknown> = {}): ReplayPreviewAnswer => ({
    tool: 'sandforge-checkpoint',
    preview: {
      planned: 4,
      objects: [
        {
          objectApiName: 'Account',
          planned: 4,
          toDelete: 0,
          alreadyGone: 0,
          changedSince: 0,
          keptChanged: 0,
          keptDependents: 0,
          changedBy: {},
          undeletable: 0,
          notVisible: 0,
          unread: 0,
          reasons: [],
          ...over,
        },
      ],
      userNames: {},
    },
    refusals: [],
    removalAlone: [],
  });

  it('is what a replace keeps, and every record still there; a replace takes them when nothing holds them', () => {
    expect(
      leftInLess([preview({ toDelete: 1, keptChanged: 1, keptDependents: 1 }), preview()]),
    ).toEqual({
      kept: [{ object: 'Account', records: 2 }],
      present: [{ object: 'Account', records: 3 }],
      free: false,
    });
    expect(leftInLess([preview({ toDelete: 1 })])).toEqual({
      kept: [],
      present: [{ object: 'Account', records: 1 }],
      free: true,
    });
    // A replay's preview does not read what hangs from its records.
    expect(leftInLess([preview({ toDelete: 1, keptDependents: undefined })]).free).toBe(false);
  });

  it('is no set in which the org reports records alike, which holds no personal data', () => {
    const set = { objectApiName: 'DuplicateRecordSet', toDelete: 1, keptChanged: 1 };
    expect(leftInLess([preview(set)])).toEqual({ kept: [], present: [], free: true });
  });

  /** The plan of `resource`, applied in run 1 with nothing asked, then in run 2 as it is now. */
  const planned = (
    resource: Record<string, unknown>,
    previews: EnvRunPreview[],
    over: { fingerprint?: string; destroyLine?: string } = {},
  ): EnvPlan => {
    const resolved = resolvedOf(resource);
    const [data] = resolved.resources;
    const state = {
      serial: 3,
      env: 'qa',
      resources: {
        data: {
          kind: data?.kind,
          status: 'applied',
          fingerprint: over.fingerprint ?? data?.fingerprint,
          dependsOn: [],
          runs: [run(1), run(2)],
        },
      },
    } as unknown as EnvState;
    return envPlan({
      resolved,
      org: { organizationId: '00D000000000009AAA', kind: 'sandbox', alias: 'uat' },
      state,
      previews: { data: previews },
      dryRuns: {},
      runModes: {
        data: new Map([
          [1, 'none'],
          [2, 'everything'],
        ]),
      },
      ...(over.destroyLine !== undefined ? { destroyLine: over.destroyLine } : {}),
    });
  };

  it('is said of a replay whose changed records an apply left, which no replace is offered for', () => {
    const asked = replay({ mask: { everything: true } });
    const [action] = planned(asked, [
      { n: 2, preview: preview({ toDelete: 2, keptDependents: undefined }) },
      { n: 1, preview: preview({ keptChanged: 2, changedSince: 2, keptDependents: undefined }) },
    ]).actions;
    expect(action).toMatchObject({
      action: 'drifted',
      personalDataLeft: [{ object: 'Account', records: 2 }],
      why:
        'applied, but 2 record(s) of its earlier runs stay in uat with the personal data they ' +
        'were written with (Account 2): changed since, or holding what someone added. No apply ' +
        'deletes them, and each ends in exit 3 while they are there. To delete them, with the ' +
        `rest of the environment and what people changed or added under it since: ${DESTROY}; ` +
        'then apply',
    });
  });

  it('is said beside what drifted of the run it goes by now, which alone a replace is offered for', () => {
    const asked = clone({ anonymize: { everything: true } });
    const [action] = planned(asked, [
      { n: 2, preview: preview({ toDelete: 1, alreadyGone: 1 }) },
      { n: 1, preview: preview({ keptChanged: 1, changedSince: 1 }) },
    ]).actions;
    expect(action?.why).toContain(
      'its records changed since it was applied: Account 1 gone. Left as they are: --replace ' +
        'data or --replace-drifted replaces it. And 1 record(s) of its earlier runs stay in uat',
    );
  });

  it('names a replace once nothing holds them there any more', () => {
    const asked = clone({ anonymize: { everything: true } });
    const [action] = planned(asked, [
      { n: 2, preview: preview({ toDelete: 2 }) },
      { n: 1, preview: preview({ toDelete: 1 }) },
    ]).actions;
    expect(action?.why).toBe(
      'applied, but 1 record(s) of its earlier runs stay in uat with the personal data they were ' +
        'written with (Account 1), which nothing holds there any more: --replace data deletes ' +
        'them and runs it again. An apply without it leaves them, and ends in exit 3',
    );
  });

  it('is what an apply’s removals kept of those runs alone, and what its plan let be', () => {
    const plan = (action: 'replace' | 'drifted'): Pick<EnvPlan, 'actions' | 'org'> => ({
      org: { organizationId: '00D000000000009AAA', kind: 'sandbox', alias: 'uat' },
      actions: [
        {
          resource: 'data',
          kind: 'forge',
          action,
          why: 'as the plan says',
          objects: [],
          ...(action === 'drifted'
            ? { personalDataLeft: [{ object: 'Account', records: 5 }] }
            : {}),
        },
      ],
    });
    const removal = (n: number, kept: number) => ({
      resource: 'data',
      phase: 'remove' as const,
      run: n,
      objects: [{ object: 'Account', created: 0, refused: 0, deleted: 1, kept }],
    });
    const left = (action: 'replace' | 'drifted', steps: Array<ReturnType<typeof removal>>) =>
      leftByApply({
        plan: plan(action),
        steps,
        lessOf: new Map([['data', new Set([1])]]),
        destroyLine: wholeDestroyLine('uat'),
      });

    // Run 2 went as the resource goes now: what its removal keeps is no lower mode's.
    expect(left('replace', [removal(2, 4), removal(1, 1)])).toEqual([
      {
        resource: 'data',
        objects: [{ object: 'Account', records: 1 }],
        message: expect.stringContaining(`${DESTROY}; then apply`),
      },
    ]);
    expect(left('replace', [removal(2, 4), removal(1, 0)])).toEqual([]);
    expect(left('drifted', [])).toEqual([
      {
        resource: 'data',
        objects: [{ object: 'Account', records: 5 }],
        message: 'as the plan says',
      },
    ]);
  });

  it('sends what an apply’s removals kept as the org refused it to that refusal, never to the option that deletes none of it', () => {
    const of = (objects: EnvStepResult['objects']) =>
      leftByApply({
        plan: {
          org: { organizationId: '00D000000000009AAA', kind: 'sandbox', alias: 'uat' },
          actions: [
            { resource: 'data', kind: 'forge', action: 'replace', why: 'as said', objects: [] },
          ],
        },
        steps: [{ resource: 'data', phase: 'remove', run: 1, objects }],
        lessOf: new Map([['data', new Set([1])]]),
        destroyLine: wholeDestroyLine('uat'),
      });
    const settle =
      'The org refused to delete them, or what they go with, or could not say what hangs from ' +
      `them, and ${DESTROY} deletes none of those: settle what it said of them, then --replace ` +
      'data deletes them and runs it again';
    const order = { object: 'Order', created: 0, refused: 1, deleted: 0, kept: 1 };
    const items = { object: 'OrderItem', created: 0, refused: 0, deleted: 0, kept: 3 };

    const [refused] = of([order, { ...items, keptRegardless: 3 }]);
    expect(refused?.objects).toEqual([
      { object: 'Order', records: 1 },
      { object: 'OrderItem', records: 3 },
    ]);
    expect(refused?.message).toBe(
      '4 record(s) of its earlier runs stay in uat with the personal data they were written ' +
        `with (Order 1, OrderItem 3). ${settle}`,
    );

    // Two of the items were changed since: the option deletes those.
    const [both] = of([order, { ...items, keptRegardless: 1 }]);
    expect(both?.message).toContain('2 record(s) of its earlier runs stay in uat');
    expect(both?.message).toContain('(OrderItem 2): changed since, or holding what someone added.');
    expect(both?.message).toContain(`${DESTROY}; then apply. And 2 record(s) of its earlier runs`);
    expect(both?.message).toContain(`(Order 1, OrderItem 1). ${settle}`);
  });
});
