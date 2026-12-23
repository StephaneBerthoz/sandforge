/**
 * The orgs the MCP server may write to, as the person who starts it sets them.
 *
 * `confirm` was the only rule the server added to the scripts' own guards, and
 * the model gives it: it stops a slip, not a model turned by a text it read in
 * an org — a validation rule's message, a value a web form left. The scripts
 * refuse a production, and nothing else: a shared UAT or Full sandbox could be
 * seeded, cloned into, rewound or emptied by any call its alias confirmed.
 *
 * The orgs set here are changed by no call: on the server's line, or in its
 * environment, both written where the client starts it. They hold this server
 * alone: an agent with a terminal, or the right to edit the client's files, is
 * held by its client's own permissions. A call that writes
 * to another org is refused before any script runs, whatever `confirm` says;
 * a dry run, a preview, a plan and a read run as before. Set nowhere, the
 * server writes to any org a call confirms, as it always did.
 *
 * A list may name `none` alone, the word a plugin's setting asks for when the
 * person wants no org written to: it is read as read-only. Every setting is
 * read, and the strictest wins: read-only, on the line or in the environment,
 * over any list; a list on the line and one in the
 * environment, the orgs both name. A variable exported in a shell is as much
 * the person's as the line a project's file gives: when the line won,
 * `--write-orgs DEV` wrote to DEV under `SANDFORGE_MCP_READ_ONLY=1`.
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

/** What the server's --help says of the orgs it writes to. */
export const WRITE_ORGS_HELP = `The orgs it writes to, set where the client starts it, changed by no call
(an agent with a terminal is held by its client's own permissions):
  ${WRITE_ORGS_FLAG} <aliases>        the orgs a call may write to, by alias, separated by commas:
                                a call that writes to another is refused (ORG_NOT_ALLOWED) before
                                any script runs, confirm or not
  ${READ_ONLY_FLAG}                   no call writes to any org (READ_ONLY)
  Either way, a dry run, a preview, a plan or a read of any org still runs. The strictest setting
  wins, on the line or in the environment: read-only over any list, and of two lists the orgs both
  name, none when they share none; stderr says what it retained as the server starts. Neither
  given, a call writes to any org its confirm names, a production refused.
`;

/** The codes of its refusals: a write to an org it does not list, a write of a server that writes to none. */
export const WRITE_REFUSAL_CODES = { notListed: 'ORG_NOT_ALLOWED', readOnly: 'READ_ONLY' } as const;

/** The word a list of orgs names for no org at all, alone. */
export const NO_ORG_WORD = 'none';

/**
 * A setting the server reads: a flag of its line, or a variable of its
 * environment; a list that names no org but `none` counts as read-only.
 */
export type WriteSetting =
  | typeof WRITE_ORGS_FLAG
  | typeof READ_ONLY_FLAG
  | typeof WRITE_ORGS_VARIABLE
  | typeof READ_ONLY_VARIABLE
  | `${typeof WRITE_ORGS_FLAG} ${typeof NO_ORG_WORD}`
  | `${typeof WRITE_ORGS_VARIABLE}=${typeof NO_ORG_WORD}`;

/**
 * The orgs a server writes to: any a call confirms; those listed, by the
 * settings that list them; or none, by a read-only setting or by two lists
 * that name no org in common.
 */
export type WriteOrgs =
  | { kind: 'any' }
  | { kind: 'listed'; orgs: readonly string[]; setBy: readonly WriteSetting[] }
  | { kind: 'none'; setBy: readonly WriteSetting[]; why: 'readOnly' | 'noOrgInCommon' };

/** A server started with neither flag nor variable: as every server before them. */
export const ANY_ORG: WriteOrgs = { kind: 'any' };

/** What the server was started with, and the lists of orgs a read-only setting kept it from applying. */
export interface WriteOrgsRead {
  writeOrgs: WriteOrgs;
  overridden: WriteSetting[];
}

const NOT_STARTED = 'The server did not start.';

