/**
 * Two tools of the MCP server that tell an agent where it stands before it
 * calls any other: the orgs it may name (`orgs`), and what SandForge left in
 * one of them, each run with the call that takes it back (`runs_left`).
 *
 * None of the tools listed the orgs or the runs. The instructions sent the
 * model to `sf alias list`, which a client with no shell cannot run, and
 * `run_remove` takes a file or a run id that a new session never saw: the
 * run a session before it wrote could be taken back from a terminal alone,
 * by whoever remembered where its file was.
 *
 * `orgs` reads the CLI's own list, `sf org list --json`, through files of a
 * folder of its own that it removes whatever happens (`sfOutputFiles.ts`):
 * that list holds every org of the CLI, with its token on a CLI older than
 * 2.150, and nothing of it is relayed but the alias of each org and what the
 * CLI's files say it is. No username, no instance URL, no Organization Id. It
 * runs with `--skip-connection-status`: no org is called to list the orgs,
 * production and client orgs included; the CLI still asks the Dev Hub of a
 * scratch org whether it lives.
 *
 * `runs_left` runs `sandforge audit --org <org> --left --json`, the
 * inventory the command line and Reports read, and reads the line that takes
 * each run back as the calls of this server that do the same: `run_remove`
 * with `preview: true` first, then with `confirm`.
 * A write the server may not make (`--write-orgs`, `--read-only`) is never
 * offered: the line that says why stands in its place.
 */

import { spawn, execFile, type ChildProcess } from 'node:child_process';
import { open } from 'node:fs/promises';
import { z } from 'zod';
import {
  SF_CLI_INSTALL_URL,
  SF_CLI_MISSING_MESSAGE,
  isDeveloperEdition,
  type InventoryRunState,
} from '@sandforge/shared';
import { sfDocumentOf } from '../src/core/connection/sfDocument.js';
import { readOutputFiles, type OutputFilePaths } from '../src/core/connection/sfOutputFiles.js';
import { sfChildEnv, withoutPersonalDetails } from '../src/core/connection/sfEnvironment.js';
import { SANDBOX_HOST_WORDS, signInLine } from '../src/core/connection/signInLine.js';
import { stopProcessTree } from '../src/core/connection/stopProcessTree.js';
import { loadsElsewhereWords } from '../src/modules/audit/loadsElsewhere.js';
import {
  leavesSome,
  NOTHING_DELETED_IN_PRODUCTION,
  runningApartWords,
} from '../src/modules/audit/orgInventory.js';
import { SF_ALIAS_RE } from './commandLine.js';
import { DONE_EXIT, FAILED_EXIT, PARTIAL_EXIT } from './exitCodes.js';
import { commandOf, typedWord } from './invocation.js';
import { SF_MISSING } from './jsonFailure.js';
import { answered, type ToolResult } from './mcpAnswerDigest.js';
import { HOLD_SECONDS_DEFAULT } from './mcpRuns.js';
import {
  WRITE_REFUSAL_CODES,
  barredOfferOf,
  mayWriteTo,
  writeOrgsInstructions,
  type WriteOrgs,
} from './mcpWriteOrgs.js';
import { doctorSentence, sfIsMissing } from './sfFailure.js';
import { cloneCallWords, isCloneCall } from './cloneOpenCall.js';
import { isLoadCallAlone, loadCallAloneWords } from './loadCallAlone.js';

// ─── orgs ────────────────────────────────────────────────────────────────────

/** The words after `sf` that list the orgs: no org is called for its status. */
export const SF_ORG_LIST_ARGS: readonly string[] = [
  'org',
  'list',
  '--json',
  '--skip-connection-status',
];

/** The line `orgs` reads, as its answer names it. */
const ORG_LIST_LINE = `sf ${SF_ORG_LIST_ARGS.join(' ')}`;

/**
 * How long the list may take: a CLI start, its files read, and a query of
 * the Dev Hub of each scratch org. `sf --version` alone took 13 s on a managed
 * laptop. No longer than a call holds its script: a client cancels a call
 * after a minute, and a refusal given past it reaches no one.
 */
export const ORG_LIST_TIMEOUT_MS = HOLD_SECONDS_DEFAULT * 1000;

/** The code of a list the CLI could not give, said with what it said. */
export const ORGS_UNREAD = 'ORGS_UNREAD';

/** How a run of `sf org list` ended. */
export type OrgListEnd =
  | { exitCode: number }
  /** No `sf` on the PATH, as `sfIsMissing` reads it: Node says ENOENT, cmd.exe says it knows none. */
  | { missing: true }
  | { timedOutAfterMs: number }
  /** The server stopped as it ran: sf is stopped with it, or never started. */
  | { stopped: true }
  /** It could not be started, nor its files made: the first line of why. */
  | { error: string };

/** What a run of `sf org list` wrote to its two files, and how it ended. */
export interface OrgListRun {
  stdout: string;
  stderr: string;
  ended: OrgListEnd;
}

/**
 * Runs `sf org list` for `orgs`: the CLI's unless a test gives its own. It
 * stops sf once `stopping` is aborted: a server that closes waits for no sf.
 */
export type OrgListReader = (stopping?: AbortSignal) => Promise<OrgListRun>;

/** What runs `sf org list` sees and how long it may take; each defaults to this process's own. */
export interface OrgListOptions {
  /** The words after `sf`, constant ones alone; those of the list unless given. */
  args?: readonly string[];
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  timeoutMs?: number;
}

/** Stop a run that took too long, the CLI's Node process with the shell that started it on Windows. */
function stopRun(child: ChildProcess, platform: NodeJS.Platform): void {
  if (platform === 'win32' && child.pid !== undefined) {
    stopProcessTree(child.pid, execFile);
    return;
  }
  child.kill('SIGTERM');
}

/**
 * Run `sf org list` with its stdout and stderr sent to the two files, which
 * the CLI writes itself: nothing it prints goes through a pipe of this
 * process. On Windows `sf` is `sf.cmd`, which only a shell starts: its line
 * holds constant words alone.
 */
