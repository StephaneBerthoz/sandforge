/**
 * The orgs the MCP server may write to, as the person who starts it sets them.
 *
 * `confirm` was the only rule the server added to the scripts' own guards, and
 * the model gives it: it stops a slip, not a model turned by a text it read in
 * an org — a validation rule's message, a value a web form left. The scripts
 * refuse a production, and nothing else: a shared UAT or Full sandbox could be
 * seeded, cloned into, rewound or emptied by any call its alias confirmed.
 *
 * The orgs set here are out of the model's reach: on the server's line, or in
 * its environment, both written where the client starts it. A call that writes
 * to another org is refused before any script runs, whatever `confirm` says;
 * a dry run, a preview, a plan and a read run as before. Set nowhere, the
 * server writes to any org a call confirms, as it always did.
 */

import { SF_ALIAS_RE } from './commandLine.js';

/** The flag that names the orgs the server may write to, separated by commas. */
export const WRITE_ORGS_FLAG = '--write-orgs';

/** The flag that has the server write to no org. */
export const READ_ONLY_FLAG = '--read-only';

/** The variable that names the orgs, for a client whose configuration sets variables. */
export const WRITE_ORGS_VARIABLE = 'SANDFORGE_MCP_WRITE_ORGS';

/** The variable that has the server write to no org: `1` or `true`. */
export const READ_ONLY_VARIABLE = 'SANDFORGE_MCP_READ_ONLY';

/** The codes of its refusals: a write to an org it does not list, a write of a server that writes to none. */
export const WRITE_REFUSAL_CODES = { notListed: 'ORG_NOT_ALLOWED', readOnly: 'READ_ONLY' } as const;

/** Where the orgs were set: on the server's line, or in its environment. */
type SetBy = 'line' | 'environment';

/** The orgs a server writes to: any a call confirms, those listed, or none. */
export type WriteOrgs =
  | { kind: 'any' }
  | { kind: 'listed'; orgs: readonly string[]; setBy: SetBy }
  | { kind: 'none'; setBy: SetBy };

/** A server started with neither flag nor variable: as every server before them. */
export const ANY_ORG: WriteOrgs = { kind: 'any' };

/** What the server was started with, and the variables its line made it leave unread. */
export interface WriteOrgsRead {
  writeOrgs: WriteOrgs;
  unread: string[];
}

const NOT_STARTED = 'The server did not start.';

/** `DEV`, `DEV and SB`, `DEV, SB and UAT`. */
function listed(orgs: readonly string[]): string {
  return orgs.length < 2
    ? orgs.join('')
    : `${orgs.slice(0, -1).join(', ')} and ${orgs[orgs.length - 1] ?? ''}`;
}

/** The orgs a list names, each once, in its order: or why it is refused. */
function orgsOf(lists: readonly string[], named: string): { orgs: string[] } | { refusal: string } {
  const orgs: string[] = [];
  for (const word of lists.flatMap((list) => list.split(','))) {
    const org = word.trim();
    if (org === '') continue;
    if (!SF_ALIAS_RE.test(org)) {
      return {
        refusal:
          `${named} names "${org}", which is no org's alias or username as sf alias list ` +
          'shows them: letters, digits and _ . @ + -, the orgs separated by commas. ' +
          NOT_STARTED,
      };
    }
    if (!orgs.includes(org)) orgs.push(org);
  }
  if (orgs.length === 0) {
    return {
      refusal:
        `${named} names no org: name the aliases of the orgs the server may write to, ` +
        `separated by commas, or give ${READ_ONLY_FLAG} (${READ_ONLY_VARIABLE}=1) for none. ` +
        NOT_STARTED,
    };
  }
  return { orgs };
}

/** Whether the read-only variable is on, off, or a value it cannot be read as. */
function readOnlyOf(value: string | undefined): boolean | { refusal: string } {
  const said = value?.trim().toLowerCase() ?? '';
  if (said === '' || said === '0' || said === 'false') return false;
  if (said === '1' || said === 'true') return true;
  return {
    refusal:
      `${READ_ONLY_VARIABLE} is "${value ?? ''}": 1 has the server write to no org, 0 or ` +
      `leaving it out lets it write. ${NOT_STARTED}`,
  };
}

/**
 * The orgs the server writes to, from its line (`args`, after the program and
 * the script) and from `env`. The line decides when it gives either flag, and
 * the variables are then left unread; the variables decide otherwise. Both
 * flags, or both variables, are refused: one has the server write to no org,
 * the other to those it names. So is a list that names no org, rather than
 * read as no list at all, which writes to every org.
 */
