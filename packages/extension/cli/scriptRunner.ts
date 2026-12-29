/**
 * Running a script of this folder in a process of its own, with the
 * arguments after its name, and keeping what it said: how the MCP server runs
 * each of its tools, and how an environment runs each of its steps.
 *
 * Both run the script that already does the work rather than its modules in
 * their own process: every guard of the script holds as it holds on a
 * terminal, and none of them is written a second time by whoever runs it.
 *
 * What a runner keeps of a script is the answer an MCP client reads, and
 * what it relays ends in the log of a CI job or of that client: neither
 * holds a secret the script said (`withoutSecrets`), an access token an
 * error of `sf` quoted, an SFDX auth URL.
 */

import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { ANONYMIZATION_ENV } from '@sandforge/shared';
import { withoutSecrets } from '../src/core/common/withoutSecrets.js';
import { ASKS_CALLER_VARIABLE, answerChild, type AskCaller } from './askedByCaller.js';
import { FAILED_EXIT } from './exitCodes.js';
import { bothRelays, type RelayLine } from './relayedLines.js';
import { secretFreeLines } from './secretFreeLines.js';
import { STOP_CHANNEL_VARIABLE, STOP_MESSAGE, STOP_SIGNALS, stopExitCode } from './stopSignals.js';

/**
 * The scripts of this folder a runner starts: those the MCP server's tools
 * run (its own closed list, `Script`), `sandforge-env` among them, and those
 * an environment's steps run. Nothing else: a runner is never handed a path.
 */
export type RunnableScript =
  | 'sandforge-seed'
  | 'sandforge-clone'
  | 'sandforge-sync'
  | 'sandforge-checkpoint'
  | 'sandforge-frozen'
  | 'sandforge-dataops'
  | 'sandforge-empty'
  | 'sandforge-env'
  | 'sandforge-pipeline'
  | 'sandforge-users'
  | 'sandforge-audit';

/**
 * The scripts that read `SANDFORGE_ANONYMIZATION` themselves: those that run
 * a file, whose lines take no `--anonymize-everything`.
 */
const READS_THE_SETTING: ReadonlySet<RunnableScript> = new Set([
  'sandforge-env',
  'sandforge-pipeline',
]);

/** What one run of a script came to. */
export interface CommandRun {
  code: number;
  stdout: string;
  stderr: string;
}

/**
 * What one run of a script is told beside its line, each optional: a runner
 * that is not told keeps its own way.
 */
export interface RunOptions {
  /**
   * The command that relays this run's lines ({@link RELAYED_BY_VARIABLE}),
   * in place of the runner's own: the MCP server's `clone_org_plan` and
   * `clone_org` each tell the clone what its reader can give it, which the
   * server's other tools do not.
   */
  relayedBy?: string;
  /**
   * Hears what the script says on stderr as it says it, a whole line or a
   * whole redraw at a time, without its secrets (`secretFreeLines`): a run
   * that goes on past its call follows its lines by it.
   */
  onStderr?: (text: string) => void;
  /**
   * What this run's lines are relayed as, before the runner's own
   * ({@link SpawnOptions.relayLine}): a line the command says itself in its
   * own words held back. Kept as said, its secrets left out, for the answer
   * all the same.
   */
  relayLine?: RelayLine;
  /**
   * The file that lists what the environment's resets gave back
   * ({@link GIVEN_BACK_VARIABLE}): a removal of one of its runs reads those
   * records as they were before the reset.
   */
  givenBack?: string;
  /**
   * Answers the question the script asks, given what it found
   * (`askedByCaller.ts`): one whose line gives no `--yes`. Not given, such a
   * script has no terminal to ask on, and stops at its question.
   */
  ask?: AskCaller;
}

/**
 * Runs a script of this folder with the arguments after its name, and settles
 * once it has ended. The signal stops it as Ctrl-C stops it on a terminal.
 *
 * @typeParam S - The scripts it is asked to run: the MCP server narrows it to
 *   those its tools run.
 */
export type CommandRunner<S extends RunnableScript = RunnableScript> = (
  script: S,
  args: readonly string[],
  signal: AbortSignal,
  options?: RunOptions,
) => Promise<CommandRun>;

/** The runtime flags a script inherits: tsx's loader, never a debugger's port. */
function inheritedRuntimeFlags(): string[] {
  return process.execArgv.filter((flag) => !/^--inspect/.test(flag));
}

/** The file a script of this folder runs from. */
export function scriptFile(script: RunnableScript): string {
  return join(__dirname, `${script}.ts`);
}

/**
 * The variable a script finds set to the command that relays its lines, when
 * one does: `sandforge-env`, whose reader cannot give that command the
 * options a script's own advice names (`--sweep-late`, `--sweep-untied`,
 * `--sweep-list`). Relayed as they were, "(--sweep-untied takes them)" sent
 * that reader to a flag the destroy refused, exit 2.
 */
export const RELAYED_BY_VARIABLE = 'SANDFORGE_RELAYED_BY';

/**
 * The variable a removal finds set to the list of what the resets of an
 * environment gave back, when that environment runs it (`givenBackHere`). No
 * option of its line: the list says dates the environment alone keeps.
 */
export const GIVEN_BACK_VARIABLE = 'SANDFORGE_GIVEN_BACK';