async function listInto(
  paths: OutputFilePaths,
  options: Required<OrgListOptions>,
  stopping: AbortSignal | undefined,
): Promise<OrgListEnd> {
  if (stopping?.aborted) return { stopped: true };
  const out = await open(paths.stdout, 'w', 0o600);
  try {
    const err = await open(paths.stderr, 'w', 0o600);
    try {
      return await new Promise<OrgListEnd>((resolve) => {
        let settled = false;
        const settle = (end: OrgListEnd): void => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          stopping?.removeEventListener('abort', stop);
          resolve(end);
        };
        const child = spawn('sf', [...options.args], {
          stdio: ['ignore', out.fd, err.fd],
          env: options.env,
          shell: options.platform === 'win32',
          windowsHide: true,
        });
        const timer = setTimeout(() => {
          settle({ timedOutAfterMs: options.timeoutMs });
          stopRun(child, options.platform);
        }, options.timeoutMs);
        const stop = (): void => {
          settle({ stopped: true });
          stopRun(child, options.platform);
        };
        stopping?.addEventListener('abort', stop, { once: true });
        child.once('error', (error: NodeJS.ErrnoException) => {
          settle(
            sfIsMissing(error, options.platform)
              ? { missing: true }
              : { error: error.message.split('\n')[0] ?? '' },
          );
        });
        child.once('close', (code) => {
          settle({ exitCode: code ?? FAILED_EXIT });
        });
      });
    } finally {
      await err.close();
    }
  } finally {
    await out.close();
  }
}

/**
 * The reader `orgs` runs: `sf org list --json --skip-connection-status`, sent
 * to two files of a folder of its own in the temp folder, read, and the
 * folder removed whatever happens.
 */
export function sfOrgListReader(options: OrgListOptions = {}): OrgListReader {
  const settled: Required<OrgListOptions> = {
    args: options.args ?? SF_ORG_LIST_ARGS,
    env: options.env ?? sfChildEnv(),
    platform: options.platform ?? process.platform,
    timeoutMs: options.timeoutMs ?? ORG_LIST_TIMEOUT_MS,
  };
  return async (stopping) => {
    let ended: OrgListEnd = { error: 'it was not started' };
    try {
      const files = await readOutputFiles(async (paths) => {
        ended = await listInto(paths, settled, stopping);
      });
      if (files.failure !== undefined) {
        ended = {
          error: files.failure instanceof Error ? files.failure.message : String(files.failure),
        };
      }
      // cmd.exe, which starts sf.cmd, says on stderr it knows no sf, its
      // exit code not always 9009: read as the other commands read it.
      if (
        'exitCode' in ended &&
        sfIsMissing({ status: ended.exitCode, stderr: files.stderr }, settled.platform)
      ) {
        ended = { missing: true };
      }
      return { stdout: files.stdout, stderr: files.stderr, ended };
    } catch (err: unknown) {
      // The folder could not be made: nothing ran.
      return {
        stdout: '',
        stderr: '',
        ended: { error: err instanceof Error ? err.message : String(err) },
      };
    }
  };
}

/** What an org is, as the CLI's files say it: the words a guard reads it by. */
export type OrgKind = 'scratch' | 'sandbox' | 'developerEdition' | 'production' | 'unknown';

/**
 * Whether SandForge writes to an org: `yes`, a call that writes there runs
 * once confirmed; `no`, it is refused; `ifNotProduction`, the CLI's files do
 * not say what it is, and the script that writes reads its Organization
 * record first.
 */
export type OrgWrites = 'yes' | 'no' | 'ifNotProduction';

/**
 * An org as `orgs` answers it: never its username, its URL or its Id. What
 * the person changes for a write to an org the setting leaves out is said
 * once for all of them, beside the list (`barred`): said for each org, it
 * took a list of twenty aliases past what an answer gives whole.
 */
export interface OrgListed {
  alias: string;
  kind: OrgKind;
  writes: OrgWrites;
  /** Why, in a few words: what holds of every org of its verdict is said once, after the list. */
  why: string;
  /** Whether this server's setting lets a call write there (`--write-orgs`, `--read-only`). */
  allowed: boolean;
}

/** One entry of the CLI's list, as far as `orgs` reads it. */
const entrySchema = z
  .object({
    alias: z.string().nullish(),
    username: z.string().nullish(),
    isSandbox: z.boolean().nullish(),
    isScratch: z.boolean().nullish(),
    orgEdition: z.string().nullish(),
    devHubUsername: z.string().nullish(),
  })
  .loose();

/** The document `sf org list --json` prints, on success and on failure alike. */
const listSchema = z
  .object({
    status: z.number().optional(),
    name: z.string().optional(),
    message: z.string().optional(),
    result: z
      .object({
        scratchOrgs: z.array(z.unknown()).optional(),
        nonScratchOrgs: z.array(z.unknown()).optional(),
        sandboxes: z.array(z.unknown()).optional(),
        other: z.array(z.unknown()).optional(),
        devHubs: z.array(z.unknown()).optional(),
      })
      .loose()
      .optional(),
  })
  .loose();

/** The list `sf` printed, read as every other answer of its is ({@link sfDocumentOf}). */
export function documentOf(stdout: string): z.infer<typeof listSchema> | undefined {
  const parsed = listSchema.safeParse(sfDocumentOf(stdout));
  return parsed.success ? parsed.data : undefined;
}

/** What an entry is, by the fields the CLI keeps of it as it signs in (`isSandbox`, `orgEdition`). */
function kindOf(entry: z.infer<typeof entrySchema>, scratchBucket: boolean): OrgKind {
  if (scratchBucket || entry.isScratch === true || Boolean(entry.devHubUsername)) return 'scratch';
  if (entry.isSandbox === true) return 'sandbox';
  if (entry.isSandbox !== false || typeof entry.orgEdition !== 'string') return 'unknown';
  if (isDeveloperEdition(entry.orgEdition)) return 'developerEdition';
  return entry.orgEdition.trim() === '' ? 'unknown' : 'production';
}

/** An org as the CLI's list reads, before what SandForge does with it. */
interface CliOrg {
  alias: string;
  kind: OrgKind;
}

/**
 * The orgs of the CLI's list that an agent can name, each once, by alias;
 * and how many it cannot: no alias, an alias that is its username or holds
 * an `@` (a username is never said), one no tool takes (`SF_ALIAS_RE`), an
 * entry that does not read. The buckets `sandboxes`, `other` and `devHubs`
 * repeat entries of `nonScratchOrgs`: each user is counted once.
 */
