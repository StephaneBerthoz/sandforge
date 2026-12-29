import type { ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import {
  ASKS_CALLER_VARIABLE,
  answerChild,
  callerAsked,
  runToItsQuestion,
  type AskCaller,
} from './askedByCaller.js';
import { spawnRunner, type CommandRun, type CommandRunner } from './scriptRunner.js';
import { paced } from '../src/test/runnerPace.js';

/*
 * One run of a script asks the command that started it, and goes on with what
 * it is told. The channel between the two is a real one here, a probe started
 * in a process of its own; what the command does with the run it holds is held
 * to a runner that asks.
 */

const PROBE = join(__dirname, 'testing', 'stopProbe.ts');

/** Long enough for tsx to start on a loaded Windows runner. */
const STARTS_WITHIN = paced(120_000);

const ENDED: CommandRun = { code: 0, stdout: 'ended', stderr: '' };

const never = (): AbortSignal => new AbortController().signal;

describe('a script that asks the command that started it', () => {
  let inherited: string[];

  beforeEach(() => {
    inherited = process.execArgv;
    process.execArgv = ['--import', 'tsx'];
    vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
  });

  afterEach(() => {
    process.execArgv = inherited;
    vi.restoreAllMocks();
  });

  const probe = (args: string[], ask?: AskCaller): Promise<CommandRun> =>
    spawnRunner({ scriptPath: () => PROBE })('sandforge-checkpoint', args, never(), {
      ...(ask !== undefined ? { ask } : {}),
    });

  it(
    'hands it what it found, waits for its answer, and ends once its work is done',
    async () => {
      const found: unknown[] = [];

      const ran = await probe(['ask', 'one', 'two'], async (given) => {
        found.push(given);
        return 'POOL';
      });

      expect(found).toEqual([{ rest: ['one', 'two'] }]);
      expect(JSON.parse(ran.stdout)).toEqual({ answer: 'POOL', asks: 'ipc' });
      expect(ran.code).toBe(0);
    },
    STARTS_WITHIN,
  );

  it(
    'takes a question that failed, and a command that went away, for a no',
    async () => {
      const failed = await probe(['ask'], async () => {
        throw new Error('no terminal');
      });
      const gone = await probe(['ask-gone'], () => new Promise(() => undefined));

      expect(JSON.parse(failed.stdout)).toMatchObject({ answer: '' });
      expect(JSON.parse(gone.stdout)).toMatchObject({ answer: '' });
    },
    STARTS_WITHIN,
  );

  it(
    'asks no one when the command that started it answers nothing, whatever that one was started with',
    async () => {
      vi.stubEnv(ASKS_CALLER_VARIABLE, 'ipc');
      try {
        const ran = await probe(['ask']);

        expect(JSON.parse(ran.stdout)).toEqual({ answer: null, asks: null });
      } finally {
        vi.unstubAllEnvs();
      }
    },
    STARTS_WITHIN,
  );

  it('asks no one on a terminal, with no channel', () => {
    expect(callerAsked()).toBeUndefined();
  });

  it('answers its own question alone, whatever else goes through the channel', async () => {
    const child = Object.assign(new EventEmitter(), {
      send: vi.fn(() => true),
    }) as unknown as ChildProcess & { send: Mock };
    const ask = vi.fn(async () => 'POOL');
    answerChild(child, ask);

    child.emit('message', 'SIGINT');
    child.emit('message', null);
    child.emit('message', { kind: 'stop' });
    expect(ask).not.toHaveBeenCalled();
    child.emit('message', { kind: 'sandforge:asked', found: { differs: true } });
    await vi.waitFor(() => expect(child.send).toHaveBeenCalledTimes(1));

    expect(ask).toHaveBeenCalledExactlyOnceWith({ differs: true });
    expect(child.send).toHaveBeenCalledWith(
      { kind: 'sandforge:answered', answer: 'POOL' },
      expect.any(Function),
    );
  });
});

describe('a run held at its question', () => {
  /** A runner that asks, and lists what it was told and the lines it relayed. */
  function asking(found: unknown) {
    const told: string[] = [];
    const relayed: Array<string | undefined> = [];
    let stop: AbortSignal | undefined;
    const runner: CommandRunner = async (_script, _args, signal, options) => {
      stop = signal;
      relayed.push(options?.relayLine?.('as it reads'));
      told.push((await options?.ask?.(found)) ?? 'not asked');
      relayed.push(options?.relayLine?.('as it ends'));
      return signal.aborted ? { ...ENDED, code: 130 } : ENDED;
    };
    return { runner, told, relayed, stopped: () => stop?.aborted === true };
  }

  it('gives what it found, and goes on with the answer, its lines relayed as asked', async () => {
    const { runner, told, relayed } = asking({ differs: true });

    const held = await runToItsQuestion(runner, 'sandforge-checkpoint', ['rewind'], never(), {
      relayLine: (line) => `| ${line}`,
    });

    if (!('found' in held)) throw new Error('not held');
    expect(held.found).toEqual({ differs: true });
    expect(told).toEqual([]);
    expect(await held.goOn('POOL', never())).toEqual(ENDED);
    expect(told).toEqual(['POOL']);
    expect(relayed).toEqual(['| as it reads', '| as it ends']);
    await held.drop();
    expect(told).toEqual(['POOL']);
  });

  it('is told no when dropped, and relays nothing more', async () => {
    const { runner, told, relayed } = asking({});
    const held = await runToItsQuestion(runner, 'sandforge-checkpoint', ['rewind'], never());
    if (!('found' in held)) throw new Error('not held');

    await held.drop();

    expect(told).toEqual(['']);
    expect(relayed).toEqual(['as it reads', undefined]);
  });

  it('gives how it ended, of a run that asks nothing, and one that fails throws', async () => {
    const quiet: CommandRunner = async () => ENDED;
    const failing: CommandRunner = async () => {
      throw new Error('no such script');
    };

    expect(await runToItsQuestion(quiet, 'sandforge-checkpoint', ['rewind'], never())).toBe(ENDED);
    await expect(
      runToItsQuestion(failing, 'sandforge-checkpoint', ['rewind'], never()),
    ).rejects.toThrow('no such script');
  });

  it('is stopped as it reads by the one signal, and as it goes on by the other', async () => {
    const reading = new AbortController();
    const first = asking({});
    const held = await runToItsQuestion(
      first.runner,
      'sandforge-checkpoint',
      ['rewind'],
      reading.signal,
    );
    if (!('found' in held)) throw new Error('not held');
    // The signal of the reading reaches it no more once it is held.
    reading.abort();
    expect(first.stopped()).toBe(false);
    const goingOn = new AbortController();
    const ended = held.goOn('POOL', goingOn.signal);
    goingOn.abort();
    expect(first.stopped()).toBe(true);
    expect((await ended).code).toBe(130);

    // Stopped before it asks, it is told no, and says how it ended.
    const stopped = new AbortController();
    stopped.abort();
    const second = asking({});
    const run = await runToItsQuestion(
      second.runner,
      'sandforge-checkpoint',
      ['rewind'],
      stopped.signal,
    );
    expect(run).toMatchObject({ code: 130 });
    expect(second.told).toEqual(['']);
  });
});
