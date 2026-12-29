import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { envRewindResultSchema, type EnvState } from '@sandforge/shared';

vi.mock('../../src/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { erasedSinceRefusal } from '../../src/modules/checkpoint/dataChangeMarks.js';
import { commandOf } from '../invocation.js';
import { changedSinceLines } from '../sandforge-checkpoint.js';
import type { CommandRun, CommandRunner } from '../scriptRunner.js';
import type { EnvStepDeps } from './envApply.js';
import { readEnvFile, type EnvFileResolved } from './envFile.js';
import type { EnvTarget } from './envGuards.js';
import { acquireEnvLock } from './envLock.js';
import {
  envRewindRefusal,
  previewEnvRewind,
  rewindEnvironment,
  rewindQuestionOf,
  rewindRefusalOf,
  rewindRelayLine,
  rewindResultLines,
  rewindTargetOf,
  type AskedRewind,
  type EnvRewindInput,
} from './envRewind.js';
import { openEnvStore, type EnvStore } from './envState.js';

/*
 * A reset and a destroy by rewind: what each refuses before the org is read,
 * what it asks, and what it does to the state and the checkpoints once the
 * checkpoint script ran, by what that script answered. The script is stood
 * in for here by its answers, in the shapes it prints; the command line's
 * tests run it whole, on the memory org.
 */

const ORG_ID = '00Dxx0000001gPLEAY';
const BEFORE = 'ck-20261025-085900-a1b2';
const AFTER = 'ck-20261025-090100-c3d4';
const TARGET: EnvTarget = {
  alias: 'pool-1',
  organizationId: ORG_ID,
  kind: 'scratch',
  username: 'u@example.com',
};

let dir: string;
let journalDir: string;
let store: EnvStore;
let resolved: EnvFileResolved;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'sandforge-env-rewind-'));
  const project = join(dir, 'project');
  mkdirSync(join(project, '.git'), { recursive: true });
  journalDir = join(dir, 'journal');
  const opened = openEnvStore({ journalDir, fileFolder: project });
  if ('refusal' in opened) throw new Error(opened.refusal);
  store = opened.store;
  const read = readEnvFile(
    {
      version: 1,
      name: 'pool',
      checkpoint: { before: true, after: 'baseline' },
      resources: {
        accounts: {
          kind: 'seed',
          objects: [
            {
              object: 'Account',
              count: 2,
              fields: [{ fieldApiName: 'Name', ruleType: 'static', config: { staticValue: 'A' } }],
            },
          ],
        },
      },
    },
    project,
    {},
  );
  if ('refusals' in read) throw new Error(JSON.stringify(read.refusals));
  resolved = read.resolved;
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
  vi.restoreAllMocks();
});

/** The state of the environment, written to the store, with its checkpoints. */
async function written(
  checkpoints: EnvState['checkpoints'] = { before: BEFORE, after: AFTER },
  status: EnvState['resources'][string]['status'] = 'applied',
): Promise<EnvState> {
  const state: EnvState = {
    version: 1,
    env: 'pool',
    lineage: '7d3f2b4e-8a1c-4f5e-9b6d-2c8e0a1f3b5d',
    serial: 0,
    sandforgeVersion: '1.68.0',
    updatedAt: '2026-10-25T09:00:00.000Z',
    org: { organizationId: ORG_ID, kind: 'scratch', username: 'u@example.com', alias: 'pool-1' },
    file: { digest: 'a'.repeat(64) },
    ...(checkpoints !== undefined ? { checkpoints } : {}),
    resources: {
      accounts: {
        kind: 'seed',
        fingerprint: 'b'.repeat(64),
        dependsOn: [],
        status,
        runs: [
          {
            n: 1,
            script: 'sandforge-seed',
            runId: 'env-pool-accounts-1-x',
            startedAt: '2026-10-25T09:00:00.000Z',
            endedAt: '2026-10-25T09:00:30.000Z',
            exitCode: 0,
            objects: [{ objectApiName: 'Account', created: 2, refused: 0 }],
          },
        ],
      },
    },
  };
  // Written afresh: a test that writes two states keeps the last.
  await store.remove(ORG_ID, 'pool');
  return store.write(state, { serial: 0, lineage: state.lineage });
}