export function cliOrgsOf(document: z.infer<typeof listSchema>): {
  orgs: CliOrg[];
  notListed: number;
} {
  const result = document.result ?? {};
  const seen = new Set<string>();
  const orgs = new Map<string, CliOrg>();
  let notListed = 0;
  const buckets: Array<[unknown[] | undefined, boolean]> = [
    [result.scratchOrgs, true],
    [result.nonScratchOrgs, false],
    [result.sandboxes, false],
    [result.other, false],
    [result.devHubs, false],
  ];
  for (const [bucket, scratch] of buckets) {
    for (const raw of bucket ?? []) {
      const parsed = entrySchema.safeParse(raw);
      if (!parsed.success) {
        notListed++;
        continue;
      }
      const entry = parsed.data;
      const key = entry.username ?? entry.alias ?? undefined;
      if (key !== undefined && key !== null) {
        if (seen.has(key)) continue;
        seen.add(key);
      }
      const alias = entry.alias ?? '';
      if (
        alias === '' ||
        alias === entry.username ||
        alias.includes('@') ||
        !SF_ALIAS_RE.test(alias) ||
        orgs.has(alias)
      ) {
        notListed++;
        continue;
      }
      orgs.set(alias, { alias, kind: kindOf(entry, scratch) });
    }
  }
  return {
    orgs: [...orgs.values()].sort((a, b) => a.alias.localeCompare(b.alias)),
    notListed,
  };
}

/** What each kind is called in a sentence. */
const KIND_WORDS: Readonly<Record<OrgKind, string>> = {
  scratch: 'a scratch org',
  sandbox: 'a sandbox',
  developerEdition: 'a Developer Edition org',
  production: 'a production org',
  unknown: "an org the CLI's files do not type",
};

/** An org of the list, and whether SandForge writes to it, by its kind and this server's setting. */
export function orgListed(org: CliOrg, writeOrgs: WriteOrgs): OrgListed {
  const allowed = mayWriteTo(writeOrgs, org.alias);
  const base = { alias: org.alias, kind: org.kind, allowed };
  if (org.kind === 'production') {
    // The codes differ by script (PRODUCTION_TARGET, the checkpoints' and the
    // emptying's PRODUCTION), and some refuse even a read: none is named here.
    return {
      ...base,
      writes: 'no',
      why: `${KIND_WORDS.production}, which every tool that writes refuses`,
    };
  }
  if (writeOrgs.kind !== 'any' && !allowed) {
    const code =
      writeOrgs.kind === 'listed' ? WRITE_REFUSAL_CODES.notListed : WRITE_REFUSAL_CODES.readOnly;
    return {
      ...base,
      writes: 'no',
      why: `${KIND_WORDS[org.kind]}, which this server does not write to (${code})`,
    };
  }
  if (org.kind === 'unknown') {
    return {
      ...base,
      writes: 'ifNotProduction',
      why: `${KIND_WORDS.unknown}: a tool that writes reads its Organization record first`,
    };
  }
  return {
    ...base,
    writes: 'yes',
    why: `${KIND_WORDS[org.kind]}: a tool that writes there takes confirm "${org.alias}"`,
  };
}

/** What holds of every org of a verdict, said once after the list where an org has it. */
const VERDICT_WORDS = {
  yes:
    'A tool that writes takes confirm, the alias of its org exactly, given once the person ' +
    'using you has agreed, after a dry run, a preview or a plan.',
  production:
    'A production org is refused by every tool that writes once it has read its Organization ' +
    'record, and nothing lifts that; a clone may read it as its source.',
  unknown:
    "An org the CLI's files do not type was signed in to by an older CLI: a tool that writes " +
    'reads its Organization record first, and writes only to a sandbox, a scratch org or a ' +
    'Developer Edition org, refusing any other and one that will not say what it is.',
} as const;

/**
 * sf reads each scratch org in its Dev Hub, even with `--skip-connection-status`:
 * a Dev Hub that does not answer gives none, and sf drops every scratch org of
 * it with a warning in its own log alone; without `--all`, it drops those that
 * are not active.
 */
const SCRATCH_WORDS = 'A scratch org is listed only if its Dev Hub answered and said it is active';

/** Whether SandForge writes to an org, in the words of its line. */
const WRITES_WORDS: Readonly<Record<OrgWrites, string>> = {
  yes: 'writes to it',
  no: 'writes nothing to it',
  ifNotProduction: 'writes to it only if it is no production org',
};

/** A call refused before anything was read, as the server's own refusals are shaped. */
function refusedAnswer(code: string, message: string): ToolResult {
  return answered([message], { refusal: { code, message } }, true);
}

/** Why the CLI's list could not be read, said with the CLI's own words, no username nor home folder in them. */
function unreadAnswer(
  run: OrgListRun,
  document: z.infer<typeof listSchema> | undefined,
): ToolResult {
  const { ended } = run;
  if ('missing' in ended) {
    return refusedAnswer(
      SF_MISSING,
      `${SF_CLI_MISSING_MESSAGE} SandForge reaches each org through the Salesforce CLI: the ` +
        'person using you installs it with "npm install -g @salesforce/cli" ' +
        `(${SF_CLI_INSTALL_URL}) and signs in to an org with ` +
        `"${signInLine('<alias>')}", ${SANDBOX_HOST_WORDS}. ${doctorSentence()} Nothing was read.`,
    );
  }
  const said = (text: string | undefined): string | undefined => {
    const line = text
      ?.split(/\r?\n/)
      .map((each) => each.trim())
      .find((each) => each !== '');
    return line === undefined ? undefined : withoutPersonalDetails(line).slice(0, 200);
  };
  let why: string;
  if ('timedOutAfterMs' in ended) {
    why = `did not finish within ${Math.round(ended.timedOutAfterMs / 1000)} s`;
  } else if ('stopped' in ended) {
    why = 'was stopped as this server stopped';
  } else if ('error' in ended) {
    why = `could not be run (${said(ended.error) ?? 'no reason given'})`;
  } else {
    // What sf said of its failure: its error's name and message, or the first
    // line it wrote on stderr when it printed no document.
    const cli = [document?.name, said(document?.message)].filter((word) => word !== undefined);
    const stderr = document === undefined ? said(run.stderr) : undefined;
    why =
      `ended with exit ${ended.exitCode}` +
      (cli.length > 0
        ? `: ${cli.join(', ')}`
        : stderr !== undefined
          ? `: ${stderr}`
          : document === undefined
            ? ', with no JSON document'
            : '');
  }
  return refusedAnswer(
    ORGS_UNREAD,
    `${ORG_LIST_LINE} ${why}. The person using you runs it in a terminal to see why; each ` +
      'tool still takes an org by its alias. Nothing was read.',
  );
}

