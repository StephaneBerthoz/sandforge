/**
 * The question of a script another command of this folder runs, asked on that
 * command's terminal: the script has none of its own.
 *
 * `sandforge env reset` showed what a rewind would do by a first run of the
 * checkpoint script, asked for the alias, then ran the script a second time,
 * which read the org again and rewound what it found then: a record changed
 * while the question waited was taken back with the rest, though nobody had
 * read it. Here one run reads the org, hands what it found to the command
 * that started it, and waits: the command shows it, asks, and answers. What
 * the run then does is what was shown.
 *
 * They talk over an IPC channel, opened for such a run alone
 * (`RunOptions.ask`). A caller that goes away closes it, and the script takes
 * that for a no: it ends having written nothing.
 */

import type { ChildProcess } from 'node:child_process';
import type { CommandRun, CommandRunner, RunnableScript, RunOptions } from './scriptRunner.js';

/** Asks the caller, given what the script found, for the word to go on with; '' for a no. */
export type AskCaller = (found: unknown) => Promise<string>;

/** The variable a script finds set to `ipc` when the command that started it answers its question. */
export const ASKS_CALLER_VARIABLE = 'SANDFORGE_ASKS_CALLER';

/** What marks a message of this exchange among those of the channel: the stop's is another. */
const ASKED = 'sandforge:asked';
const ANSWERED = 'sandforge:answered';

/** The value `key` holds of a message, when it is one of this exchange's. */
function valueOf(message: unknown, kind: string, key: string): { value: unknown } | undefined {
  if (typeof message !== 'object' || message === null) return undefined;
  const held = message as Record<string, unknown>;
  return held.kind === kind ? { value: held[key] } : undefined;
}

/** In the script: how it asks its caller, when it was started to; none on a terminal. */
export function callerAsked(): AskCaller | undefined {
  if (process.env[ASKS_CALLER_VARIABLE] !== 'ipc' || typeof process.send !== 'function') {
    return undefined;
  }
  return (found) =>
    new Promise((resolve) => {
      const settle = (answer: string): void => {
        process.off('message', heard);
        process.off('disconnect', gone);
        // Held while it waits only: left held, the script never ended.
        process.channel?.unref();
        resolve(answer);
      };
      const heard = (message: unknown): void => {
        const answer = valueOf(message, ANSWERED, 'answer');
        if (answer) settle(typeof answer.value === 'string' ? answer.value : '');
      };
      const gone = (): void => settle('');
      process.on('message', heard);
      process.once('disconnect', gone);
      process.channel?.ref();
      process.send?.({ kind: ASKED, found }, undefined, undefined, (error: Error | null) => {
        if (error) settle('');
      });
    });
}

/** In the caller: answer what `child`, started with an IPC channel, asks. */
export function answerChild(child: Pick<ChildProcess, 'on' | 'send'>, ask: AskCaller): void {
  child.on('message', (message: unknown) => {
    const asked = valueOf(message, ASKED, 'found');
    if (!asked) return;
    const answer = (text: string): void => {
      // The script may be gone by now, stopped or failed: nothing to answer.
      child.send({ kind: ANSWERED, answer: text }, () => undefined);
    };
    ask(asked.value).then(answer, () => answer(''));
  });
}

/** A script's run held at its question. */
export interface HeldRun {
  /** What it found, as it asked. */
  found: unknown;
  /** Answer it, and wait for its end; `signal` stops it as it stops any run. */
  goOn(answer: string, signal: AbortSignal): Promise<CommandRun>;
  /** Answer it no, its last lines relayed no more, and wait for its end; nothing once answered. */
  drop(): Promise<void>;
}

/**
 * Run a script up to its question.
 *
 * @param signal - Stops it until it asks; `goOn` takes its own from there.
 * @returns The run, held; or how it ended, when it ended without asking.
 */
export async function runToItsQuestion(
  runner: CommandRunner,
  script: RunnableScript,
  args: readonly string[],
  signal: AbortSignal,
  options: Pick<RunOptions, 'relayLine'> = {},
): Promise<HeldRun | CommandRun> {
  const stop = new AbortController();
  const onStop = (): void => stop.abort();
  if (signal.aborted) onStop();
  else signal.addEventListener('abort', onStop, { once: true });
  let dropped = false;
  let answer: ((text: string) => void) | undefined;
  let askedNow: (found: unknown) => void = () => undefined;
  const asked = new Promise<{ found: unknown }>((resolve) => {
    askedNow = (found) => resolve({ found });
  });
  const ended = runner(script, args, stop.signal, {
    relayLine: (line) => {
      if (dropped) return undefined;
      return options.relayLine !== undefined ? options.relayLine(line) : line;
    },
    ask: (found) =>
      new Promise((resolve) => {
        answer = resolve;
        askedNow(found);
      }),
  });
  try {
    const first = await Promise.race([asked, ended]);
    if (!('found' in first)) return first;
    const drop = async (): Promise<void> => {
      if (answer === undefined) return;
      dropped = true;
      answer('');
      answer = undefined;
      await ended.catch(() => undefined);
    };
    if (signal.aborted) {
      await drop();
      return await ended;
    }
    return {
      found: first.found,
      goOn: async (text, goesOnUntil) => {
        const forward = (): void => stop.abort();
        if (goesOnUntil.aborted) forward();
        else goesOnUntil.addEventListener('abort', forward, { once: true });
        try {
          answer?.(text);
          answer = undefined;
          return await ended;
        } finally {
          goesOnUntil.removeEventListener('abort', forward);
        }
      },
      drop,
    };
  } finally {
    signal.removeEventListener('abort', onStop);
  }
}