/** A rewind's answer, in the shape `rewind --json` prints it. */
const rewound = (status: string, undo = true) => ({
  checkpoint: { id: AFTER, name: 'baseline', takenAt: '2026-10-25T09:01:00.000Z', org: 'pool-1' },
  rewindId: 'rw-20261025-090500-e5f6',
  status,
  deleted: { planned: 1, done: 1, left: 0 },
  givenBack: { planned: 2, done: 2, left: 0 },
  broughtBack: { planned: 1, done: 1, left: 0 },
  ...(undo ? { undo: { until: '2026-11-09T09:05:00.000Z', cannot: [] } } : {}),
  residual: status === 'partial' ? [{ object: 'Account', reason: 'refused', count: 1 }] : [],
});

/** What a rewind asks with, in the shape its dry run prints. */
const FOUND = {
  checkpoint: { id: AFTER, name: 'baseline', takenAt: '2026-10-25T09:01:00.000Z' },
  toDelete: 1,
  toGiveBack: 2,
  toBringBack: 1,
  toRecreate: 0,
  differs: true,
  diff: { objects: [], userNames: {} },
};

/**
 * A runner answering each command of the checkpoint script, and the lines it
 * was given. Given `found`, a run its caller answers asks with it first, and
 * what it was told is listed.
 */
function scripted(answers: Record<string, CommandRun>, found?: unknown) {
  const lines: string[][] = [];
  const told: string[] = [];
  const runner: CommandRunner = async (script, args, _signal, options) => {
    expect(script).toBe('sandforge-checkpoint');
    lines.push([...args]);
    if (found !== undefined && options?.ask !== undefined) told.push(await options.ask(found));
    const answer = answers[args[0] ?? ''];
    if (answer === undefined) throw new Error(`no answer for ${args[0] ?? ''}`);
    return answer;
  };
  return { runner, lines, told };
}

/** The rewind held at its question, as a terminal's is before the alias is typed. */
async function askedOf(runner: CommandRunner, given: EnvRewindInput): Promise<AskedRewind> {
  const asked = await previewEnvRewind(depsOf(runner), given, new AbortController().signal);
  if (!('held' in asked)) throw new Error(asked.refusal);
  return asked;
}

const answered = (code: number, answer: unknown): CommandRun => ({
  code,
  stdout: JSON.stringify(answer),
  stderr: '',
});

function depsOf(runner: CommandRunner, over: Partial<EnvStepDeps> = {}): EnvStepDeps {
  return {
    runner,
    store,
    locksDir: join(dir, 'locks'),
    journalDir,
    orgNow: async () => '2026-10-25T09:05:00.000Z',
    say: () => undefined,
    sandforgeVersion: '1.68.0',
    onStop: () => () => undefined,
    ...over,
  };
}

const input = (verb: 'reset' | 'destroy', state: EnvState | undefined): EnvRewindInput => ({
  verb,
  resolved,
  target: TARGET,
  state,
  acceptAutomation: false,
  acceptNoUndo: false,
  acceptUnseen: false,
});