/** What `orgs` answers: the orgs of the CLI, what each is, and whether SandForge writes there. */
export async function orgsAnswer(
  read: OrgListReader,
  writeOrgs: WriteOrgs,
  stopping?: AbortSignal,
): Promise<ToolResult> {
  let run: OrgListRun;
  try {
    run = await read(stopping);
  } catch (err: unknown) {
    run = {
      stdout: '',
      stderr: '',
      ended: { error: err instanceof Error ? err.message : String(err) },
    };
  }
  const document = documentOf(run.stdout);
  // A CLI that holds no authorization at all says so as an error.
  const none = document?.name === 'noOrgsFound';
  const listed =
    'exitCode' in run.ended &&
    document !== undefined &&
    (none || (run.ended.exitCode === DONE_EXIT && document.result !== undefined));
  if (!listed) return unreadAnswer(run, document);
  const { orgs: cli, notListed } = none ? { orgs: [], notListed: 0 } : cliOrgsOf(document);
  const orgs = cli.map((org) => orgListed(org, writeOrgs));
  const aliases = new Set(orgs.map((org) => org.alias));
  const absent =
    writeOrgs.kind === 'listed'
      ? writeOrgs.orgs.filter((org) => !aliases.has(org) && !org.includes('@'))
      : [];
  const has = (test: (org: OrgListed) => boolean): boolean => orgs.some(test);
  // Said once for every org the setting leaves out, `<alias>` standing for each.
  const barred = has((org) => !org.allowed) ? barredOfferOf(writeOrgs, '<alias>') : undefined;
  const lines = [
    `The orgs the Salesforce CLI holds, by alias, as ${ORG_LIST_LINE} reads them from its own ` +
      'files: no org was called for them but the Dev Hub of each scratch org, so a session an ' +
      `org has refused since shows only once a tool reads it. ${SCRATCH_WORDS}: one whose Dev ` +
      'Hub is out of reach, or refuses its session, is missing here, counted nowhere.',
    ...(orgs.length === 0
      ? [
          'The CLI holds no org a tool can name. The person using you signs one in with ' +
            `"${signInLine('<alias>')}", ${SANDBOX_HOST_WORDS}.`,
        ]
      : orgs.map((org) => `  ${org.alias}: SandForge ${WRITES_WORDS[org.writes]} — ${org.why}.`)),
    ...(has((org) => org.writes === 'yes') ? [VERDICT_WORDS.yes] : []),
    ...(has((org) => org.kind === 'production') ? [VERDICT_WORDS.production] : []),
    ...(has((org) => org.kind === 'unknown') ? [VERDICT_WORDS.unknown] : []),
    ...(notListed > 0
      ? [
          `${notListed} more org(s) of the CLI have no alias a tool takes, and are not listed: ` +
            'no username is said here. The person using you names one with "sf alias set ' +
            '<alias>=<username>", an alias of letters, digits, _ . + and -.',
        ]
      : []),
    ...(writeOrgs.kind === 'any'
      ? [
          'This server writes to any of them a call confirms, a production org refused by ' +
            'every tool that writes.',
        ]
      : [writeOrgsInstructions(writeOrgs).trim()]),
    ...(barred !== undefined ? [barred] : []),
    ...(absent.length > 0
      ? [
          `${absent.join(', ')}, which this server may write to, ${absent.length > 1 ? 'are' : 'is'} ` +
            'not among the aliases above. sf lists each org by the alias it was given last: an ' +
            'older alias of an org listed above still names that org, and a call to it runs.',
        ]
      : []),
  ];
  return answered(
    lines,
    {
      orgs,
      notListed,
      ...(barred !== undefined ? { barred } : {}),
      ...(absent.length > 0 ? { writeOrgsNotHeld: absent } : {}),
      read: ORG_LIST_LINE,
    },
    false,
  );
}

/** What a call of `orgs` answers, from what the server gives a tool: sf stops as the server stops. */
export function orgsCall(context: {
  listOrgs: OrgListReader;
  writeOrgs: WriteOrgs;
  stopping: AbortSignal;
}): Promise<ToolResult> {
  return orgsAnswer(context.listOrgs, context.writeOrgs, context.stopping);
}

/** How `tools/list` describes `orgs`. */
export const ORGS_TOOL = {
  title: 'List the orgs',
  description:
    'The orgs the Salesforce CLI holds, by alias, as every other tool takes them: what each is ' +
    '(scratch, sandbox, developerEdition, production, unknown) and whether SandForge writes to ' +
    'it (writes: yes, no, ifNotProduction), with why — a production org never, nor an org the ' +
    'server is started without (--write-orgs, --read-only: allowed says which). No username, ' +
    "no URL, no Id. Read from the CLI's own files: no org is called, but a scratch org's Dev " +
    `Hub. ${SCRATCH_WORDS}. Writes nothing.`,
  args: z.strictObject({}),
};

// ─── runs_left ───────────────────────────────────────────────────────────────

/** The Organization Id of an org, which `audit --org` takes and no removal runs against. */
const ORGANIZATION_ID = /^00D[A-Za-z0-9]{12}(?:[A-Za-z0-9]{3})?$/;

