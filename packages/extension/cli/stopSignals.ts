/**
 * The signals that stop a command line's run, and the exit code each leaves.
 *
 * Each command heard Ctrl-C alone (SIGINT): it stopped before its next call,
 * said what it wrote and where its run is kept. Jenkins aborts a build, and
 * its `timeout` step ends one, with SIGTERM; a closed terminal or a dropped
 * SSH session sends SIGHUP. Either killed the process outright, and the
 * summary that names what the run created, which `--remove` takes it back
 * from, was never printed. Both now stop a run as Ctrl-C does; a second
 * signal still ends the process at once.
 *
 * Started by `npx` (npm exec), a script hears each Ctrl-C twice: from the
 * terminal, which signals the whole group, and from npm, which sends its
 * children every SIGINT and SIGTERM it gets. Where `/bin/sh` runs a lone
 * command without a fork of its own, as bash does on macOS, the script is
 * npm's child, and npm's copy, a few milliseconds later, ended it at once:
 * a script run by `npm exec --script-shell=/bin/bash` said it was stopping,
 * then ended on 130 with no summary.
 */

import { stopsTheCommand } from '../src/core/engine/runStop.js';
import { endQuestionLine } from './prompt.js';

/**
 * How long after a stop the same signal is taken for its relay, not for a
 * second Ctrl-C: npm's comes within milliseconds, a person's after reading
 * the line that says a second one ends the run at once.
 */
export const RELAY_WINDOW_MS = 1_000;

/** The signals a run stops on. */
export const STOP_SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const;

/** One of them. */
export type StopSignal = (typeof STOP_SIGNALS)[number];

/** The exit code a shell gives a process each signal ended: 128 and its number. */
const SIGNAL_EXIT: Readonly<Record<StopSignal, number>> = {
  SIGHUP: 129,
  SIGINT: 130,
  SIGTERM: 143,
};

/** The exit code of a run that `signal` stopped. */
export function stopExitCode(signal: StopSignal): number {
  return SIGNAL_EXIT[signal];
}

/**
 * Whether the stop the run heard last came from the command that started it
 * — the MCP server, an environment — and not from a terminal: its message on
 * the IPC channel, or a signal where that command started the run alone in a
 * process group of its own ({@link STOP_CHANNEL_VARIABLE}), which no
 * terminal's Ctrl-C reaches. Set as a stop is heard, before the run is told;
 * cleared each time a run begins to hear its stops.
 */
let stoppedByItsCommand = false;

/**
 * What stopped the run, as its lines name it once it is over: `stopped`, of
 * none heard. Kept as the next step of the run begins to hear its stops.
 */
let stoppedBy = 'stopped';

/**
 * What stopped the run, by its name: `stopped by Ctrl-C`, `stopped by a
 * SIGTERM`. The one sentence of every command: a job a CI cancels sends a
 * SIGTERM, and the lines of a seed it stopped said "stopped by Ctrl-C".
 */
export function stoppedByWords(): string {
  return stoppedBy;
}

/** What a run that the command that started it stopped says did. */
const BY_ITS_COMMAND = 'stopped by the command that started it';

/** A stop is heard, from the command that started the run or not: see {@link stoppedByWords}. */
function heard(signal: StopSignal, byItsCommand: boolean): void {
  stoppedByItsCommand = byItsCommand;
  if (byItsCommand) stoppedBy = BY_ITS_COMMAND;
  else stoppedBy = signal === 'SIGINT' ? 'stopped by Ctrl-C' : `stopped by a ${signal}`;
}

/**
 * What ends a stopped run at once, in the words of the signal that stopped
 * it: after a SIGTERM — a CI job cancelled or timed out — or a SIGHUP, no one
 * is there to press Ctrl-C, and any signal that follows ends the process
 * ({@link onStopSignal}). Every command said "Ctrl-C again" whatever the signal.
 * A run the command that started it stopped says so instead: a client's
 * run_stop reached a script of the MCP server as a SIGINT, and its line said
 * "Ctrl-C again ends it at once" where no one was at a terminal.
 */
export function secondStopWords(signal: StopSignal): string {
  if (stoppedByItsCommand) return BY_ITS_COMMAND;
  return signal === 'SIGINT' ? 'Ctrl-C again ends it at once' : 'a second signal ends it at once';
}

/**
 * Say on stderr that `signal` stopped the run, and what the stop does:
 * `interrupted: <what> (<what ends it at once>)`, on a line of its own. Its
 * newline ends the line a terminal shows `^C` on; a question waiting on its
 * answer has its line ended instead ({@link endQuestionLine}), and once
 * stopped ends it no more.
 */
export function sayInterrupted(what: string, signal: StopSignal): void {
  const ended = endQuestionLine();
  process.stderr.write(`${ended ? '' : '\n'}interrupted: ${what} (${secondStopWords(signal)})\n`);
}

/**
 * What a command says as it ends of a stop that cut nothing: it came once the
 * last of the work was under way, or done. The command ends with the code of
 * that work: ended on the signal's, a run that had written every record read
 * as one stopped part way, and a pipeline that ran it again wrote it twice.
 *
 * @param what - The work, as a line names it: `the seed`.
 */
export function stopCutNothingLine(what: string): string {
  return `the stop cut nothing of ${what} short: it ends as it would have without it`;
}