export function writeOrgsOf(
  args: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
): WriteOrgsRead | { refusal: string } {
  const lists = args.flatMap((arg, i) =>
    arg === WRITE_ORGS_FLAG && i + 1 < args.length ? [args[i + 1] ?? ''] : [],
  );
  const readOnly = args.includes(READ_ONLY_FLAG);
  const set = [READ_ONLY_VARIABLE, WRITE_ORGS_VARIABLE].filter(
    (name) => (env[name] ?? '').trim() !== '',
  );
  if (readOnly && lists.length > 0) {
    return {
      refusal:
        `${READ_ONLY_FLAG} and ${WRITE_ORGS_FLAG} are both given: the first has the server ` +
        `write to no org, the second to those it names. Give one. ${NOT_STARTED}`,
    };
  }
  if (readOnly) return { writeOrgs: { kind: 'none', setBy: 'line' }, unread: set };
  if (lists.length > 0) {
    const read = orgsOf(lists, WRITE_ORGS_FLAG);
    return 'refusal' in read
      ? read
      : { writeOrgs: { kind: 'listed', orgs: read.orgs, setBy: 'line' }, unread: set };
  }
  const noOrg = readOnlyOf(env[READ_ONLY_VARIABLE]);
  if (typeof noOrg !== 'boolean') return noOrg;
  const list = env[WRITE_ORGS_VARIABLE];
  if (noOrg && list !== undefined) {
    return {
      refusal:
        `${READ_ONLY_VARIABLE} and ${WRITE_ORGS_VARIABLE} are both set: the first has the ` +
        `server write to no org, the second to those it names. Leave one. ${NOT_STARTED}`,
    };
  }
  if (noOrg) return { writeOrgs: { kind: 'none', setBy: 'environment' }, unread: [] };
  if (list === undefined) return { writeOrgs: ANY_ORG, unread: [] };
  const read = orgsOf([list], WRITE_ORGS_VARIABLE);
  return 'refusal' in read
    ? read
    : { writeOrgs: { kind: 'listed', orgs: read.orgs, setBy: 'environment' }, unread: [] };
}

/** Where the orgs a server writes to were set, in the words its refusal and its log say. */
function setByWords(writeOrgs: Exclude<WriteOrgs, { kind: 'any' }>): string {
  if (writeOrgs.kind === 'listed') {
    return writeOrgs.setBy === 'line'
      ? `${WRITE_ORGS_FLAG} on its line`
      : `${WRITE_ORGS_VARIABLE} in its environment`;
  }
  return writeOrgs.setBy === 'line'
    ? `${READ_ONLY_FLAG} on its line`
    : `${READ_ONLY_VARIABLE} in its environment`;
}

/** What the server writes to, in a few words: `to DEV and SB alone`, `to no org`. */
function writesToWords(writeOrgs: Exclude<WriteOrgs, { kind: 'any' }>): string {
  return writeOrgs.kind === 'listed' ? `to ${listed(writeOrgs.orgs)} alone` : 'to no org';
}

/** A tool as its refusal names it: what it writes, and where the person reads that first. */
interface Writing {
  definition: { name: string };
  writes?: string;
  readFirst?: string;
}

/**
 * The server's refusal of a call of `tool` that writes to `org`, before any
 * script runs; nothing for a call the server may run — one that writes to no
 * org (`org` undefined), or to one it may write to, its alias exactly as the
 * list names it, as `confirm` names it.
 */
export function writeRefusalOf(
  writeOrgs: WriteOrgs,
  tool: Writing,
  org: string | undefined,
): { code: string; message: string } | undefined {
  if (org === undefined || writeOrgs.kind === 'any') return undefined;
  if (writeOrgs.kind === 'listed' && writeOrgs.orgs.includes(org)) return undefined;
  const lift =
    writeOrgs.kind === 'listed'
      ? `To write to ${org}, the person using you adds it to ` +
        `${writeOrgs.setBy === 'line' ? WRITE_ORGS_FLAG : WRITE_ORGS_VARIABLE} where their ` +
        'MCP client starts this server, then starts it again.'
      : 'To write to it, the person using you starts this server without ' +
        (writeOrgs.setBy === 'line'
          ? `${READ_ONLY_FLAG}, or with ${WRITE_ORGS_FLAG} ${org}`
          : `${READ_ONLY_VARIABLE}, or with ${WRITE_ORGS_VARIABLE}=${org}`) +
        ', where their MCP client starts it.';
  const first =
    tool.readFirst !== undefined
      ? `${tool.readFirst.charAt(0).toUpperCase()}${tool.readFirst.slice(1)}, and still runs. `
      : '';
  return {
    code:
      writeOrgs.kind === 'listed' ? WRITE_REFUSAL_CODES.notListed : WRITE_REFUSAL_CODES.readOnly,
    message:
      `${tool.definition.name} writes to ${org}: it ${tool.writes ?? 'writes to the org'}. ` +
      `This server writes ${writesToWords(writeOrgs)}, as ${setByWords(writeOrgs)} sets it, ` +
      'and no argument of a call changes that, confirm included. ' +
      first +
      `${lift} Refused: nothing was read or written.`,
  };
}

/** What the model is told of the orgs the server writes to, after the server's instructions. */
export function writeOrgsInstructions(writeOrgs: WriteOrgs): string {
  if (writeOrgs.kind === 'any') return '';
  return (
    ` This server writes ${writesToWords(writeOrgs)}: the person who started it set that, ` +
    'and no argument of a call changes it, confirm included. A call that writes to ' +
    (writeOrgs.kind === 'listed'
      ? `another org is refused (${WRITE_REFUSAL_CODES.notListed})`
      : `an org is refused (${WRITE_REFUSAL_CODES.readOnly})`) +
    ' before anything runs; a dry run, a preview, a plan or a read of any org still runs.'
  );
}

/** The lines the server says on stderr as it starts: what it writes to, and what it left unread. */
export function writeOrgsLog(read: WriteOrgsRead): string[] {
  const { writeOrgs } = read;
  if (writeOrgs.kind === 'any') return [];
  return [
    `sandforge mcp: writes ${writesToWords(writeOrgs)} (${setByWords(writeOrgs)})`,
    ...read.unread.map((name) => `sandforge mcp: ${name} is set and not read: the line decides`),
  ];
}