/** How `tools/list` describes `runs_left`. */
export const RUNS_LEFT_TOOL = {
  title: 'What SandForge left in an org',
  description:
    'What SandForge left in org, as this machine keeps it: each run of Seed, Forge, Sync, ' +
    'Autopilot, Frozen, sandforge users, a checkpoint replay, an environment or a mute that left ' +
    'something there, as sandforge audit --left --json says it, with the call that deletes or ' +
    'gives back what it left (takeBack): run_remove, or checkpoint_replay_remove, preview: true ' +
    'first, then confirm; or the line a terminal does it by; in a production org, where nothing of ' +
    "SandForge deletes, that it stays there. Reads this machine, asks sf for the org's id, and the " +
    'org, at most, whether it is a production one; reads no record, writes nothing.',
  args: z.strictObject({
    org: z
      .string()
      .regex(SF_ALIAS_RE, 'an sf CLI alias, or the username it stands for, not starting with "-"')
      .refine((org) => !ORGANIZATION_ID.test(org), {
        message:
          'an Organization Id names no session a removal could run in: name the org by its sf ' +
          'CLI alias, as orgs lists them',
      })
      .describe('The org, by its sf CLI alias, as orgs lists them.'),
  }),
};

/** The line `runs_left` runs, after the script. */
export function runsLeftArgs(org: string): string[] {
  return ['--org', org, '--left', '--json'];
}

/**
 * A word of a line, read back as `typedWord` (`invocation.ts`) wrote it for `platform`,
 * and what follows it: bare up to the next space; in single quotes on POSIX,
 * each `'\''` a quote; in double quotes on Windows, read as the C runtime
 * reads them, each `""` a quote and the backslashes before a quote halved.
 */
export function readTypedWord(
  text: string,
  platform: NodeJS.Platform = process.platform,
): { word: string; rest: string } | undefined {
  if (text === '') return undefined;
  if (platform !== 'win32' && text.startsWith("'")) {
    let word = '';
    let at = 1;
    for (;;) {
      const close = text.indexOf("'", at);
      if (close === -1) return undefined;
      word += text.slice(at, close);
      if (text.startsWith("\\''", close + 1)) {
        word += "'";
        at = close + 4;
        continue;
      }
      return { word, rest: text.slice(close + 1) };
    }
  }
  if (platform === 'win32' && text.startsWith('"')) {
    let word = '';
    let at = 1;
    while (at < text.length) {
      let slashes = 0;
      while (text[at + slashes] === '\\') slashes++;
      if (text[at + slashes] !== '"') {
        word += text.slice(at, at + slashes + 1);
        at += slashes + 1;
        continue;
      }
      word += '\\'.repeat(Math.floor(slashes / 2));
      at += slashes;
      if (text[at + 1] === '"') {
        word += '"';
        at += 2;
        continue;
      }
      return { word, rest: text.slice(at + 1) };
    }
    return undefined;
  }
  const space = text.indexOf(' ');
  return space === -1
    ? { word: text, rest: '' }
    : { word: text.slice(0, space), rest: text.slice(space) };
}

/**
 * The removal a take-back line names: the file after `--remove`, the org
 * after `--target`, the folder after `--store` — the saved configuration of
 * a Sync run —, and the switches after them. Undefined for any other line,
 * or one that does not read back whole. Read with switches alone, a line
 * that named a store was read as no removal, and its run as one no tool of
 * this server takes back.
 */
export function removalOfLine(
  line: string,
  platform: NodeJS.Platform = process.platform,
): { run: string; target: string; switches: string[]; store?: string } | undefined {
  const at = line.indexOf(' --remove ');
  if (at === -1) return undefined;
  const run = readTypedWord(line.slice(at + ' --remove '.length), platform);
  if (!run?.rest.startsWith(' --target ')) return undefined;
  const target = readTypedWord(run.rest.slice(' --target '.length), platform);
  if (!target) return undefined;
  const switches: string[] = [];
  let store: string | undefined;
  let rest = target.rest;
  for (;;) {
    const next = rest.replace(/^ +/, '');
    if (next === '') break;
    // A word not set apart from the one before it by a space.
    if (next === rest) return undefined;
    if (next.startsWith('--store ') && store === undefined) {
      const folder = readTypedWord(next.slice('--store '.length), platform);
      if (!folder) return undefined;
      store = folder.word;
      rest = folder.rest;
      continue;
    }
    const space = next.indexOf(' ');
    const word = space === -1 ? next : next.slice(0, space);
    if (!/^--[a-z-]+$/.test(word)) return undefined;
    switches.push(word);
    rest = space === -1 ? '' : next.slice(space);
  }
  return {
    run: run.word,
    target: target.word,
    switches,
    ...(store !== undefined ? { store } : {}),
  };
}

/** A call of a tool of this server, as `tools/call` takes it. */
export interface CallOffer {
  name: 'run_remove' | 'checkpoint_replay_remove';
  arguments: Record<string, unknown>;
}

/** How one run of the inventory is taken back, as `runs_left` offers it. */
export interface RunTakeBack {
  runId: string;
  module: string;
  /** The call that says what its removal would take, deleting nothing: a Seed or a Forge run, a replay. */
  preview?: CallOffer;
  /** The call that takes it back, once the person using you agrees; never one this server refuses. */
  remove?: CallOffer;
  /** In place of the call this server refuses: why, and what the person changes. */
  barred?: string;
  /** The line a terminal takes it back by, where no call of this server does. */
  line?: string;
  /** The page of the VS Code panel that takes back a run of the panel. */
  panel?: string;
  /**
   * Why nothing takes it back now, as the audit says it: `running`,
   * `beforeRefresh`, `nextMute`, `production`; `line` beside the last lists
   * what a call cut short may have left, deleting nothing.
   */
  none?: string;
}

/** A row of `audit --left --json`, as far as `runs_left` reads it. */
const leftRowSchema = z
  .object({
    kind: z.string(),
    module: z.string(),
    surface: z.string().optional(),
    runId: z.string(),
    startedAt: z.string().optional(),
    endedAt: z.string().optional(),
    state: z.string(),
    objects: z.array(z.object({ objectApiName: z.string(), left: z.number() }).loose()),
    restoreLeft: z.number().optional(),
    undeleteLeft: z.number().optional(),
    relationsLeft: z.number().optional(),
    inFlightCall: z
      .object({
        objectApiName: z.string(),
        rows: z.number(),
        at: z.string(),
        broke: z.literal(true).optional(),
        journal: z.string().optional(),
      })
      .loose()
      .optional(),
    jobsUnanswered: z
      .array(
        z
          .object({ job: z.string(), objectApiName: z.string(), rows: z.number(), at: z.string() })
          .loose(),
      )
      .optional(),
    leftUncounted: z.array(z.string()).optional(),
    configurationUntold: z.boolean().optional(),
    replayStore: z.string().optional(),
    settle: z.object({ line: z.string() }).loose().optional(),
    runs: z.array(z.unknown()).optional(),
    takeBack: z
      .object({
        line: z.string().optional(),
        panel: z.string().optional(),
        none: z.string().optional(),
      })
      .loose(),
  })
  .loose();