/**
 * What a command says as a stop comes once its last write is through: there
 * is nothing left to stop, and the command ends once it has said what it wrote.
 */
export function workOverWords(what: string): string {
  return `${what} is over, and the command ends once it has said what it wrote`;
}

/**
 * Run a command that hears its stops ({@link onStopSignal}) until it is over,
 * whatever ends it. Let go of as the last write went through, a signal that
 * came as the command read what the target's automation had done, or printed
 * its summary, ended the process with neither, on the signal's code, for a
 * run that was done.
 *
 * @param run - The command, told how to hand over what lets its signals go.
 */
export async function heardUntilOver(
  run: (hold: (release: () => void) => void) => Promise<void>,
): Promise<void> {
  const held: Array<() => void> = [];
  try {
    await run((release) => held.push(release));
  } finally {
    for (const release of held) release();
  }
}

/**
 * What a parent that started the run with an IPC channel sends to stop it as
 * Ctrl-C does. Windows has no signals: Node ends a child it is asked to
 * SIGINT at once, before it says what it wrote, so the MCP server stops a
 * script there with this message.
 */
export const STOP_MESSAGE = 'sandforge:stop';

/**
 * The variable a parent sets to the way it stops the run it starts. `ipc`,
 * with the IPC channel it opens, when the channel is the run's way to stop.
 * Only then is the channel heard and let go of: a process that has one for
 * another purpose — a test runner's worker, whose channel to its parent is
 * what keeps it alive — kept the channel unheld, and the worker ended in the
 * middle of its tests. `signal` when it started the run in a process group of
 * its own and stops it with a SIGINT sent to it alone: no terminal's Ctrl-C
 * reaches the run, and a stop it hears is that parent's.
 */
export const STOP_CHANNEL_VARIABLE = 'SANDFORGE_STOP_CHANNEL';

/**
 * Hear each stop signal once, as one stop: the first that comes calls `stop`
 * and lets every one of them go, so a second ends the process as the
 * platform ends it — but for the same signal again within
 * {@link RELAY_WINDOW_MS}, its relay by the npm that started the script,
 * which is let go of and heard no more. Heard with `process.once`, as the
 * commands heard Ctrl-C. Started with an IPC channel for it
 * ({@link STOP_CHANNEL_VARIABLE}), the run hears {@link STOP_MESSAGE} as
 * Ctrl-C too; the channel is let go of at once, so it never keeps alive a
 * run whose work is done. From the stop on, no call the network broke goes
 * again ({@link stopsTheCommand}).
 *
 * @returns What lets them go, once the run is over.
 */
export function onStopSignal(stop: (signal: StopSignal) => void): () => void {
  stoppedByItsCommand = false;
  let stopped = false;
  stopsTheCommand(() => stopped);
  const listeners = new Map<StopSignal, () => void>();
  /**
   * Of each signal, what takes its relay once a stop came on it, and does
   * nothing before. Added before the stop's own listener, it is still there
   * once `process.once` let that one go: a signal with no listener at all,
   * for an instant, is the platform's, and ends the process. And it is
   * called before that listener for the stop's own signal, so the stop is
   * never taken for its relay.
   */
  const holds = new Map<StopSignal, () => void>();
  let message: ((sent: unknown) => void) | undefined;
  /** The signal a stop came on, while its relay may still come. */
  let relayOf: { signal: StopSignal; timer?: ReturnType<typeof setTimeout> } | undefined;
  const letGo = (signal: StopSignal): void => {
    const hold = holds.get(signal);
    if (hold) process.off(signal, hold);
    holds.delete(signal);
    if (relayOf?.signal === signal) {
      clearTimeout(relayOf.timer);
      relayOf = undefined;
    }
  };
  const letStopsGo = (): void => {
    for (const [signal, listener] of listeners) process.off(signal, listener);
    listeners.clear();
    if (message) process.off('message', message);
    message = undefined;
  };
  const release = (): void => {
    letStopsGo();
    for (const signal of STOP_SIGNALS) letGo(signal);
  };
  for (const signal of STOP_SIGNALS) {
    const hold = (): void => {
      if (relayOf?.signal === signal) letGo(signal);
    };
    holds.set(signal, hold);
    process.on(signal, hold);
    const listener = (): void => {
      letStopsGo();
      for (const other of STOP_SIGNALS) if (other !== signal) letGo(other);
      const held: NonNullable<typeof relayOf> = { signal };
      relayOf = held;
      const timer = setTimeout(() => letGo(signal), RELAY_WINDOW_MS);
      // Kept alive by nothing but its run. A stand-in for the timers, as a
      // test that answers every pause at once makes, may give back no handle.
      if (typeof timer === 'object') timer.unref();
      if (relayOf === held) held.timer = timer;
      heard(signal, process.env[STOP_CHANNEL_VARIABLE] === 'signal');
      stopped = true;
      stop(signal);
    };
    listeners.set(signal, listener);
    process.once(signal, listener);
  }
  if (process.env[STOP_CHANNEL_VARIABLE] === 'ipc' && typeof process.send === 'function') {
    message = (sent: unknown): void => {
      if (sent !== STOP_MESSAGE) return;
      release();
      heard('SIGINT', true);
      stopped = true;
      stop('SIGINT');
    };
    process.on('message', message);
    process.channel?.unref();
  }
  return release;
}