/** The title of the Claude Code plugin's setting whose answer it gives `--write-orgs`. */
const PLUGIN_WRITE_ORGS_TITLE = 'Orgs the agent may write to';

/** How the plugin's setting reaches the line when its client substituted no answer. */
const PLUGIN_REFERENCE = '${user_config.';

/** Where the person answers the plugin's setting, or starts the server without the plugin. */
const PLUGIN_ANSWER =
  'Give it in /config: the aliases of the sandboxes the agent may write to, separated by ' +
  `commas, or ${NO_ORG_WORD}. A client that does not ask for it adds the server itself: ` +
  `claude mcp add sandforge -- npx -y sandforge mcp ${WRITE_ORGS_FLAG} <aliases>.`;

/** `DEV`, `DEV and SB`, `DEV, SB and UAT`. */
function listed(words: readonly string[]): string {
  return words.length < 2
    ? words.join('')
    : `${words.slice(0, -1).join(', ')} and ${words[words.length - 1] ?? ''}`;
}

/** A setting where it is set: `--write-orgs on its line`, `SANDFORGE_MCP_READ_ONLY in its environment`. */
function settingWords(setting: WriteSetting): string {
  return setting.startsWith('-') ? `${setting} on its line` : `${setting} in its environment`;
}

/** The settings that decided, where each is set, and the verb they take. */
function setByWords(setBy: readonly WriteSetting[]): { words: string; verb: string } {
  return { words: listed(setBy.map(settingWords)), verb: setBy.length > 1 ? 'set' : 'sets' };
}

/** Whether a list names `none` alone, any case. */
function namesNoOrg(list: string): boolean {
  return list.trim().toLowerCase() === NO_ORG_WORD;
}