/** What `audit --left --json` answers, as far as `runs_left` reads it. */
const leftAnswerSchema = z
  .object({
    tool: z.literal('sandforge-audit'),
    mode: z.literal('left'),
    rows: z.array(z.unknown()),
    notTracked: z.array(z.object({ module: z.string(), hint: z.string() }).loose()).optional(),
    unread: z
      .array(
        z
          .object({
            store: z.string(),
            reason: z.string(),
            loads: z.object({ folders: z.number(), lastAt: z.string() }).optional(),
          })
          .loose(),
      )
      .optional(),
    panelRead: z.boolean().optional(),
    organizationIdKnown: z.boolean().optional(),
  })
  .loose();

type LeftRow = z.infer<typeof leftRowSchema>;

/**
 * The modules whose take-back line a call of `run_remove` takes, each by the
 * `module` that call is given: an Autopilot run's file is a Sync run's.
 */
const REMOVED_BY_RUN_REMOVE: ReadonlyMap<string, 'seed' | 'forge' | 'sync'> = new Map([
  ['seed', 'seed'],
  ['forge', 'forge'],
  ['sync', 'sync'],
  ['autopilot', 'sync'],
]);

/** What a row's state says, as `audit --left` says it. */
const STATE_WORDS: Readonly<Record<string, string>> = {
  ended: 'ended',
  unfinished: 'stopped as it wrote',
  running: 'running now: nothing of it is deleted while it runs',
  beforeRefresh: 'written before the refresh of the sandbox, which deleted its records',
};

/** A date to the minute, in UTC, as the audit prints it. */
function minute(at: string | undefined): string {
  return at !== undefined ? `${at.slice(0, 16).replace('T', ' ')} UTC` : '-';
}

/**
 * A one-line account of what a row left: its records, and of a Sync run the
 * values it wrote over and the records it deleted that no removal gave back,
 * of a clone the relations that hold what it filled, in the audit's words. A
 * run that left those alone said nothing left.
 */
function rowWords(row: LeftRow): string {
  const objects = row.objects.map((object) => `${object.objectApiName} ${object.left}`);
  const left = [
    ...(objects.length > 0 ? [`left ${objects.join(', ')}`] : []),
    ...(row.restoreLeft ? [`written over, values not given back: ${row.restoreLeft}`] : []),
    ...(row.undeleteLeft
      ? [`deleted, not brought back from the recycle bin: ${row.undeleteLeft}`]
      : []),
    ...(row.relationsLeft
      ? [
          `relations of contacts it did not make, still holding what it filled: ${row.relationsLeft}`,
        ]
      : []),
    // What it may have left that no file names, as the audit says it.
    ...(row.jobsUnanswered ?? []).map(
      (job) =>
        `Bulk API job ${job.job} of ${job.rows} ${job.objectApiName} row(s), ${minute(job.at)}, ` +
        `not read back${row.takeBack.none === 'production' ? '' : ': its removal reads it back by its id first'}`,
    ),
    ...(row.leftUncounted?.length ? [`left, count unknown: ${row.leftUncounted.join(', ')}`] : []),
  ];
  return (
    `${row.module} ${row.runId}${row.surface !== undefined ? ` (${row.surface})` : ''}, ` +
    `${minute(row.startedAt)}, ${STATE_WORDS[row.state] ?? row.state}` +
    (left.length > 0 ? `: ${left.join('; ')}` : '')
  );
}

/**
 * Whether a row leaves something in the org, as the audit counts it and its
 * exit code says it (`leavesSome`): a run that ended or stopped, whatever it
 * left — records, a cut call, values written over —, not one running now nor
 * one of the org before its refresh. Its state is the audit's own word.
 */
function rowLeavesSome(row: LeftRow): boolean {
  return leavesSome({ state: row.state as InventoryRunState });
}

/** A run's run argument as `run_remove` takes it: one line, not starting with `-`. */
const RUN_ARGUMENT = /^[^-\r\n][^\r\n]*$/;

/**
 * How a row is taken back, and the lines that say it. A Seed, Forge, Sync or
 * Autopilot run of the command line, of a pipeline or of this server is taken back by
 * `run_remove`, from the file its take-back line names: a preview first, a
 * Sync run's too, and the removal itself, which needs confirm. Its write is
 * offered only where this server may write; elsewhere the line that says
 * why stands in its place, the preview still offered. A run whose call is
 * all it left takes the listing its line names (`--sweep-list`), which no
 * tool of this server runs: that line, for a terminal.
 */
