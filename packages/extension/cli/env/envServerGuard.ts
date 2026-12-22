/**
 * What an environment the MCP server relays may not do, whatever its file
 * says: copy a production org's personal data as read (`accept: { realData:
 * true }` without an anonymization of every personal field), keep the
 * emails and phone numbers it holds (`keepContactPoints: true`), or have a
 * replay keep those a checkpoint holds. The file is written by whoever can
 * write a file, an agent among them, and nothing checks it was reviewed: a
 * person applies it on a terminal, or in CI, where the file is the
 * project's. No setting of the server lifts it, as no tool takes the
 * checkpoint replay's `--no-real-data`.
 *
 * It guards the server's tools, not the machine: an agent that also has a
 * shell can run `sandforge env` itself.
 */

import { commandOf, typedWord } from '../invocation.js';
import { RELAYED_BY_VARIABLE } from '../scriptRunner.js';

/** The code of what the server refuses of an environment's real data. */
export const REAL_DATA_NOT_ALLOWED = 'REAL_DATA_NOT_ALLOWED';

/** What the MCP server names itself when it relays a script's lines. */
const SERVER = 'sandforge mcp';

/** The line a person runs on a terminal instead, which the refusals name. */
export interface EnvServerRelay {
  line: string;
}

/**
 * The relay of the MCP server, when it started this command, with the line
 * that applies the file on a terminal; undefined otherwise.
 */
export function serverRelayOf(
  env: NodeJS.ProcessEnv,
  file: string,
  alias: string,
): EnvServerRelay | undefined {
  if (env[RELAYED_BY_VARIABLE]?.trim() !== SERVER) return undefined;
  return { line: `${commandOf('env')} apply --file ${typedWord(file)} --org ${typedWord(alias)}` };
}

/**
 * Why the server refuses a forge resource whose source is a production org,
 * or undefined when it may run: it anonymizes every personal field and
 * neutralizes the contact points.
 */
export function serverRealDataRefusal(
  run: { acceptRealData: boolean; keepsContactPoints: boolean; anonymizes: boolean },
  what: string,
  relay: EnvServerRelay,
): string | undefined {
  const kept = [
    ...(run.acceptRealData && !run.anonymizes
      ? ['its personal fields as read (accept: { realData: true })']
      : []),
    ...(run.keepsContactPoints ? ['its emails and phone numbers (keepContactPoints: true)'] : []),
  ];
  if (kept.length === 0) return undefined;
  return (
    `its source, ${what}, is a production org, and the file keeps ${kept.join(' and ')}: ` +
    'the MCP server never copies real people’s data as read, whatever a file says. A person ' +
    `applies it on a terminal, the file reviewed: ${relay.line}. Or anonymize, and leave ` +
    'contact points neutralized.'
  );
}

/**
 * Why the server refuses a replay resource that keeps the emails and phone
 * numbers of its checkpoint, real people's in a copy of production; or
 * undefined when it does not.
 */
export function serverReplayRefusal(
  run: { keepContactPoints?: boolean },
  relay: EnvServerRelay,
): string | undefined {
  if (run.keepContactPoints !== true) return undefined;
  return (
    'it keeps the emails and phone numbers of its checkpoint (keepContactPoints: true), which ' +
    'may be real people’s: the MCP server never replays them as read, whatever a file says. A ' +
    `person applies it on a terminal, the file reviewed: ${relay.line}. Or leave them ` +
    'neutralized.'
  );
}