describe('what a reset and a destroy by rewind refuse before the org is read', () => {
  it('rewinds a reset to the checkpoint after the last apply, a destroy to the one before the first', async () => {
    const state = await written();

    expect(rewindTargetOf('reset', state)).toEqual({ step: 'after', checkpoint: AFTER });
    expect(rewindTargetOf('destroy', state)).toEqual({ step: 'before', checkpoint: BEFORE });
    expect(rewindTargetOf('reset', await written({ before: BEFORE }))).toBeUndefined();
  });

  it('refuses no state, no checkpoint of the step, and a reset of an apply that did not end whole', async () => {
    expect(rewindRefusalOf(input('reset', undefined))?.message).toContain(
      'This machine keeps no state of pool on pool-1: reset rewinds the org to a checkpoint its state names.',
    );
    expect(rewindRefusalOf(input('destroy', await written({ after: AFTER })))).toMatchObject({
      code: 'NO_CHECKPOINT',
      exit: 1,
    });
    const partial = await written({ before: BEFORE, after: AFTER }, 'applying');
    expect(rewindRefusalOf(input('reset', partial))?.message).toContain(
      'accounts is applying: the last apply did not end whole',
    );
    // A destroy by rewind takes the org back to before the first apply, however the last ended.
    expect(rewindRefusalOf(input('destroy', partial))).toBeUndefined();
  });

  it('refuses a destroy by rewind of a state naming a mask resource, whatever its status: it would unmask', async () => {
    const state = await written({ before: BEFORE, after: AFTER });
    const masked: EnvState = {
      ...state,
      resources: {
        ...state.resources,
        customers: {
          kind: 'mask',
          fingerprint: 'c'.repeat(64),
          dependsOn: [],
          status: 'destroyed',
          runs: [
            {
              n: 1,
              script: 'sandforge-dataops',
              snapshotId: 'cli-dataops-anonymize-1-a-snapshot',
              startedAt: '2026-10-25T09:01:00.000Z',
              objects: [{ objectApiName: 'Contact', created: 0, refused: 0, masked: 2 }],
              takenBack: true,
            },
          ],
        },
      },
    };

    const refused = rewindRefusalOf(input('destroy', masked));

    expect(refused).toMatchObject({ code: 'MASKED', exit: 1 });
    expect(refused?.message).toContain(
      'the checkpoint taken before the first apply holds the values they wrote over, and a rewind to it would put them back into the org. destroy never unmasks',
    );
    // A reset rewinds to the checkpoint taken once applied, after the masking: it masks again, never unmasks.
    expect(rewindRefusalOf(input('reset', masked))).toBeUndefined();
    // Negative control: the same state without the mask resource is rewound.
    expect(rewindRefusalOf(input('destroy', state))).toBeUndefined();
  });

  it('asks for the alias, naming what it takes back, who last changed it, and that a destroy is not undone', () => {
    const preview = {
      checkpoint: { id: BEFORE, name: 'pool before', takenAt: '2026-10-25T08:59:00.000Z' },
      toDelete: 3,
      toGiveBack: 1,
      toBringBack: 0,
      toRecreate: 0,
      lastChangedBy: { Colleague: 1, Tester: 3 },
      differs: true,
      wouldBeRefused: false,
    };

    expect(rewindQuestionOf(input('destroy', undefined), preview)).toBe(
      'Type pool-1 to rewind it to before pool was first applied: it deletes 3 record(s) created ' +
        'since, gives 1 their values back and brings 0 back from the recycle bin — whoever made ' +
        "these changes, last changed by Tester 3, Colleague 1; the environment's checkpoints are " +
        'then deleted, and this is not undone:',
    );
    expect(rewindQuestionOf(input('reset', undefined), { ...preview, lastChangedBy: {} })).toBe(
      "Type pool-1 to reset it to 'pool before', as pool was applied: it deletes 3 record(s) " +
        'created since, gives 1 their values back and brings 0 back from the recycle bin — ' +
        'whoever made these changes:',
    );
    // Of a sandbox marked Staging, the alias typed answers what a write there asks.
    expect(
      rewindQuestionOf(input('destroy', undefined), { ...preview, staging: true as const }),
    ).toMatch(
      /^pool-1 is a sandbox marked Staging, which may hold real data\. Type pool-1 to rewind it /,
    );
  });
});