export function rowTakeBack(
  row: LeftRow,
  org: string,
  writeOrgs: WriteOrgs,
  platform: NodeJS.Platform = process.platform,
): { takeBack: RunTakeBack; lines: string[] } {
  const base = { runId: row.runId, module: row.module };
  const head = `- ${rowWords(row)}.`;
  const { line, panel, none } = row.takeBack;
  if (none === 'production') {
    const cut = row.inFlightCall;
    return {
      takeBack: { ...base, ...(line !== undefined ? { line } : {}), none },
      lines: [
        head,
        ...(cut !== undefined
          ? [
              `  A call of ${cut.rows} ${cut.objectApiName} row(s), ${minute(cut.at)}, was never ` +
                'answered: what the org took of it is in no file.',
            ]
          : []),
        ...(line !== undefined
          ? [
              `  In a terminal, this lists what the run's user created then, deleting nothing: ${line}`,
            ]
          : []),
        `  ${NOTHING_DELETED_IN_PRODUCTION}.`,
      ],
    };
  }
  if (none !== undefined) {
    return {
      takeBack: { ...base, none },
      lines: [
        head,
        none === 'running'
          ? '  run_status and run_stop follow a run this server started.'
          : none === 'beforeRefresh'
            ? '  Nothing of it is left.'
            : `  Nothing deletes or gives back what it left from here (${none}).`,
      ],
    };
  }
  if (panel !== undefined) {
    return {
      takeBack: { ...base, panel },
      lines: [
        head,
        `  A run of the VS Code panel: its ${panel} page deletes or gives back what it left.`,
      ],
    };
  }
  const call = row.inFlightCall;
  // A Frozen load of which its call alone is left: the words of a run's call
  // sent an agent to a --sweep-list that shows nothing of it.
  const callWords =
    call !== undefined && isLoadCallAlone(row)
      ? `  It ${loadCallAloneWords(call, row.endedAt !== undefined, row.settle?.line)}${
          call.loadedAt === undefined ? '' : ', in a terminal: no tool of this server sweeps'
        }.`
      : call !== undefined && isCloneCall(row)
        ? `  It ${cloneCallWords(call)}.`
        : call !== undefined
          ? '  It ' +
            `${
              call.broke
                ? `sent a call of ${call.rows} ${call.objectApiName} row(s) that broke once it was out`
                : `stopped during a call of ${call.rows} ${call.objectApiName} row(s)`
            }, ` +
            `${minute(call.at)}: what the org took of it is in no file; --sweep-list of its ` +
            "removal shows what the run's user created then, and --sweep deletes what it ties to " +
            'the run, in a terminal: no tool of this server sweeps.'
          : undefined;
  if (line === undefined) {
    return {
      takeBack: base,
      lines: [head, callWords ?? '  The audit names nothing that deletes it.'],
    };
  }
  const barred = mayWriteTo(writeOrgs, org) ? undefined : barredOfferOf(writeOrgs, org);
  // One kept with --store is its line's alone: checkpoint_replay_remove takes no store.
  if (row.kind === 'replay' && row.replayStore === undefined && RUN_ARGUMENT.test(row.runId)) {
    const named = { checkpoint: row.runId, target: org };
    const said = `checkpoint_replay_remove with checkpoint "${row.runId}" and target "${org}"`;
    return {
      takeBack: {
        ...base,
        preview: { name: 'checkpoint_replay_remove', arguments: { ...named, preview: true } },
        ...(barred === undefined
          ? { remove: { name: 'checkpoint_replay_remove', arguments: { ...named, confirm: org } } }
          : { barred }),
      },
      lines: [
        head,
        ...(callWords !== undefined ? [callWords] : []),
        `  ${said}, and preview: true, says what its removal would delete, deleting nothing` +
          (barred === undefined
            ? `; the same call with confirm "${org}" in place of preview does it, once the ` +
              'person using you has agreed.'
            : '.'),
        ...(barred !== undefined ? [`  ${barred}`] : []),
      ],
    };
  }
  if (row.kind === 'environment') {
    // Its file is the person's to name: no call is offered with a file made up.
    const plan =
      'env_plan of the sandforge.yaml that declares it, which the person using you names, says ' +
      'what its destroy would delete';
    return {
      takeBack: { ...base, line, ...(barred !== undefined ? { barred } : {}) },
      lines: [
        head,
        barred === undefined
          ? `  env_destroy with that file, org "${org}" and confirm "${org}" deletes what its ` +
            `runs created, once the person using you has agreed: ${plan} first.`
          : `  ${plan}. ${barred}`,
        `  In a terminal, from the folder of that file: ${line}`,
      ],
    };
  }
  const module = REMOVED_BY_RUN_REMOVE.get(row.module);
  const removal = module !== undefined ? removalOfLine(line, platform) : undefined;
  if (
    removal === undefined ||
    removal.switches.includes('--sweep-list') ||
    // Filed under a username, taken back under it alone, which no answer says.
    removal.target === '<username>' ||
    !RUN_ARGUMENT.test(removal.run) ||
    removal.run.length > 4096 ||
    // A store goes with a Sync run alone, one line, as `run_remove` takes it.
    (removal.store !== undefined &&
      (row.module !== 'sync' || !RUN_ARGUMENT.test(removal.store) || removal.store.length > 4096))
  ) {
    return {
      takeBack: { ...base, line },
      lines: [
        head,
        ...(callWords !== undefined ? [callWords] : []),
        `  No tool of this server deletes or gives back what it left: in a terminal, ${line}`,
      ],
    };
  }
  const store = removal.store !== undefined ? { store: removal.store } : {};
  const named = { module, org, run: removal.run };
  const changed = removal.switches.includes('--include-changed');
  const preview: CallOffer = {
    name: 'run_remove',
    arguments: { ...named, preview: true, ...(changed ? { includeChanged: true } : {}) },
  };
  const remove: CallOffer = {
    name: 'run_remove',
    arguments: { ...named, ...store, confirm: org },
  };
  const said =
    removal.store !== undefined
      ? `run_remove with module "${module}", org "${org}", run "${removal.run}" and store ` +
        `"${removal.store}"`
      : `run_remove with module "${module}", org "${org}" and run "${removal.run}"`;
  const lines = [head, ...(callWords !== undefined ? [callWords] : [])];
  // A Sync removal gives values back and brings records back too: its preview says it.
  const does =
    row.module === 'sync'
      ? 'would give back, bring back and delete, writing nothing'
      : 'would delete, deleting nothing';
  lines.push(
    `  ${said} and preview: true${changed ? ', includeChanged: true' : ''} says what its ` +
      `removal ${does}` +
      (barred === undefined
        ? `; the same call with confirm "${org}" in place of preview does it, once the person ` +
          'using you has agreed.'
        : '.'),
  );
  if (changed) {
    lines.push(
      '  Its last removal kept records changed since the run: includeChanged: true includes ' +
        'them, others’ work on a shared sandbox, only once the person using you has accepted it.',
    );
  }
  if (row.configurationUntold === true && barred === undefined) {
    lines.push(
      '  The run was of a saved configuration whose folder its file does not name, or that is no ' +
        'longer there: give store with confirm, the folder that configuration is kept in now, as ' +
        'the person using you names it, for it to be told what the removal deleted.',
    );
  }
  if (barred !== undefined) lines.push(`  ${barred}`);
  return {
    takeBack: {
      ...base,
      preview,
      ...(barred === undefined ? { remove } : { barred }),
    },
    lines,
  };
}

