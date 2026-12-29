import { describe, expect, it, vi } from 'vitest';
import type { EnvPlan } from '@sandforge/shared';
import { stagingRefusal, stagingWords } from '../../src/modules/checkpoint/stagingQuestion.js';
import type { CommandRunner, RunnableScript } from '../scriptRunner.js';
import {
  stagingAccepted,
  stagingAnswered,
  stagingGateLine,
  stagingGateOf,
  stagingGateRefusal,
  stagingHeard,
  stagingHeldBack,
  stagingQuestion,
} from './envStaging.js';

const { code, message } = stagingRefusal('UAT', 'removal');
const OTHER = { code: 'AUTOMATION_NOT_ACCEPTED', message: 'A trigger runs as accounts go.' };

/** What the environment reads of an answer. */
const heard = (answer: unknown): unknown => {
  const { stdout, staging } = stagingHeard(JSON.stringify(answer));
  expect(staging).toBe(true);
  return JSON.parse(stdout);
};

describe('what a script answers of a sandbox marked Staging', () => {
  it('is taken out of a list of words and of the codes beside it, the others kept in their order', () => {
    expect(
      heard({
        refusals: [message, OTHER.message],
        refusalCodes: [code, OTHER.code],
        wouldBeRefused: [OTHER.message, message],
        wouldBeRefusedCodes: [OTHER.code, code],
      }),
    ).toEqual({
      refusals: [OTHER.message],
      refusalCodes: [OTHER.code],
      wouldBeRefused: [OTHER.message],
      wouldBeRefusedCodes: [OTHER.code],
    });
  });

  it('is taken out of a refusal said first, the next one said in its place, or none', () => {
    expect(heard({ refused: { code, message }, alsoRefused: [OTHER], exit: 1 })).toEqual({
      refused: OTHER,
      alsoRefused: [],
      exit: 1,
    });
    expect(heard({ refused: { code, message }, exit: 1 })).toEqual({ exit: 1 });
    expect(heard({ refused: OTHER, alsoRefused: [{ code, message }] })).toEqual({
      refused: OTHER,
      alsoRefused: [],
    });
  });

  it('is taken out of what a masking posts of the org it writes over', () => {
    const posted = (refusals: unknown[]) => ({
      posted: [
        { type: 'dataops:anonymize:preview:response', payload: { counts: { Contact: 12_000 } } },
        { type: 'dataops:automation:response', payload: { emails: [], refusals } },
      ],
    });

    expect(heard(posted([OTHER, { code, message }]))).toEqual(posted([OTHER]));
  });

  it('leaves an answer that says nothing of it, or that is no JSON, as it was', () => {
    const answer = JSON.stringify({ refusals: [OTHER.message], refusalCodes: [OTHER.code] });

    expect(stagingHeard(answer)).toEqual({ stdout: answer });
    expect(stagingHeard(`refused (${code})`)).toEqual({ stdout: `refused (${code})` });
  });

  it('is not relayed: the environment says it once', () => {
    expect(stagingHeldBack(`a removal would be refused (${code}): ${message}`)).toBeUndefined();
    expect(stagingHeldBack('Account 3 to delete')).toBe('Account 3 to delete');
  });
});