describe('a rewind of the environment', () => {
  it('resets the org and leaves the state as it was: its runs are in the org again', async () => {
    const state = await written();
    const { runner, lines } = scripted({ rewind: answered(0, rewound('success')) });

    const outcome = await rewindEnvironment(depsOf(runner), input('reset', state));

    expect(outcome.exitCode).toBe(0);
    expect(envRewindResultSchema.parse(outcome.result)).toMatchObject({
      verb: 'reset',
      checkpoint: { step: 'after', id: AFTER },
      status: 'success',
      undo: { offered: true, until: '2026-11-09T09:05:00.000Z' },
      state: { serial: state.serial },
    });
    expect(lines.map((line) => line[0])).toEqual(['rewind']);
    expect(lines[0]).toEqual(expect.arrayContaining(['--checkpoint', AFTER, '--yes', '--json']));
    expect(await store.read(ORG_ID, 'pool')).toEqual(state);
  });

  it('destroys by rewind: every resource taken back in the state, its checkpoints deleted, no undo offered', async () => {
    const state = await written();
    const { runner, lines } = scripted({
      rewind: answered(0, {
        ...rewound('success'),
        checkpoint: { id: BEFORE, name: 'pool before' },
      }),
      delete: answered(0, { deleted: [AFTER, BEFORE], kept: [] }),
    });
    // The deletion answers with what it was asked to delete.
    const deleting: CommandRunner = async (script, args, signal) => {
      const run = await runner(script, args, signal);
      if (args[0] !== 'delete') return run;
      const at = args.indexOf('--checkpoint');
      return answered(0, { deleted: [args[at + 1]], kept: [] });
    };

    const outcome = await rewindEnvironment(depsOf(deleting), input('destroy', state));

    expect(outcome.exitCode).toBe(0);
    expect(outcome.result.undo).toEqual({
      offered: false,
      why: expect.stringContaining('the journal of this rewind among them'),
    });
    expect(outcome.result.deleted?.map((d) => [d.checkpoint, d.exitCode])).toEqual([
      [AFTER, 0],
      [BEFORE, 0],
    ]);
    expect(lines.map((line) => line[0])).toEqual(['rewind', 'delete', 'delete']);
    const after = await store.read(ORG_ID, 'pool');
    expect(after?.resources['accounts']?.status).toBe('destroyed');
    expect(after?.resources['accounts']?.runs.every((run) => run.takenBack === true)).toBe(true);
    expect(after?.checkpoints).toBeUndefined();
    expect(rewindResultLines(outcome.result)).toEqual(
      expect.arrayContaining([
        `  checkpoint ${AFTER} deleted`,
        expect.stringMatching(/^no undo: /),
        `destroy --rewind: success; state serial ${outcome.result.state.serial}`,
      ]),
    );
  });

  it('keeps the state and its checkpoints when the rewind leaves records that differ, and offers its undo', async () => {
    const state = await written();
    const { runner, lines } = scripted({ rewind: answered(3, rewound('partial')) });

    const outcome = await rewindEnvironment(depsOf(runner), input('destroy', state));

    expect(outcome.exitCode).toBe(3);
    expect(outcome.result.status).toBe('partial');
    expect(outcome.result.undo.offered).toBe(true);
    expect(lines.map((line) => line[0])).toEqual(['rewind']);
    expect(await store.read(ORG_ID, 'pool')).toEqual(state);
    expect(rewindResultLines(outcome.result)).toContain(
      `  rewind to ${BEFORE}: exit 3, partial  1 deleted, 2 given back, 1 brought back, 1 still differ`,
    );
  });

  it('keeps them too when someone changed records as the rewind wrote them, and says how many', async () => {
    const state = await written();
    const unstable = {
      ...rewound('unstable'),
      residual: [],
      writtenOver: [{ object: 'Case', by: '005000000000003AAA', count: 2, ids: [] }],
    };
    const { runner, lines } = scripted({ rewind: answered(4, unstable) });

    const outcome = await rewindEnvironment(depsOf(runner), input('destroy', state));

    expect(outcome.exitCode).toBe(4);
    expect(lines.map((line) => line[0])).toEqual(['rewind']);
    expect(await store.read(ORG_ID, 'pool')).toEqual(state);
    expect(rewindResultLines(outcome.result)).toEqual(
      expect.arrayContaining([
        `  rewind to ${BEFORE}: exit 4, unstable  1 deleted, 2 given back, 1 brought back, 2 changed as it wrote them, maybe written over`,
        // What to do next: the state still names the environment.
        '  look at the 2 record(s) said above to be maybe written over in their field history, ' +
          'then run destroy --rewind again: with nothing changed since, it finds nothing left to ' +
          'rewind, ends 0, and the state keeps the environment as destroyed',
      ]),
    );

    // Run again, as the line says: nothing left to rewind, and the state lets the environment go.
    const nothing = { planned: 0, done: 0, left: 0 };
    const again = scripted({
      rewind: answered(0, {
        ...rewound('success', false),
        deleted: nothing,
        givenBack: nothing,
        broughtBack: nothing,
      }),
      delete: answered(0, { deleted: [AFTER, BEFORE], kept: [] }),
    });
    const second = await rewindEnvironment(depsOf(again.runner), input('destroy', state));

    expect(second.exitCode).toBe(0);
    expect((await store.read(ORG_ID, 'pool'))?.resources['accounts']?.status).toBe('destroyed');
    expect(rewindResultLines(second.result).join('\n')).not.toContain('written over');
  });

  it('has a reset run again too once those records are checked, and nothing of it while others still differ', async () => {
    const state = await written();
    const over = [{ object: 'Case', by: '005000000000003AAA', count: 1, ids: [] }];
    const said = async (answer: Record<string, unknown>) => {
      const { runner } = scripted({ rewind: answered(4, { ...rewound('unstable'), ...answer }) });
      const outcome = await rewindEnvironment(depsOf(runner), input('reset', state));
      return rewindResultLines(outcome.result).join('\n');
    };

    expect(await said({ writtenOver: over })).toContain(
      'then run reset again: with nothing changed since, it finds nothing left to rewind, and ends 0\n',
    );
    expect(
      await said({
        writtenOver: over,
        residual: [{ object: 'Case', reason: 'changedDuringRewind', count: 1 }],
      }),
    ).not.toContain('nothing left to rewind');
  });

  it('says a rewind that would make records again with new Ids is never asked, and how to make it', async () => {
    const state = await written();
    const { runner } = scripted({
      rewind: answered(1, {
        refusal: { code: 'RECREATE', message: '1 Account record(s) deleted since are gone.' },
      }),
    });

    const outcome = await rewindEnvironment(depsOf(runner), input('reset', state));

    expect(outcome.exitCode).toBe(1);
    expect(outcome.result.refusal).toBe(
      '1 Account record(s) deleted since are gone. reset never makes records again with new Ids, ' +
        'which the state would no longer name: rewind with sandforge checkpoint itself, then ' +
        'apply again.',
    );
    expect(outcome.result.undo.offered).toBe(false);
  });

  it('hands the line’s --accept-emails to the rewind and to its preview, and asks for none of itself', async () => {
    const state = await written();
    const { runner, lines } = scripted({ rewind: answered(0, rewound('success')) });

    await rewindEnvironment(depsOf(runner), { ...input('reset', state), acceptEmails: true });
    await rewindEnvironment(depsOf(runner), input('reset', state));

    expect(lines[0]).toContain('--accept-emails');
    expect(lines[1]).not.toContain('--accept-emails');
  });

  it('refuses a reset the org’s emails hold, exit 1, in the rewind’s own words, the state as it was', async () => {
    const state = await written();
    const message =
      'pool-1 delivers every email its automation sends (Setup > Deliverability: All email). ' +
      'Add --accept-emails to rewind all the same.';
    const { runner } = scripted({
      rewind: answered(1, { refusal: { code: 'EMAILS_DELIVERED', message } }),
    });

    const outcome = await rewindEnvironment(depsOf(runner), input('reset', state));

    expect(outcome.exitCode).toBe(1);
    expect(outcome.result.refusal).toBe(message);
    expect(await store.read(ORG_ID, 'pool')).toEqual(state);
  });

  it('refuses on a sandbox or a Developer Edition while people are at work, and on a scratch org a job has to itself only when the file says so', async () => {
    const state = await written();
    const { runner, lines } = scripted({ rewind: answered(0, rewound('success')) });
    const on = (kind: EnvTarget['kind'], over: Partial<EnvRewindInput> = {}) =>
      rewindEnvironment(depsOf(runner), {
        ...input('reset', state),
        target: { ...TARGET, kind },
        ...over,
      });

    const sandbox = await on('sandbox');
    await on('developer');
    const scratch = await on('scratch');
    await on('sandbox', { acceptPeopleAtWork: true });

    expect(lines.map((line) => line.includes('--refuse-when-active'))).toEqual([
      true,
      true,
      false,
      false,
    ]);
    expect(sandbox.result.held).toEqual({ refuseWhenActive: true });
    expect(scratch.result.held).toEqual({ refuseWhenActive: false });
    expect(envRewindResultSchema.safeParse(sandbox.result).success).toBe(true);
  });

  it('holds the rewind to checkpoint.reset of the file, whether its question was asked or not', async () => {
    const state = await written();
    const { runner, lines } = scripted({ rewind: answered(0, rewound('success')) }, FOUND);
    const reset = { refuseWhenActive: false, maxRecords: 500 };
    const file = {
      ...resolved,
      checked: {
        ...resolved.checked,
        file: {
          ...resolved.checked.file,
          checkpoint: { ...resolved.checked.file.checkpoint, reset },
        },
      },
    } as EnvFileResolved;
    const held: EnvRewindInput = {
      ...input('reset', state),
      resolved: file,
      target: { ...TARGET, kind: 'sandbox' },
    };

    const unread = await rewindEnvironment(depsOf(runner), held);
    const asked = await askedOf(runner, held);
    const read = await rewindEnvironment(depsOf(runner), held, asked);

    expect(lines).toHaveLength(2);
    for (const line of lines) {
      expect(line).not.toContain('--refuse-when-active');
      expect(line.slice(line.indexOf('--max-records')).slice(0, 2)).toEqual([
        '--max-records',
        '500',
      ]);
    }
    expect(unread.result.held).toEqual({ refuseWhenActive: false, maxRecords: 500 });
    expect(read.result.held).toEqual(unread.result.held);
  });

  it('runs the rewind once on a terminal: held at its question, then told the alias, or told no', async () => {
    const state = await written();
    const { runner, lines, told } = scripted({ rewind: answered(0, rewound('success')) }, FOUND);
    const reset = input('reset', state);

    const asked = await askedOf(runner, reset);
    expect(asked.preview).toMatchObject({ toDelete: 1, toGiveBack: 2, wouldBeRefused: false });
    expect(told).toEqual([]);
    const outcome = await rewindEnvironment(depsOf(runner), reset, asked);

    // One run, which gives neither of the switches that would answer it.
    expect(lines).toHaveLength(1);
    expect(lines[0]).not.toContain('--yes');
    expect(lines[0]).not.toContain('--dry-run');
    expect(told).toEqual(['pool-1']);
    expect(outcome.exitCode).toBe(0);
    expect(outcome.result.preview).toEqual({
      toDelete: 1,
      toGiveBack: 2,
      toBringBack: 1,
      lastChangedBy: {},
    });
    // Told no, it is told so once, and not again once it ended.
    const dropped = await askedOf(runner, reset);
    await dropped.held.drop();
    await dropped.held.drop();
    expect(told).toEqual(['pool-1', '']);
  });

  it('refuses a rewind that ends without asking, in what it said, and one whose question it cannot read', async () => {
    const state = await written();
    const refusal = { code: 'NOT_FOUND', message: 'No checkpoint of pool-1 is kept here.' };
    const ended = scripted({ rewind: answered(1, { refusal }) });
    const unreadable = scripted({ rewind: answered(1, { refusal }) }, { checkpoint: 'none' });
    const read = (runner: CommandRunner) =>
      previewEnvRewind(depsOf(runner), input('reset', state), new AbortController().signal);

    expect(await read(ended.runner)).toEqual({ refusal: refusal.message });
    expect(await read(unreadable.runner)).toEqual({ refusal: expect.any(String) });
    expect(unreadable.told).toEqual(['']);
  });

  it('says a rewind refused for the people at work how many they are and the flag that lifts it, in its own words', async () => {
    const state = await written();
    const { runner } = scripted({
      rewind: answered(1, {
        refusal: {
          code: 'PEOPLE_ACTIVE',
          message:
            "1 person other than the user the rewind writes as changed records of the checkpoint's " +
            'objects in pool-1 in the hour before the rewind read it: it would take their work ' +
            'back. Rewind refused; rewind once they are done, or without --refuse-when-active. ' +
            'Nothing was written.',
        },
      }),
    });

    const outcome = await rewindEnvironment(depsOf(runner), {
      ...input('reset', state),
      target: { ...TARGET, kind: 'sandbox' },
    });

    expect(outcome.exitCode).toBe(1);
    expect(outcome.result.refusal).toBe(
      "1 person other than the user the rewind writes as changed records of the checkpoint's " +
        'objects in pool-1 in the hour before the rewind read it: it would take their work back. ' +
        'reset refused; reset once they are done, or give --accept-people-at-work, or ' +
        'checkpoint.reset.refuseWhenActive: false in the file. Nothing was written.',
    );
  });

  it('relays none of the lines its rewind and its preview refuse in the checkpoint script’s words, which it says itself in its own, and every other line as it comes', async () => {
    // Relayed, a reset refused for people at work said "or without
    // --refuse-when-active", a flag sandforge env does not take, then its
    // own line in the environment's words.
    const state = await written();
    const told: Array<((line: string) => string | undefined) | undefined> = [];
    const runner: CommandRunner = async (_script, _args, _signal, options) => {
      told.push(options?.relayLine);
      await options?.ask?.(FOUND);
      return answered(0, rewound('success'));
    };
    const reset = { ...input('reset', state), target: { ...TARGET, kind: 'sandbox' as const } };

    await rewindEnvironment(depsOf(runner), reset, await askedOf(runner, reset));
    await rewindEnvironment(depsOf(runner), reset);

    expect(told).toHaveLength(2);
    for (const relay of told) {
      expect(relay).toBeDefined();
      expect(
        relay?.(
          '1 person other than the user the rewind writes as changed records of the ' +
            "checkpoint's objects in pool-1 in the hour before the rewind read it: it would " +
            'take their work back. Rewind refused; rewind once they are done, or without ' +
            '--refuse-when-active. No record was written.',
        ),
      ).toBeUndefined();
      expect(
        relay?.(
          '  a rewind now would be refused (TOO_MANY_TO_REWIND): The rewind of pool-1 would ' +
            'rewind 9 records, past --max-records 4. Rewind refused; read its preview ' +
            '(--dry-run), then give a --max-records that holds it. No record was written.',
        ),
      ).toBeUndefined();
      expect(relay?.('  0 to delete · 2 to give back · 0 to bring back')).toBe(
        '  0 to delete · 2 to give back · 0 to bring back',
      );
    }
  });

  it('says a rewind past its most records in the file’s words, whose key lifts it', () => {
    const refusal = {
      code: 'TOO_MANY_TO_REWIND',
      message:
        'The rewind of pool-1 would rewind 9 records (5 to delete, 4 to give back, 0 to bring ' +
        'back), past --max-records 4. Rewind refused; read its preview (--dry-run), then give a ' +
        '--max-records that holds it. No record was written.',
    };

    const at = { ...input('reset', undefined), checkpoint: AFTER, journalDir };
    expect(
      envRewindRefusal('reset', refusal, { refuseWhenActive: true, maxRecords: 4 }, at).message,
    ).toBe(
      'The rewind of pool-1 would rewind 9 records (5 to delete, 4 to give back, 0 to bring ' +
        'back), past checkpoint.reset.maxRecords, 4. reset refused; read what it takes back, ' +
        'said above, then raise checkpoint.reset.maxRecords in the file. No record was written.',
    );
    // Any other refusal as it came.
    const other = { code: 'EMAILS_DELIVERED', message: 'pool-1 delivers every email.' };
    expect(envRewindRefusal('reset', other, { refuseWhenActive: true }, at)).toEqual(other);
  });

  it('names, of a reset refused after an erasure, what each resource a replace copies again is filled from', () => {
    const refusal = erasedSinceRefusal(
      'pool-1',
      { objects: ['Contact'], at: '2026-10-25T09:40:00.000Z' },
      'No record was written.',
    );
    const said = (verb: 'reset' | 'destroy', resources: Record<string, unknown>): string => {
      const given = input(verb, undefined);
      const { checked } = given.resolved;
      const resolved = {
        ...given.resolved,
        checked: { ...checked, file: { ...checked.file, resources } },
      } as EnvRewindInput['resolved'];
      const at = { target: TARGET, resolved, checkpoint: AFTER, journalDir };
      return envRewindRefusal(verb, refusal, { refuseWhenActive: true }, at).message;
    };
    const copying = {
      accounts: { kind: 'seed' },
      cloned: { kind: 'forge' },
      cases: { kind: 'forge' },
      claims: { kind: 'frozen' },
    };

    expect(said('reset', copying)).toContain(
      'the one from before. Replacing a resource copies again what it is filled from: the source ' +
        'of cloned, cases (forge), the dataset of claims (frozen). Take the person out there ' +
        'first, or leave them out of the resource, or they come back. To rewind it all the same',
    );
    // A seed invents its records, and a destroy copies nothing.
    expect(said('reset', { accounts: { kind: 'seed' } })).not.toContain('copies again');
    expect(said('destroy', copying)).not.toContain('copies again');
    for (const verb of ['reset', 'destroy'] as const) {
      expect(said(verb, copying)).toContain('refused: it may bring back the person erased. ');
    }
  });

  it('names no flag it does not take: what the preview says of an erasure, a masking and records outside, each by the command that lifts it', () => {
    const rewind = `${commandOf('checkpoint')} rewind`;
    const relayed = changedSinceLines({
      maskedSince: { fields: ['Account.Phone'], at: '2026-10-25T09:30:00.000Z' },
      erasedSince: { objects: ['Contact'], at: '2026-10-25T09:40:00.000Z' },
    }).map((line) => rewindRelayLine(line));

    expect(relayed[0]).toContain(`${rewind} --accept-unmask gives back the values`);
    expect(relayed[0]).not.toContain(`rewind ${rewind}`);
    expect(relayed[1]).toContain('Contact; a rewind to it would bring them back');
    expect(relayed.join(' ')).not.toContain('--accept-erased');
    expect(
      rewindRelayLine(
        '  without --accept-outside, the records they hang from stay, and so do they: each is ' +
          'said once the rewind is through',
      ),
    ).toContain(`without ${rewind} --accept-outside, the records`);
    // Its refusal is said once, in this command's words.
    const { message } = erasedSinceRefusal(
      'pool-1',
      { objects: ['Contact'], at: '2026-10-25T09:40:00.000Z' },
      'No record was written.',
    );
    expect(rewindRelayLine(message)).toBeUndefined();
  });

  it('asks its preview what a rewind held to the same bounds would be refused for, before the question', async () => {
    const state = await written();
    const { runner, lines } = scripted(
      { rewind: answered(1, { refusal: { code: 'PEOPLE_ACTIVE', message: 'Refused.' } }) },
      {
        ...FOUND,
        wouldBeRefused: [
          'refused (PEOPLE_ACTIVE): 2 people other than the user the rewind writes as changed ' +
            "records of the checkpoint's objects in pool-1 in the hour before the rewind read it: " +
            'it would take their work back. Rewind refused; rewind once they are done, or ' +
            'without --refuse-when-active. Nothing was written.',
          'refused (AUTOMATION): pool-1: what runs could not all be read.',
        ],
        wouldBeRefusedCodes: ['PEOPLE_ACTIVE', 'AUTOMATION'],
      },
    );

    const { preview } = await askedOf(runner, {
      ...input('reset', state),
      target: { ...TARGET, kind: 'sandbox' },
    });

    expect(lines[0]).toContain('--refuse-when-active');
    expect(preview).toMatchObject({
      wouldBeRefused: true,
      bounded: {
        code: 'PEOPLE_ACTIVE',
        message: expect.stringContaining(
          'reset refused; reset once they are done, or give --accept-people-at-work',
        ),
      },
    });
    expect(JSON.stringify(preview)).not.toContain('AUTOMATION');
  });

  it('refuses, rewinding nothing, while another apply of the org holds its lock, or once the state moved', async () => {
    const state = await written();
    const { runner, lines } = scripted({ rewind: answered(0, rewound('success')) });
    const held = acquireEnvLock(join(dir, 'locks'), ORG_ID, { operation: 'apply', env: 'pool' });
    if ('busy' in held) throw new Error('busy');

    const locked = await rewindEnvironment(depsOf(runner), input('reset', state));
    held.lock.release();
    await store.update(state, (s) => s);
    const moved = await rewindEnvironment(depsOf(runner), input('reset', state));

    expect(locked.exitCode).toBe(1);
    expect(locked.result.refusal).toContain('an apply of pool');
    expect(locked.result.refusalCodes).toEqual(['LOCKED']);
    expect(moved.exitCode).toBe(1);
    expect(moved.result.refusal).toContain('changed since it was read');
    expect(moved.result.refusalCodes).toEqual(['STATE_MOVED']);
    expect(lines).toEqual([]);
  });

  it('ends with the stop’s code when stopped, its journal left for the next run to take up', async () => {
    const state = await written();
    let stop: ((signal: 'SIGTERM') => void) | undefined;
    const runner: CommandRunner = async () => {
      stop?.('SIGTERM');
      return { code: 143, stdout: JSON.stringify(rewound('cancelled')), stderr: '' };
    };

    const outcome = await rewindEnvironment(
      depsOf(runner, {
        onStop: (listen) => {
          stop = listen as (signal: 'SIGTERM') => void;
          return () => undefined;
        },
      }),
      input('reset', state),
    );

    expect(outcome.exitCode).toBe(143);
    expect(outcome.result.status).toBe('cancelled');
  });

  /** A runner that answers a rewind as done, a stop heard while it ended; each other command by `other`. */
  const doneUnderAStop = (other: CommandRunner = async () => answered(0, {})) => {
    let stop: ((signal: 'SIGTERM') => void) | undefined;
    const lines: string[] = [];
    const runner: CommandRunner = async (script, args, signal) => {
      lines.push(String(args[0]));
      if (args[0] !== 'rewind') return other(script, args, signal);
      stop?.('SIGTERM');
      return answered(0, rewound('success'));
    };
    const over: Partial<EnvStepDeps> = {
      onStop: (listen) => {
        stop = listen as (signal: 'SIGTERM') => void;
        return () => undefined;
      },
    };
    return { runner, over, lines };
  };

  it('ends as the rewind did when the stop came as it was through: a reset done is no reset stopped', async () => {
    const state = await written();
    const { runner, over } = doneUnderAStop();
    const said: string[] = [];

    const outcome = await rewindEnvironment(
      depsOf(runner, { ...over, say: (line) => said.push(line) }),
      input('reset', state),
    );

    expect(outcome.exitCode).toBe(0);
    expect(outcome.result.status).toBe('success');
    expect(said).toContain(
      'the stop cut nothing of the reset short: it ends as it would have without it',
    );
  });

  it('keeps the environment destroyed once its org is rewound, the stop come meanwhile, and ends on its code while a checkpoint is left to delete', async () => {
    const state = await written();
    const deletes = async (): Promise<CommandRun> => ({ code: 130, stdout: '', stderr: '' });
    const { runner, over, lines } = doneUnderAStop(deletes);

    const outcome = await rewindEnvironment(depsOf(runner, over), input('destroy', state));

    expect(lines).toEqual(['rewind', 'delete', 'delete']);
    expect(outcome.exitCode).toBe(143);
    expect(outcome.result.status).toBe('cancelled');
    const kept = await store.read(ORG_ID, 'pool');
    expect(kept?.resources['accounts']?.status).toBe('destroyed');
    // Still named: the next destroy deletes them.
    expect(kept?.checkpoints).toEqual({ before: BEFORE, after: AFTER });
  });
});