/** What `runs_left` adds to what any tool answers, from the inventory the audit answered. */
export interface RunsLeftSettled {
  /** The line that says what the exit code means, in place of the one any script's would. */
  exitLine: string;
  added: string[];
  takeBack: RunTakeBack[];
}

/**
 * What `runs_left` says of the audit's answer: each run with the call that
 * takes it back, what is not tracked or could not be read, and what its
 * exit code means — 1 is something left, not a failure. Undefined when the
 * answer is not the inventory: a refusal, a failure, which any tool's
 * answer says as it is.
 */
export function runsLeftSettled(
  org: string,
  code: number,
  answer: unknown,
  writeOrgs: WriteOrgs,
  platform: NodeJS.Platform = process.platform,
): RunsLeftSettled | undefined {
  const parsed = leftAnswerSchema.safeParse(answer);
  if (!parsed.success) return undefined;
  const inventory = parsed.data;
  const rows: LeftRow[] = [];
  let unreadRows = 0;
  for (const raw of inventory.rows) {
    const row = leftRowSchema.safeParse(raw);
    if (row.success) rows.push(row.data);
    else unreadRows++;
  }
  const taken = rows.map((row) => rowTakeBack(row, org, writeOrgs, platform));
  // Counted as the audit's own lines count it, so that the count agrees with
  // its exit code: a run running now left nothing yet, and a run whose cut
  // call or values written over are all it left is still to take back.
  const leaving = rows.filter(rowLeavesSome);
  const records = leaving.reduce(
    (sum, row) => sum + row.objects.reduce((all, object) => all + object.left, 0),
    0,
  );
  const running = rows.filter((row) => row.state === 'running').length;
  // What a run at work leaves is not known yet: never said to be nothing.
  const apartFromRunning =
    leaving.length === 0 && inventory.organizationIdKnown !== false && running > 0;
  const added = [
    `What SandForge left in ${org}, as this machine keeps it, newest first, each run with what ` +
      'deletes or gives back what it left:',
    ...taken.flatMap((each) => each.lines),
    leaving.length === 0
      ? inventory.organizationIdKnown === false
        ? `Nothing found under the name ${org} alone: what is filed under its Organization Id was ` +
          'not looked for.'
        : running > 0
          ? runningApartWords(org, running)
          : inventory.unread?.length
            ? `Nothing left in ${org} was found in what was read; what was not is below.`
            : `Nothing left in ${org}, as this machine keeps it.`
      : `Left: ${leaving.length} run(s), ${records} record(s).`,
    ...(running > 0 && !apartFromRunning
      ? [`${running} run(s) running now: what they leave is known once they end.`]
      : []),
    ...(unreadRows > 0
      ? [
          `${unreadRows} row(s) of the audit's answer could not be read here: its answer holds them.`,
        ]
      : []),
    ...(inventory.notTracked ?? []).map(
      (run) =>
        `Not tracked: a run of ${run.module} whose records' ids this machine does not keep; in a ` +
        `terminal, ${run.hint} names what was created since its day.`,
    ),
    ...(inventory.unread ?? []).map((store) =>
      store.loads
        ? `Not read: ${loadsElsewhereWords(store.loads, `${store.loads.lastAt.slice(0, 10)} UTC`)}. No tool ` +
          `reads another sas: in a terminal, ${commandOf('audit')} --org ${typedWord(org)} --left ` +
          '--sas-dir <folder> does, the folder the one its load was given, or the --store of the ' +
          'checkpoint a replay is of.'
        : `Not read: ${store.store} (${store.reason}): what it holds is not listed.`,
    ),
    ...(inventory.organizationIdKnown === false
      ? [
          `sf could not give the Organization Id of ${org}: only the runs filed under ${org} ` +
            'were looked for. Once the person using you has signed in to it again (sf org login ' +
            'web), runs_left looks for the rest.',
        ]
      : []),
    ...(inventory.panelRead === false
      ? [
          'The runs of the VS Code panel are kept in its own storage: Reports -> In this org ' +
            'lists them with these.',
        ]
      : []),
  ];
  const exitWords: Readonly<Record<number, string>> = {
    [DONE_EXIT]: `nothing is left in ${org}, as this machine keeps it`,
    [FAILED_EXIT]: `something is left in ${org}: each run below, with what deletes or gives back what it left`,
    [PARTIAL_EXIT]:
      inventory.organizationIdKnown === false && !inventory.unread?.length
        ? `nothing left was found under the name ${org} alone: sf could not give its ` +
          'Organization Id, which most runs are filed under'
        : apartFromRunning && !inventory.unread?.length
          ? `nothing left was found in ${org} apart from ${running} run(s) running now: what ` +
            'they leave is known once they end'
          : 'a store of this machine could not be read, and nothing left was found in what was read',
  };
  return {
    exitLine: `exit ${code}: ${exitWords[code] ?? 'ended on an error'}`,
    added,
    takeBack: taken.map((each) => each.takeBack),
  };
}

/** The parts of a call's answer `runs_left` settles, as the server assembles them. */
interface AnswerParts {
  said: string[];
  added: string[];
  structured: Record<string, unknown>;
  answer: unknown;
  isError: boolean;
}

/**
 * The answer of `runs_left`, from the parts any tool's run gives: its exit
 * line said as the audit means it, each run with what takes it back, the
 * calls under `takeBack`, and no error for an inventory read — exit 1 is
 * something left there. Any other answer, a refusal or a failure, is left as
 * any tool gives it.
 */
export function runsLeftParts<P extends AnswerParts>(
  org: string,
  code: number,
  parts: P,
  writeOrgs: WriteOrgs,
  platform: NodeJS.Platform = process.platform,
): P {
  const settled = runsLeftSettled(org, code, parts.answer, writeOrgs, platform);
  if (settled === undefined) return parts;
  return {
    ...parts,
    said: parts.said.map((line, at) =>
      at === 1 && line.startsWith(`exit ${code}: `) ? settled.exitLine : line,
    ),
    added: [...parts.added, ...settled.added],
    structured: { ...parts.structured, takeBack: settled.takeBack },
    isError: false,
  };
}