/** How {@link spawnRunner} starts a script; each defaults to the runner's own. */
export interface SpawnOptions {
  /** The platform it runs on, which says how a script is stopped. */
  platform?: NodeJS.Platform;
  /** The file a script runs from: the script of this folder by that name. */
  scriptPath?: (script: RunnableScript) => string;
  /** The command whose output relays the script's lines ({@link RELAYED_BY_VARIABLE}). */
  relayedBy?: string;
  /**
   * What every script's lines are relayed as (`relayedLines.ts`), once their
   * secrets are left out. Kept as said, its secrets left out, for the answer
   * all the same.
   */
  relayLine?: RelayLine;
}

/**
 * Run a script of this folder in a process of its own, under the runtime this
 * process runs under, from the folder it was started in. It has no terminal: a
 * question it asks stops it. Its lines go on to this process's stderr a whole
 * line at a time as they come — a redraw a carriage return ends as one, the
 * last line once the script has ended (`secretFreeLines`) —, for whoever
 * reads it, and are kept for the answer, without the secrets either way.
 *
 * On POSIX it leads a process group of its own: a Ctrl-C typed at the
 * terminal that started this process reaches this process alone, which stops
 * the script with one SIGINT. Two would end it at once, past where it stops
 * cleanly. Windows has no signals, and Node ends a child it is asked to
 * SIGINT there at once: the script is started with an IPC channel instead,
 * and stopped with the message its stop signals hear as Ctrl-C
 * (`STOP_MESSAGE`). Either way it is told how (`STOP_CHANNEL_VARIABLE`), and
 * says this process stopped it, where it said to press Ctrl-C again.
 */
export function spawnRunner(options: SpawnOptions = {}): CommandRunner {
  const windows = (options.platform ?? process.platform) === 'win32';
  const scriptPath = options.scriptPath ?? scriptFile;
  return (script, args, signal, run = {}) =>
    new Promise((resolve, reject) => {
      // Read as each script starts: what this process sets meanwhile reaches it.
      const relayedBy = run.relayedBy ?? options.relayedBy;
      // What a script anonymizes is said by the parameters of the tool call
      // or the resource of the file that runs it: the variable a person sets
      // for the command lines they run would change it with nothing said.
      // What runs it reads the variable itself, and gives its lines the flag;
      // a file's commands take no such flag, and read it as on a terminal.
      const inherited: NodeJS.ProcessEnv = { ...process.env };
      if (!READS_THE_SETTING.has(script)) delete inherited[ANONYMIZATION_ENV];
      delete inherited[GIVEN_BACK_VARIABLE];
      const env: NodeJS.ProcessEnv = {
        ...inherited,
        ...(relayedBy !== undefined ? { [RELAYED_BY_VARIABLE]: relayedBy } : {}),
        ...(run.givenBack !== undefined ? { [GIVEN_BACK_VARIABLE]: run.givenBack } : {}),
        [STOP_CHANNEL_VARIABLE]: windows ? 'ipc' : 'signal',
      };
      // A script this one runs in turn asks no one of what this one's caller answers.
      if (run.ask !== undefined) env[ASKS_CALLER_VARIABLE] = 'ipc';
      else delete env[ASKS_CALLER_VARIABLE];
      // It hears its stop through the channel on Windows, and asks through it anywhere.
      const channel = windows || run.ask !== undefined;
      const child = spawn(
        process.execPath,
        [...inheritedRuntimeFlags(), scriptPath(script), ...args],
        {
          stdio: channel ? ['ignore', 'pipe', 'pipe', 'ipc'] : ['ignore', 'pipe', 'pipe'],
          env,
          detached: !windows,
          windowsHide: true,
        },
      );
      const out: Buffer[] = [];
      const err: Buffer[] = [];
      const ownRelay =
        run.relayLine !== undefined && options.relayLine !== undefined
          ? bothRelays(run.relayLine, options.relayLine)
          : (run.relayLine ?? options.relayLine);
      // Whole characters, as a chunk may end inside one, and whole lines, as
      // it may end inside a secret: the part of it the next chunk holds would
      // be let out (`secretFreeLines`).
      const relayed = {
        text: new StringDecoder('utf8'),
        lines: secretFreeLines((text) => process.stderr.write(text), ownRelay),
      };
      const heard =
        run.onStderr !== undefined
          ? { text: new StringDecoder('utf8'), lines: secretFreeLines(run.onStderr) }
          : undefined;
      child.stdout?.on('data', (chunk: Buffer) => out.push(chunk));
      child.stderr?.on('data', (chunk: Buffer) => {
        err.push(chunk);
        relayed.lines.write(relayed.text.write(chunk));
        heard?.lines.write(heard.text.write(chunk));
      });
      if (run.ask !== undefined) answerChild(child, run.ask);
      const stop = (): void => {
        if (!windows || !child.connected) {
          child.kill('SIGINT');
          return;
        }
        child.send(STOP_MESSAGE, (error) => {
          if (error) child.kill('SIGINT');
        });
      };
      if (signal.aborted) stop();
      else signal.addEventListener('abort', stop, { once: true });
      child.on('error', (error) => {
        signal.removeEventListener('abort', stop);
        reject(error);
      });
      child.on('close', (code, ended) => {
        signal.removeEventListener('abort', stop);
        for (const each of [relayed, heard]) {
          if (each === undefined) continue;
          each.lines.write(each.text.end());
          each.lines.end();
        }
        const bySignal = STOP_SIGNALS.find((each) => each === ended);
        resolve({
          code: code ?? (bySignal !== undefined ? stopExitCode(bySignal) : FAILED_EXIT),
          stdout: withoutSecrets(Buffer.concat(out).toString('utf8')),
          stderr: withoutSecrets(Buffer.concat(err).toString('utf8')),
        });
      });
    });
}