describe('the gate of a plan there', () => {
  const read = {
    previews: { gone: [{ n: 2 }, { n: 1, staging: true }], kept: [{ n: 1, staging: true }] },
    dryRuns: { again: { answer: {}, staging: true }, contacts: { answer: {}, staging: true } },
  };

  it('names what is deleted, replaced or run that is asked about, never what is kept', () => {
    const actions = [
      { resource: 'gone', action: 'delete' as const },
      { resource: 'kept', action: 'keep' as const },
      { resource: 'again', action: 'create' as const },
      { resource: 'contacts', action: 'keep' as const },
      { resource: 'plain', action: 'create' as const },
    ];

    expect(stagingGateOf(actions, read, undefined)).toEqual({
      staging: { resources: ['gone', 'again'], accepted: false },
    });
    expect(stagingGateOf(actions, read, 'line').staging?.accepted).toBe(true);
    expect(stagingGateOf(actions, read, 'question').staging?.accepted).toBe(false);
    expect(stagingGateOf(actions.slice(1, 2), read, undefined)).toEqual({});
  });

  it('refuses where neither the line nor a question answers it, in the words of the act', () => {
    const gate = { staging: { resources: ['gone'], accepted: false } };

    expect(stagingGateRefusal(gate, 'UAT', 'apply', undefined)).toEqual(
      stagingRefusal('UAT', 'apply'),
    );
    expect(stagingGateRefusal(gate, 'UAT', 'destroy', undefined)?.message).toContain(
      'give --accept-staging to take the environment back all the same',
    );
    expect(stagingGateRefusal(gate, 'UAT', 'apply', 'line')).toBeUndefined();
    expect(stagingGateRefusal(gate, 'UAT', 'apply', 'question')).toBeUndefined();
    expect(stagingGateRefusal({}, 'UAT', 'apply', undefined)).toBeUndefined();
  });

  it('is said in the plan and at the head of its question, until it is accepted', () => {
    const gates = { staging: { resources: ['gone', 'again'], accepted: false } };
    const question = 'Type UAT to apply it:';

    expect(stagingGateLine(gates)).toEqual([
      'sandbox marked Staging: asked before gone, again, which the line accepts with --accept-staging',
    ]);
    expect(stagingQuestion(gates, 'UAT', question)).toBe(`${stagingWords('UAT')} ${question}`);

    const answered = stagingAnswered({ gates } as unknown as EnvPlan).gates;
    expect(answered.staging).toEqual({ resources: ['gone', 'again'], accepted: true });
    expect(stagingQuestion(answered, 'UAT', question)).toBe(question);
    expect(stagingGateLine(answered)).toEqual([
      'sandbox marked Staging: asked before gone, again, accepted by the line (--accept-staging)',
    ]);
    expect(stagingGateLine({})).toEqual([]);
  });
});

describe('the acceptance handed on', () => {
  const LINES: ReadonlyArray<[RunnableScript, string[], boolean]> = [
    ['sandforge-seed', ['--template', 'a.json', '--target', 'UAT', '--json'], true],
    ['sandforge-seed', ['--verify', 'a.json', '--target', 'UAT', '--json'], false],
    ['sandforge-seed', ['--remove', 'a.json', '--target', 'UAT', '--json'], true],
    ['sandforge-clone', ['--source', 'PROD', '--target', 'UAT'], true],
    ['sandforge-clone', ['--verify', 'a.json', '--target', 'UAT'], false],
    ['sandforge-clone', ['--remove', 'a.json', '--target', 'UAT'], true],
    ['sandforge-frozen', ['load', '--config', 'a.json', '--target', 'UAT'], false],
    ['sandforge-frozen', ['remove', '--config', 'a.json', '--target', 'UAT'], true],
    ['sandforge-users', ['apply', '--org', 'UAT', '--yes'], true],
    ['sandforge-users', ['remove', '--org', 'UAT', '--run', '1', '--yes'], true],
    ['sandforge-dataops', ['anonymize', '--org', 'UAT', '--yes'], true],
    ['sandforge-checkpoint', ['replay', '--target', 'UAT', '--yes'], true],
    ['sandforge-checkpoint', ['take', '--org', 'UAT'], false],
    // Its line holds the acceptance already, when it has it.
    ['sandforge-checkpoint', ['rewind', '--org', 'UAT', '--yes'], false],
  ];

  it.each(LINES)('goes to %s %j: %s', async (script, args, takes) => {
    const runner = vi.fn<CommandRunner>().mockResolvedValue({ code: 0, stdout: '', stderr: '' });
    const { signal } = new AbortController();

    await stagingAccepted(runner, true)(script, args, signal, { givenBack: 'a.json' });
    await stagingAccepted(runner, false)(script, args, signal);

    expect(runner.mock.calls[0]).toEqual([
      script,
      takes ? [...args, '--accept-staging'] : args,
      signal,
      { givenBack: 'a.json' },
    ]);
    expect(runner.mock.calls[1]?.[1]).toEqual(args);
  });
});