/** The orgs a list names, each once, in its order: or why it is refused. */
function orgsOf(lists: readonly string[], named: string): { orgs: string[] } | { refusal: string } {
  // A client that started the plugin's server without asking its setting, or before it was answered.
  if (lists.some((list) => list.includes(PLUGIN_REFERENCE))) {
    return {
      refusal:
        `The SandForge plugin's setting "${PLUGIN_WRITE_ORGS_TITLE}" has no answer. ` +
        `${PLUGIN_ANSWER} ${NOT_STARTED}`,
    };
  }
  const orgs: string[] = [];
  for (const word of lists.flatMap((list) => list.split(','))) {
    const org = word.trim();
    if (org === '') continue;
    if (namesNoOrg(org)) {
      return {
        refusal:
          `${named} names ${NO_ORG_WORD} beside other orgs: ${NO_ORG_WORD} alone has the server ` +
          `write to no org, or name the aliases alone. ${NOT_STARTED}`,
      };
    }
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
    // The plugin gives its setting on the line: an answer its client left empty reads so.
    const fromPlugin =
      named === WRITE_ORGS_FLAG
        ? `If the SandForge plugin started the server, its setting "${PLUGIN_WRITE_ORGS_TITLE}" ` +
          `has no answer. ${PLUGIN_ANSWER} Otherwise, name`
        : 'Name';
    return {
      refusal:
        `${named} names no org. ${fromPlugin} the aliases of the orgs the server may write to, ` +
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
 * the script) and from `env`, every setting read and the strictest winning:
 * read-only, on the line or in the environment, over any list, which is then
 * said not applied; a list on each, the orgs both name, and none when they
 * name none in common. A list that names no org is refused rather than read
 * as no list at all, which writes to every org; so are a word that is no
 * alias and a read-only variable read as neither on nor off.
 */
export function writeOrgsOf(
  args: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
): WriteOrgsRead | { refusal: string } {
  const readOnlyEnv = readOnlyOf(env[READ_ONLY_VARIABLE]);
  if (typeof readOnlyEnv !== 'boolean') return readOnlyEnv;
  const lists: Array<{ setBy: WriteSetting; orgs: string[] }> = [];
  const readOnly: WriteSetting[] = [];
  const allLineLists = args.flatMap((arg, i) =>
    arg === WRITE_ORGS_FLAG && i + 1 < args.length ? [args[i + 1] ?? ''] : [],
  );
  const lineLists = allLineLists.filter((list) => !namesNoOrg(list));
  if (lineLists.length < allLineLists.length) readOnly.push(`${WRITE_ORGS_FLAG} ${NO_ORG_WORD}`);
  if (lineLists.length > 0) {
    const read = orgsOf(lineLists, WRITE_ORGS_FLAG);
    if ('refusal' in read) return read;
    lists.push({ setBy: WRITE_ORGS_FLAG, orgs: read.orgs });
  }
  const envList = env[WRITE_ORGS_VARIABLE];
  if (envList !== undefined && namesNoOrg(envList)) {
    readOnly.push(`${WRITE_ORGS_VARIABLE}=${NO_ORG_WORD}`);
  } else if (envList !== undefined) {
    const read = orgsOf([envList], WRITE_ORGS_VARIABLE);
    if ('refusal' in read) return read;
    lists.push({ setBy: WRITE_ORGS_VARIABLE, orgs: read.orgs });
  }
  if (args.includes(READ_ONLY_FLAG)) readOnly.push(READ_ONLY_FLAG);
  if (readOnlyEnv) readOnly.push(READ_ONLY_VARIABLE);
  const listedBy = lists.map((list) => list.setBy);
  if (readOnly.length > 0) {
    return { writeOrgs: { kind: 'none', setBy: readOnly, why: 'readOnly' }, overridden: listedBy };
  }
  const [first] = lists;
  if (first === undefined) return { writeOrgs: ANY_ORG, overridden: [] };
  const orgs = first.orgs.filter((org) => lists.every((list) => list.orgs.includes(org)));
  return {
    writeOrgs:
      orgs.length > 0
        ? { kind: 'listed', orgs, setBy: listedBy }
        : { kind: 'none', setBy: listedBy, why: 'noOrgInCommon' },
    overridden: [],
  };
}

/** What a server held to some orgs, or to none, writes to, and what decided it, as its refusal says it. */
function decidedWords(writeOrgs: Exclude<WriteOrgs, { kind: 'any' }>): string {
  const { words, verb } = setByWords(writeOrgs.setBy);
  if (writeOrgs.kind === 'listed') {
    return (
      `This server writes to ${listed(writeOrgs.orgs)} alone, as ${words} ${verb} it` +
      (writeOrgs.setBy.length > 1 ? ', the orgs both name' : '')
    );
  }
  return writeOrgs.why === 'readOnly'
    ? `This server writes to no org, as ${words} ${verb} it`
    : `This server writes to no org: ${words} name no org in common`;
}

/** What the person changes, where the client starts the server, for a write to `org` to run. */
function liftWords(writeOrgs: Exclude<WriteOrgs, { kind: 'any' }>, org: string): string {
  const named = listed(writeOrgs.setBy);
  if (writeOrgs.kind === 'listed') {
    return (
      `To write to ${org}, the person using you adds it to ${named} where their MCP client ` +
      'starts this server, then starts it again.'
    );
  }
  return writeOrgs.why === 'readOnly'
    ? `To write to ${org}, the person using you takes off ${named} where their MCP client ` +
        `starts this server, then starts it again, ${org} named in ${WRITE_ORGS_FLAG} and ` +
        `${WRITE_ORGS_VARIABLE} where either is given.`
    : `To write to ${org}, the person using you names it in both ${WRITE_ORGS_FLAG} and ` +
        `${WRITE_ORGS_VARIABLE} where their MCP client starts this server, then starts it again.`;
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
  if (org === undefined || writeOrgs.kind === 'any' || mayWriteTo(writeOrgs, org)) return undefined;
  // Where to read first is said as the confirm rule says it, word for word: it
  // often opens on a tool's name, which a capital made one the server does not
  // know ("Env_plan"); and it may be a write's own answer, which no call reads.
  const first = tool.readFirst !== undefined ? `Before it, ${tool.readFirst}. ` : '';
  return {
    code: codeOf(writeOrgs),
    message:
      `${tool.definition.name} writes to ${org}: it ${tool.writes ?? 'writes to the org'}. ` +
      first +
      `${decidedWords(writeOrgs)}, and no argument of a call changes that, confirm included. ` +
      `${STILL_RUNS} ${liftWords(writeOrgs, org)} Refused: nothing was read or written.`,
  };
}

/** What a server held to some orgs, or to none, still runs: true of every such server. */
const STILL_RUNS = 'A dry run, a preview, a plan or a read of any org still runs.';

/** The code of a refusal of a write by a server held to some orgs, or to none. */
function codeOf(writeOrgs: Exclude<WriteOrgs, { kind: 'any' }>): string {
  return writeOrgs.kind === 'listed' ? WRITE_REFUSAL_CODES.notListed : WRITE_REFUSAL_CODES.readOnly;
}

/** Whether the server may write to `org`: its alias exactly as a list names it, as `confirm` names it. */
export function mayWriteTo(writeOrgs: WriteOrgs, org: string): boolean {
  return writeOrgs.kind === 'any' || (writeOrgs.kind === 'listed' && writeOrgs.orgs.includes(org));
}

/**
 * In place of an answer's line that offers a write to `org` — the clone_org
 * call that writes a plan, the call that replays a checkpoint its dry run
 * counted —, the line that says the server refuses that write, and what the
 * person changes; nothing when the server may write there. A dry run of a
 * target the server may not write to reads it, and its answer offered a call
 * the server then refused.
 */
export function barredOfferOf(writeOrgs: WriteOrgs, org: string): string | undefined {
  if (writeOrgs.kind === 'any' || mayWriteTo(writeOrgs, org)) return undefined;
  return (
    `${decidedWords(writeOrgs)}, so a write to ${org} is refused (${codeOf(writeOrgs)}), ` +
    `confirm or not. ${liftWords(writeOrgs, org)}`
  );
}

/** What the model is told of the orgs the server writes to, after the server's instructions. */
export function writeOrgsInstructions(writeOrgs: WriteOrgs): string {
  if (writeOrgs.kind === 'any') return '';
  return (
    ` This server writes ${writeOrgs.kind === 'listed' ? `to ${listed(writeOrgs.orgs)} alone` : 'to no org'}: ` +
    'the person who started it set that, and no argument of a call changes it, confirm ' +
    'included. A call that writes to ' +
    (writeOrgs.kind === 'listed'
      ? `another org is refused (${WRITE_REFUSAL_CODES.notListed})`
      : `an org is refused (${WRITE_REFUSAL_CODES.readOnly})`) +
    ' before anything runs; a dry run, a preview, a plan or a read of any org still runs.'
  );
}

/**
 * The lines the server says on stderr as it starts: what it writes to and
 * which settings decided it, and each list a read-only setting kept it from
 * applying. Nothing on stdout, which is the protocol's.
 */
export function writeOrgsLog(read: WriteOrgsRead): string[] {
  const { writeOrgs } = read;
  if (writeOrgs.kind === 'any') return [];
  const words = listed(writeOrgs.setBy.map(settingWords));
  const decided =
    writeOrgs.kind === 'listed'
      ? `writes to ${listed(writeOrgs.orgs)} alone (${words}` +
        `${writeOrgs.setBy.length > 1 ? ', the orgs both name' : ''})`
      : writeOrgs.why === 'readOnly'
        ? `writes to no org (${words})`
        : `writes to no org: ${words} name no org in common`;
  return [
    `sandforge mcp: ${decided}`,
    ...read.overridden.map(
      (setting) =>
        `sandforge mcp: ${settingWords(setting)} is not applied: read-only wins over any list of orgs`,
    ),
  ];
}
