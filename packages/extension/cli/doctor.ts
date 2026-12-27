/**
 * sandforge doctor — what this machine lacks to run SandForge, said line by
 * line as each thing is read, and the first line to run.
 *
 * A command needs Node, the Salesforce CLI, an org it holds and that
 * SandForge may write to, and each command said what was missing one failure
 * at a time: the one issue opened from outside took four versions of
 * questions — which `sf`, its version, its list of orgs, a line of Node —
 * before its cause was found. This reads them all at once, and reaches no
 * org unless `--org` names one. `sf` may take thirteen seconds to start on a
 * managed laptop: each line is printed as soon as it is read, and each run of
 * `sf` has its limit.
 *
 * What it prints may be pasted where others read it: no username, no URL, no
 * Organization Id, and the aliases of the orgs only on a terminal a person
 * reads, as an alias often names a client. `--json` holds none of them, nor
 * does an output sent to a file or a CI log.
 *
 * A word of the dispatcher (`sandforge.ts`), loaded only when it is asked.
 */

import { constants as fsConstants } from 'node:fs';
import { access, readFile, stat, unlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { SF_CLI_INSTALL_URL } from '@sandforge/shared';
import { cutAtWord } from '../src/core/common/cutAtWord.js';
import { extractErrorMessage } from '../src/core/common/extractErrorMessage.js';
import { isAuthError } from '../src/core/common/isAuthError.js';
import { isNetworkError } from '../src/core/common/isNetworkError.js';
import { orgNotReachedOf } from '../src/core/common/orgNotReached.js';
import { SfNoAnswerError } from '../src/core/connection/SfNoAnswerError.js';
import {
  WATCHED_VARIABLES,
  firstLineOf,
  locateSf,
  withoutPersonalDetails,
  type SfLocation,
} from '../src/core/connection/sfEnvironment.js';
import { signInLine } from '../src/core/connection/signInLine.js';
import {
  SF_START_TIMEOUT_MS,
  askSf,
  quoted,
  seconds,
  type SfAnswer,
} from '../src/core/connection/sfRun.js';
import { DONE_EXIT, FAILED_EXIT } from './exitCodes.js';
import { commandOf, doctorCommand, typedWord } from './invocation.js';
import { JOURNAL_DIR_VARIABLE, journalDirOf } from './journalDir.js';
import { ORG_UNKNOWN, SESSION_REFUSED, SF_MISSING, SF_SILENT, SF_TIMEOUT } from './jsonFailure.js';
import {
  cliOrgsOf,
  documentOf as orgListDocumentOf,
  sfOrgListReader,
  type OrgKind,
  type OrgListReader,
  type OrgListRun,
} from './mcpOrientation.js';
import { SF_AUTH_LIST_ARGS, scratchOrgsLeftOut } from './scratchOrgsLeftOut.js';
import { saidLine } from './saidLine.js';
import { withoutDoctor } from './sfFailure.js';

/** What a line says of what it read: fine, worth a look, or in the way of a run. */
export type DoctorStatus = 'ok' | 'warn' | 'fix';

/** What a line is about, as `--json` names it. */
export type DoctorCheck =
  | 'sandforge'
  | 'node'
  | 'sf'
  | 'sfPipe'
  | 'sfPath'
  | 'variables'
  | 'journal'
  | 'envFile'
  | 'orgs'
  | 'org';

/** One line of the report. */
export interface DoctorLine {
  check: DoctorCheck;
  status: DoctorStatus;
  /** What was read, in one or two short sentences. */
  said: string;
  /** What to do: a line to run, or the words of what to do where no line does it. */
  fix?: string;
}

/**
 * The orgs `sf` lists, counted by kind, and those with no alias a command
 * takes; the scratch orgs it holds and does not list, when there are any.
 */
export type OrgCounts = Record<OrgKind, number> & { noAlias: number; scratchNotListed?: number };

/** What `--json` answers: no alias, username, URL or Id. */
export interface DoctorAnswer {
  /** Whether no line is marked fix. */
  ready: boolean;
  sandforge: string;
  checks: DoctorLine[];
  /** Present once `sf` listed its orgs. */
  orgs?: OrgCounts;
  /** The first line to run, and what it does. */
  next: { line: string; said: string };
}

/** What the line asks: the JSON answer, and an org to read. */
export interface DoctorAsked {
  json: boolean;
  org?: string;
}

/** What `--org` reads of an org: its kind, the session working. */
export type OrgReader = (alias: string) => Promise<OrgKind>;

/** What the report reads, and where it writes; each is this process's own unless a test gives its own. */
export interface DoctorDeps {
  /** The version of SandForge that runs. */
  version: string;
  node: { version: string; path: string };
  env: NodeJS.ProcessEnv;
  /** The folder whose `sandforge.yaml` is read. */
  cwd: string;
  /** Whether a person reads the output on a terminal, out of CI: the only place an alias is shown. */
  terminal: boolean;
  locate: () => Promise<SfLocation>;
  ask: (args: readonly string[], timeoutMs: number) => Promise<SfAnswer>;
  listOrgs: OrgListReader;
  /** Every session `sf` holds, read from its files: what its list may leave out. */
  listAuths: OrgListReader;
  readOrg: OrgReader;
  /** How long `sf --version` may take. */
  sfTimeoutMs: number;
  clock: () => number;
  /** Where each line goes as it is read: stdout, or stderr under `--json`. */
  say: (line: string) => void;
  /** Where the JSON answer goes. */
  answer: (text: string) => void;
}

/** Past this, `sf` is said to be slow: every command starts it at least once, often more. */
export const SLOW_SF_MS = 10_000;

/** The template the first line fills an org from: the one the help opens on. */
const FIRST_TEMPLATE = 'prebuilt-minimal-demo';

/** The line that installs the Salesforce CLI. */
const INSTALL_SF = 'npm install -g @salesforce/cli';

/** The line that signs in to a first org, when `sf` holds none SandForge writes to. */
const FIRST_LOGIN = 'sf org login web --alias DEV';

/** What the line above signs in to, and how a sandbox signs in instead. */
const SIGN_IN =
  'Sign in to a Developer Edition org, free at https://developer.salesforce.com/signup; a ' +
  'sandbox signs in with --instance-url https://test.salesforce.com added.';

/** How wide the status word is, with the space after it. */
const STATUS_WIDTH = 6;

/** What is printed under a line, a little further in: a line to run, an org. */
const UNDER = ' '.repeat(STATUS_WIDTH + 2);

/** How each kind is counted, one and more. */
const KIND_COUNTED: Readonly<Record<OrgKind, readonly [string, string]>> = {
  scratch: ['scratch org', 'scratch orgs'],
  sandbox: ['sandbox', 'sandboxes'],
  developerEdition: ['Developer Edition org', 'Developer Edition orgs'],
  production: ['production org', 'production orgs'],
  unknown: ['org sf does not type', 'orgs sf does not type'],
};

/** The order the kinds are counted in: those SandForge writes to first. */
const KIND_ORDER: readonly OrgKind[] = [
  'scratch',
  'developerEdition',
  'sandbox',
  'unknown',
  'production',
];

/** What SandForge does with an org of each kind, as the line under it says. */
const KIND_WRITES: Readonly<Record<OrgKind, string>> = {
  scratch: 'SandForge writes to it',
  sandbox: 'SandForge writes to it',
  developerEdition: 'SandForge writes to it',
  production: 'SandForge writes nothing to it',
  unknown:
    'SandForge reads what it is before it writes, by the View Setup and Configuration ' +
    'permission of its user, and refuses a production org',
};

/** `n` of a kind, in words: `1 sandbox`, `2 sandboxes`. */
function counted(n: number, kind: OrgKind): string {
  const [one, more] = KIND_COUNTED[kind];
  return `${n} ${n === 1 ? one : more}`;
}

/** Whether the process runs in a CI job: its log is read by others, as a pasted output is. */
export function inCi(env: NodeJS.ProcessEnv): boolean {
  const ci = (env.CI ?? '').trim().toLowerCase();
  return (
    (ci !== '' && ci !== 'false' && ci !== '0') ||
    (env.TF_BUILD ?? '') !== '' ||
    (env.JENKINS_URL ?? '') !== ''
  );
}

/** `value` with every character a regular expression would act on escaped. */
function escaped(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * A host under a domain of Salesforce's, as an org's own hosts are named:
 * `acme--uat.sandbox.my.salesforce.com`, `acme.lightning.force.com`,
 * `acme.my.site.com`…
 */
const SALESFORCE_HOST =
  /(?<![\w.-])(?:[a-z0-9-]+\.)+(?:(?:salesforce|force|visualforce|salesforce-setup|salesforce-sites|cloudforce|documentforce)\.com|my\.site\.com)(?![\w-])/gi;

/** The hosts every org signs in at, and the one that says how Salesforce is, which name nobody. */
const PUBLIC_HOSTS: ReadonlySet<string> = new Set([
  'login.salesforce.com',
  'test.salesforce.com',
  'status.salesforce.com',
]);

/**
 * The host or address Node names after the call that failed, its port apart:
 * `getaddrinfo ENOTFOUND <host>`, `connect ETIMEDOUT <host>:443`. Behind a
 * proxy it is the proxy's, which may name the company.
 */
const FAILED_CALL_HOST =
  /\b(getaddrinfo|connect) (E[A-Z_]+) ([\w.:%-]+?)(:\d+)?(?=[.,;!?]*(?:[\s)'"]|$))/g;

/** Whether `word` is an IP address, which names no company: a host name may. */
function isAddress(word: string): boolean {
  return (
    /^\d{1,3}(?:\.\d{1,3}){3}$/.test(word) || (word.includes(':') && /^[\da-f:.]+$/i.test(word))
  );
}

/**
 * Text read from outside — what `sf` said, a path — fit to paste where others
 * read it: the home folder and the user's name hidden, a username, a URL, the
 * host of an org or of the proxy a failed call named, and an Organization Id
 * replaced, and each of `aliases` as `<alias>`. Node names a host bare, without
 * its URL, when it cannot reach it: what a machine behind a proxy or a VPN
 * prints.
 */
export function fitToPaste(text: string, aliases: readonly string[] = []): string {
  let out = withoutPersonalDetails(text)
    // The punctuation a sentence puts after a URL stays the sentence's.
    .replace(/\bhttps?:\/\/[^\s"'`<>)]+/g, (url) => `<url>${/[.,;:!?]+$/.exec(url)?.[0] ?? ''}`)
    .replace(SALESFORCE_HOST, (host) => (PUBLIC_HOSTS.has(host.toLowerCase()) ? host : '<host>'))
    .replace(
      FAILED_CALL_HOST,
      (call: string, syscall: string, code: string, host: string, port?: string) =>
        PUBLIC_HOSTS.has(host.toLowerCase()) || isAddress(host)
          ? call
          : `${syscall} ${code} <host>${port ?? ''}`,
    )
    .replace(/\b00D[A-Za-z0-9]{12}(?:[A-Za-z0-9]{3})?\b/g, '<org id>');
  for (const alias of aliases) {
    if (alias === '') continue;
    out = out.replace(new RegExp(`(?<![\\w.+@-])${escaped(alias)}(?![\\w+@-])`, 'g'), '<alias>');
  }
  return out;
}

/** The lines a line of the report is printed as. */
export function printedLines(line: DoctorLine): string[] {
  const head = `${line.status.padEnd(STATUS_WIDTH)}${line.said}`;
  return line.fix === undefined ? [head] : [head, `${UNDER}${line.fix}`];
}

// ─── The checks ──────────────────────────────────────────────────────────────

/** What `sf --version` gave, and how long it took. */
type VersionRun = { answer: SfAnswer; ms: number } | { error: unknown; ms: number };

/** Whether `sf` answered well enough for its list of orgs to be asked. */
interface SfRead {
  lines: DoctorLine[];
  answers: boolean;
}

/** The folders `sf` is found in: npm puts `sf`, `sf.cmd` and `sf.ps1` side by side, one install. */
function foldersOf(paths: readonly string[]): string[] {
  return [...new Set(paths.map((path) => path.replace(/[\\/][^\\/]*$/, '')))];
}

/** An `sf` that gave no answer to read: its line to fix, and no list of orgs to ask. */
function sfBlocked(said: string, fix: string): SfRead {
  return { answers: false, lines: [{ check: 'sf', status: 'fix', said, fix }] };
}

/** What `sf --version` said of the CLI, where it is, and whether it answers as it should. */
function sfLines(run: VersionRun, location: SfLocation, timeoutMs: number): SfRead {
  const where = location.runs !== undefined ? ` (${fitToPaste(location.runs)})` : '';
  const reinstall = `${INSTALL_SF}, to install it again`;
  if ('error' in run) {
    const { error } = run;
    if (!(error instanceof SfNoAnswerError)) {
      const why = error instanceof Error ? error.message : String(error);
      return sfBlocked(
        `sf could not be run: ${cutAtWord(fitToPaste(firstLineOf(why) ?? why), 200)}`,
        INSTALL_SF,
      );
    }
    if (error.why === 'missing') {
      return sfBlocked(
        'The Salesforce CLI (sf) is not installed, or not on the PATH: SandForge reaches every ' +
          `org through it (${SF_CLI_INSTALL_URL}).`,
        INSTALL_SF,
      );
    }
    if (error.why === 'timeout') {
      return sfBlocked(
        `sf${where} did not say its version within ${Math.round(timeoutMs / 1000)} s.`,
        'Run "sf --version" in a terminal: if it takes as long there, look at the proxy it goes ' +
          'through and at what "sf plugins" loads.',
      );
    }
    return sfBlocked(
      `sf${where} ended without an error and printed nothing, through a pipe or to a file.`,
      reinstall,
    );
  }
  const { answer, ms } = run;
  if (answer.failure !== undefined) {
    const said = quoted(answer.stderr) ?? quoted(answer.failure.message) ?? 'no reason given';
    return sfBlocked(`"sf --version" failed${where}: ${fitToPaste(said)}`, reinstall);
  }
  const version = fitToPaste(firstLineOf(answer.stdout) ?? '').slice(0, 120);
  const slow = ms > SLOW_SF_MS;
  const lines: DoctorLine[] = [
    {
      check: 'sf',
      status: slow ? 'warn' : 'ok',
      said: `sf answered in ${seconds(ms)} s: ${version}${where}.`,
      ...(slow
        ? {
            fix:
              'Each command starts sf at least once and waits as long: "sf plugins" lists what ' +
              'it loads at each start.',
          }
        : {}),
    },
  ];
  if (answer.runs > 1) {
    lines.push({
      check: 'sfPipe',
      status: 'warn',
      said:
        'sf printed nothing to a pipe, and answered once its output went to a file: SandForge ' +
        'reads it that way here, one more start of sf for each command.',
    });
  }
  const folders = foldersOf(location.sf);
  if (folders.length > 1) {
    lines.push({
      check: 'sfPath',
      status: 'warn',
      said:
        `sf is found in ${folders.length} folders of the PATH: ${folders.map((f) => fitToPaste(f)).join(', ')}. ` +
        'The first one runs.',
      fix: 'Remove the one you do not use, or put the one you use first on the PATH.',
    });
  }
  return { answers: true, lines };
}

/** The names of the variables that change how `sf` reaches Salesforce, never their values. */
function variablesLine(env: NodeJS.ProcessEnv): DoctorLine {
  const names = Object.keys(env).filter((name) => (env[name] ?? '') !== '');
  const watched = [...WATCHED_VARIABLES, 'ALL_PROXY'].filter((wanted) =>
    names.some((name) => name.toUpperCase() === wanted),
  );
  const cli = names.filter((name) => /^(SF|SFDX)_/i.test(name)).sort();
  const set = [...watched, ...cli];
  return {
    check: 'variables',
    status: 'ok',
    said:
      set.length === 0
        ? 'No proxy, certificate, Node or SF_ variable is set.'
        : `Variables that change how sf reaches Salesforce, by name: ${set.join(', ')}.`,
  };
}

/** The code of a file system error, or its message. */
function codeOf(err: unknown): string {
  const code = (err as { code?: unknown } | null)?.code;
  return typeof code === 'string' ? code : err instanceof Error ? err.message : String(err);
}

/**
 * Whether SandForge can write its run files: a file made and removed in the
 * folder, or, before its first run made it, the nearest folder above it
 * that exists takes writes.
 */
async function journalLine(env: NodeJS.ProcessEnv, named: boolean): Promise<DoctorLine> {
  const dir = journalDirOf(env);
  // A folder of the variable's may name a client; the default is under the home folder.
  const shown =
    named || (env[JOURNAL_DIR_VARIABLE] ?? '').trim() === ''
      ? fitToPaste(dir)
      : `the folder ${JOURNAL_DIR_VARIABLE} names`;
  const ok = (said: string): DoctorLine => ({ check: 'journal', status: 'ok', said });
  const fix = (said: string, how?: string): DoctorLine => ({
    check: 'journal',
    status: 'fix',
    said,
    fix:
      how ??
      `Give your user write access to it, or set ${JOURNAL_DIR_VARIABLE} to a folder it can write to.`,
  });
  try {
    if (!(await stat(dir)).isDirectory()) {
      return fix(
        `${shown} is a file: SandForge keeps its run files in a folder of that name.`,
        `Move the file, or set ${JOURNAL_DIR_VARIABLE} to another folder.`,
      );
    }
  } catch (err: unknown) {
    if (codeOf(err) !== 'ENOENT') {
      return fix(`${shown}, where SandForge keeps its run files, cannot be read (${codeOf(err)}).`);
    }
    let above = dirname(dir);
    while (
      dirname(above) !== above &&
      !(await stat(above).then(
        () => true,
        () => false,
      ))
    ) {
      above = dirname(above);
    }
    try {
      await access(above, fsConstants.W_OK);
      return ok(`SandForge keeps its run files in ${shown}, made by its first run that writes.`);
    } catch (denied: unknown) {
      return fix(
        `SandForge cannot make ${shown}, where it keeps its run files (${codeOf(denied)}).`,
      );
    }
  }
  const probe = join(dir, `.doctor-${process.pid}-${Date.now()}`);
  try {
    await writeFile(probe, '', { flag: 'wx', mode: 0o600 });
    await unlink(probe);
    return ok(`SandForge keeps its run files in ${shown}, and can write there.`);
  } catch (err: unknown) {
    return fix(
      `SandForge cannot write to ${shown}, where it keeps its run files (${codeOf(err)}).`,
    );
  }
}

/**
 * The `sandforge.yaml` of the folder, checked offline as `sandforge env
 * validate` checks it. A refusal quotes the file: off a terminal only its
 * count is said. A file that does not validate is in the way of `sandforge
 * env` alone, so it never blocks: every other command runs without it.
 */
async function envFileLine(
  cwd: string,
  env: NodeJS.ProcessEnv,
  shown: boolean,
): Promise<DoctorLine> {
  const file = join(cwd, 'sandforge.yaml');
  const validate = `${commandOf('env')} validate`;
  let text: string;
  try {
    text = await readFile(file, 'utf8');
  } catch (err: unknown) {
    if (codeOf(err) === 'ENOENT') {
      return {
        check: 'envFile',
        status: 'ok',
        said: 'No sandforge.yaml in this folder: only sandforge env reads one.',
      };
    }
    return {
      check: 'envFile',
      status: 'warn',
      said:
        `The sandforge.yaml of this folder cannot be read (${codeOf(err)}). Only sandforge env ` +
        'reads one: every other command runs without it.',
      fix: validate,
    };
  }
  const { checkEnvFile, documentOf, refusalLine, unsetVariablesOf } =
    await import('./env/envFile.js');
  const invalid = (refusals: readonly string[]): DoctorLine => ({
    check: 'envFile',
    status: 'warn',
    said:
      'Only sandforge env reads the sandforge.yaml of this folder, and it does not validate, ' +
      `${refusals.length} ${refusals.length === 1 ? 'issue' : 'issues'}` +
      (shown && refusals[0] !== undefined ? `: ${refusals[0]}` : '.'),
    fix: validate,
  });
  const read = documentOf(text);
  if ('refusal' in read) return invalid([read.refusal]);
  const checked = checkEnvFile(read.document, cwd);
  if ('refusals' in checked) return invalid(checked.refusals.map(refusalLine));
  const resources = checked.checked.order.length;
  const unset = [...new Set(unsetVariablesOf(checked.checked, env).map((v) => v.name))];
  const valid =
    `The sandforge.yaml of this folder is valid: ${resources} ` +
    `${resources === 1 ? 'resource' : 'resources'}`;
  return unset.length === 0
    ? { check: 'envFile', status: 'ok', said: `${valid}.` }
    : {
        check: 'envFile',
        status: 'warn',
        said: `${valid}, and it reads ${unset.length === 1 ? 'a variable' : 'variables'} not set here: ${unset.join(', ')}.`,
        fix: 'Set them before sandforge env plan or apply.',
      };
}

/** Why `sf org list` gave no list, in a few words. */
function unlistedWhy(run: OrgListRun, document: ReturnType<typeof orgListDocumentOf>): string {
  const { ended } = run;
  if ('missing' in ended) return 'sf is not on the PATH';
  if ('timedOutAfterMs' in ended) {
    return `it did not finish within ${Math.round(ended.timedOutAfterMs / 1000)} s`;
  }
  if ('stopped' in ended) return 'it was stopped';
  if ('error' in ended) return `it could not be run (${cutAtWord(fitToPaste(ended.error), 200)})`;
  const cli = [document?.name, document?.message]
    .filter((word): word is string => typeof word === 'string' && word.trim() !== '')
    .map((word) => cutAtWord(fitToPaste(firstLineOf(word) ?? word), 200));
  const stderr = document === undefined ? quoted(run.stderr) : undefined;
  return (
    `it ended with exit ${ended.exitCode}` +
    (cli.length > 0
      ? `: ${cli.join(', ')}`
      : stderr !== undefined
        ? `: ${fitToPaste(stderr)}`
        : ', with no JSON answer')
  );
}

/** The orgs `sf` holds, as its own files say them: what the report says, and what it counts. */
interface OrgsRead {
  line: DoctorLine;
  /** Under the line, on a terminal alone: each org with what it is. */
  under: string[];
  counts?: OrgCounts;
  /** By kind, in alias order: the next line's org is chosen among them. */
  aliases: Readonly<Record<OrgKind, readonly string[]>>;
}

/** What to do about scratch orgs `sf` holds and does not list. */
const NOT_LISTED_FIX =
  '"sf org list auth" names every org sf is signed in to. With no network, or behind a proxy that ' +
  'refuses sf, run this again once sf goes through.';

/** ` 2 more scratch orgs are not in its list: …`, or nothing for none. */
function notListedWords(count: number): string {
  if (count === 0) return '';
  const one = count === 1;
  return (
    ` ${count} more scratch ${one ? 'org is' : 'orgs are'} not in its list: ` +
    `${one ? 'its' : 'their'} Dev Hub did not answer sf, or no longer counts ` +
    `${one ? 'it' : 'them'} as active.`
  );
}

/**
 * What `sf org list` says of the orgs it holds.
 *
 * @param sessions - What `sf org list auth` printed: every session, read from
 *   sf's files, those of the scratch orgs the list leaves out among them.
 */
function orgsRead(run: OrgListRun, sessions: string, shown: boolean): OrgsRead {
  const byKind: Record<OrgKind, string[]> = {
    scratch: [],
    sandbox: [],
    developerEdition: [],
    production: [],
    unknown: [],
  };
  const document = orgListDocumentOf(run.stdout);
  const empty = document?.name === 'noOrgsFound';
  const listed =
    'exitCode' in run.ended &&
    document !== undefined &&
    (empty || (run.ended.exitCode === DONE_EXIT && document.result !== undefined));
  if (!listed) {
    return {
      line: {
        check: 'orgs',
        status: 'fix',
        said: `"sf org list" gave no list of orgs: ${unlistedWhy(run, document)}.`,
        fix: 'Run "sf org list" in a terminal to see why.',
      },
      under: [],
      aliases: byKind,
    };
  }
  const { orgs, notListed } = empty ? { orgs: [], notListed: 0 } : cliOrgsOf(document);
  const leftOut = scratchOrgsLeftOut(sessions, run.stdout);
  const counts: OrgCounts = {
    scratch: 0,
    sandbox: 0,
    developerEdition: 0,
    production: 0,
    unknown: 0,
    noAlias: notListed,
    ...(leftOut > 0 ? { scratchNotListed: leftOut } : {}),
  };
  for (const org of orgs) {
    counts[org.kind]++;
    byKind[org.kind].push(org.alias);
  }
  const noAlias =
    notListed > 0
      ? ` ${notListed} more ${notListed === 1 ? 'has' : 'have'} no alias a command takes: ` +
        '"sf alias set <alias>=<username>" names one.'
      : '';
  if (orgs.length === 0) {
    return {
      line: {
        check: 'orgs',
        status: 'fix',
        ...(leftOut > 0
          ? {
              said: `sf lists no org a command can name.${noAlias}${notListedWords(leftOut)}`,
              fix: `${NOT_LISTED_FIX} To sign in to another org: ${FIRST_LOGIN}`,
            }
          : {
              said: `sf holds no org a command can name.${noAlias} ${SIGN_IN}`,
              fix: FIRST_LOGIN,
            }),
      },
      under: [],
      counts,
      aliases: byKind,
    };
  }
  const kinds = KIND_ORDER.filter((kind) => counts[kind] > 0).map((kind) =>
    counted(counts[kind], kind),
  );
  const held =
    `sf holds ${orgs.length} ${orgs.length === 1 ? 'org' : 'orgs'}: ${kinds.join(', ')}.` +
    noAlias +
    notListedWords(leftOut) +
    (shown ? '' : ' Their aliases are shown on a terminal only.');
  const width = Math.max(...orgs.map((org) => org.alias.length));
  const kindWidth = Math.max(...orgs.map((org) => KIND_COUNTED[org.kind][0].length));
  const under = shown
    ? [
        ...orgs.map(
          (org) =>
            `${UNDER}${org.alias.padEnd(width)}  ${KIND_COUNTED[org.kind][0].padEnd(kindWidth)}  ${KIND_WRITES[org.kind]}`,
        ),
        `${' '.repeat(STATUS_WIDTH)}Hide these aliases before you paste this in public: an alias can name a client.`,
      ]
    : [];
  return { line: listedLine(held, counts), under, counts, aliases: byKind };
}

/** The line of the orgs `sf` lists, `held` its words for them: whether SandForge writes to any. */
function listedLine(held: string, counts: OrgCounts): DoctorLine {
  const written = 'only to a sandbox, a scratch org or a Developer Edition org.';
  const unlisted = counts.scratchNotListed !== undefined ? { fix: NOT_LISTED_FIX } : undefined;
  if (counts.scratch + counts.sandbox + counts.developerEdition > 0) {
    return { check: 'orgs', status: unlisted ? 'warn' : 'ok', said: held, ...unlisted };
  }
  if (counts.unknown > 0) {
    return {
      check: 'orgs',
      status: 'warn',
      said:
        `${held} sf does not say what ${counts.unknown === 1 ? 'one of them is' : 'some of them are'}: ` +
        'a command that writes reads it first, by the View Setup and Configuration permission ' +
        'of its user, and refuses a production org.',
      ...unlisted,
    };
  }
  return unlisted
    ? {
        check: 'orgs',
        status: 'warn',
        said: `${held} SandForge writes to none of those listed: ${written}`,
        ...unlisted,
      }
    : {
        check: 'orgs',
        status: 'fix',
        said: `${held} SandForge writes to none of them: ${written} ${SIGN_IN}`,
        fix: FIRST_LOGIN,
      };
}

/** What `sf` lists the org `alias` as, when it lists it. */
function listedKindOf(orgs: OrgsRead | undefined, alias: string): OrgKind | undefined {
  return KIND_ORDER.find((kind) => orgs?.aliases[kind].includes(alias));
}

/** The words of an org's kind, once its session worked. */
const ORG_READ_WORDS: Readonly<
  Record<OrgKind, { status: DoctorStatus; said: string; fix?: string }>
> = {
  scratch: { status: 'ok', said: 'a scratch org, which SandForge writes to' },
  sandbox: { status: 'ok', said: 'a sandbox, which SandForge writes to' },
  developerEdition: { status: 'ok', said: 'a Developer Edition org, which SandForge writes to' },
  production: {
    status: 'warn',
    said: 'a production org, which SandForge writes nothing to; a clone can read it as its source',
  },
  unknown: {
    status: 'warn',
    said:
      'its user may not read the Organization record, which says what the org is: SandForge ' +
      'writes nothing to it',
    fix: 'Give the user View Setup and Configuration, or sign in as a user who has it.',
  },
};

/**
 * What `--org` read of an org, its alias hidden off a terminal.
 *
 * @param listed - What `sf org list` says the org is, when it lists it.
 */
async function orgLine(
  alias: string,
  read: OrgReader,
  shown: boolean,
  listed: OrgKind | undefined,
): Promise<{ line: DoctorLine; kind?: OrgKind }> {
  const named = shown ? alias : '<alias>';
  const hidden = shown ? [] : [alias];
  try {
    const kind = await read(alias);
    const words = ORG_READ_WORDS[kind];
    return {
      kind,
      line: {
        check: 'org',
        status: words.status,
        said: `${named}: its session works; ${words.said}.`,
        ...(words.fix !== undefined ? { fix: words.fix } : {}),
      },
    };
  } catch (err: unknown) {
    // Neither sf nor the org spoke: a proxy did, or nothing.
    const notReached = orgNotReachedOf(err);
    if (notReached !== undefined) {
      return {
        line: {
          check: 'org',
          status: 'fix',
          said: fitToPaste(`${named} was not reached. ${notReached.said}`, hidden),
          fix: fitToPaste(notReached.fix, hidden),
        },
      };
    }
    // A refusal of sf names this report, which needs not name itself.
    const message = withoutDoctor(extractErrorMessage(err));
    return {
      line: {
        check: 'org',
        status: 'fix',
        said: cutAtWord(fitToPaste(firstLineOf(message) ?? message, hidden), 400),
        fix: orgFixOf(err, message, shown ? typedWord(alias) : '<alias>', listed),
      },
    };
  }
}

/** A sign-in a message gives whole, for an org whose users sign in at test.salesforce.com. */
const SANDBOX_SIGN_IN = /"sf org login web [^"]*--instance-url https:\/\/test\.salesforce\.com"/;

/** What deals with an org `--org` could not read: a sign-in only for a session it refused. */
function orgFixOf(
  err: unknown,
  message: string,
  aliasWord: string,
  listed: OrgKind | undefined,
): string {
  const code = (err as { code?: unknown } | null)?.code;
  // Where the list does not hold the org, the refusal may have read its host.
  const signIn = signInLine(
    aliasWord,
    listed ?? (SANDBOX_SIGN_IN.test(message) ? 'sandbox' : undefined),
  );
  if (code === SF_MISSING) return INSTALL_SF;
  // sf said its version before the org was read: what it did not say is the org's.
  if (code === SF_SILENT || code === SF_TIMEOUT) {
    return `Run "sf org display --target-org ${aliasWord} --json" in a terminal to see why.`;
  }
  // A sign-in goes through the network that did not reach the org.
  if (isNetworkError(err)) {
    return (
      'Run this again once the org answers: behind a proxy, sf and SandForge go through the one ' +
      'HTTPS_PROXY names, and the line of the variables above says whether it is set.'
    );
  }
  // Salesforce deletes a scratch org that expired, and no sign-in brings it back.
  if (message.includes('"sf org create scratch"')) {
    return `sf org create scratch --edition developer --alias ${aliasWord}`;
  }
  if (isAuthError(err) || code === ORG_UNKNOWN || code === SESSION_REFUSED) return signIn;
  if (/"sf org login\b/.test(message)) return signIn;
  return 'Deal with what sf or the org said above, then run this again.';
}

/** The kinds the next line fills an org of: one a person makes to try things in. */
const FIRST_KINDS: readonly OrgKind[] = ['scratch', 'developerEdition'];

/** The kinds SandForge writes to. */
const WRITTEN_KINDS: readonly OrgKind[] = ['scratch', 'developerEdition', 'sandbox'];

/**
 * The first line to run once nothing blocks: a seed dry run, which writes
 * nothing. Its org is filled in only for a scratch org or a Developer Edition
 * org, or the org `--org` named, and only on a terminal: a sandbox may be a
 * client's, one flag away from a write, and the person chooses it.
 */
function nextLine(
  orgs: OrgsRead | undefined,
  asked: { alias: string; kind?: OrgKind } | undefined,
  shown: boolean,
): { line: string; said: string } {
  const chosen =
    asked?.kind !== undefined && WRITTEN_KINDS.includes(asked.kind)
      ? asked.alias
      : FIRST_KINDS.flatMap((kind) => orgs?.aliases[kind] ?? [])[0];
  const target = shown && chosen !== undefined ? chosen : undefined;
  const line =
    `${commandOf('seed')} --target ${target !== undefined ? typedWord(target) : '<alias>'} ` +
    `--template ${FIRST_TEMPLATE} --dry-run`;
  return {
    line,
    said:
      target !== undefined
        ? `A dry run of a seed into ${target}: it writes nothing, and says what filling the org ` +
          'from a demo template would write.'
        : 'Put the alias of a sandbox, a scratch org or a Developer Edition org in place of ' +
          '<alias>: the dry run writes nothing, and says what a run would write.',
  };
}

// ─── The report ──────────────────────────────────────────────────────────────

/** What `sandforge doctor --help` prints. */
export const DOCTOR_HELP = `sandforge doctor — what this machine lacks to run SandForge, and the first line to run.

It reads Node, the Salesforce CLI (sf), the variables that change how sf reaches Salesforce, the
folder SandForge keeps its run files in, the sandforge.yaml of this folder, and the orgs sf holds,
from sf's own files: sf asks only the Dev Hub of a scratch org whether it lives. It writes to no
org, and reads one only when --org names it.

Usage:
  sandforge doctor [--org <alias>] [--json]

  --org <alias>    read that org too: whether its session works, what it is, and whether
                   SandForge writes to it
  --json           one JSON answer on stdout, every other line on stderr: no alias, username,
                   URL or Organization Id, fit to paste into an issue
  --help           this text

Each line says ok, warn, or fix with what to do under it. The aliases of the orgs are shown on a
terminal only, never with --json, in a CI job or in a file: hide them before you paste the output
in public.

Exit codes: 0 nothing blocks a run, 1 a line marked fix does, 2 a bad command line.
`;

/** The reader of the org `--org` names: its session, then its Organization record. */
async function readOrgKind(alias: string): Promise<OrgKind> {
  const { loadOrg, makeConn } = await import('./sfSession.js');
  const { isProductionTarget, organizationRefused, typeTarget } =
    await import('../src/core/precheck/orgKindLive.js');
  const org = await loadOrg(alias);
  const conn = makeConn(org);
  // One query proves the session: an org that refuses its record to the user still took it.
  let typed: Awaited<ReturnType<typeof typeTarget>> | undefined;
  try {
    typed = await typeTarget(conn);
  } catch (err: unknown) {
    if (!organizationRefused(err)) throw err;
  }
  // A scratch org too: each command that writes types the org from that record alone.
  if (typed === undefined) return 'unknown';
  if (org.scratch === true) return 'scratch';
  if (typed.sandbox) return 'sandbox';
  return isProductionTarget(typed) ? 'production' : 'developerEdition';
}

/** The deps of a run from a terminal or a job: this process's own. */
function processDeps(asked: DoctorAsked): Omit<DoctorDeps, 'version'> {
  return {
    node: { version: process.versions.node, path: process.execPath },
    env: process.env,
    cwd: process.cwd(),
    terminal: !asked.json && process.stdout.isTTY === true && !inCi(process.env),
    locate: () => locateSf(),
    ask: askSf,
    listOrgs: sfOrgListReader(),
    listAuths: sfOrgListReader({ args: SF_AUTH_LIST_ARGS, timeoutMs: SF_START_TIMEOUT_MS }),
    readOrg: readOrgKind,
    sfTimeoutMs: SF_START_TIMEOUT_MS,
    clock: () => Date.now(),
    say: (line) => {
      (asked.json ? process.stderr : process.stdout).write(`${saidLine(line)}\n`);
    },
    answer: (text) => {
      process.stdout.write(text);
    },
  };
}

/**
 * Read what the machine holds, print each line as it is read, then the first
 * line to run, and with `--json` the answer.
 *
 * @returns The exit code: 0 when no line is marked fix, 1 otherwise.
 */
export async function runDoctor(
  asked: DoctorAsked,
  given: Partial<DoctorDeps> & Pick<DoctorDeps, 'version'>,
): Promise<number> {
  const deps: DoctorDeps = { ...processDeps(asked), ...given };
  // An alias is shown on a terminal a person reads alone, never with --json.
  const shown = deps.terminal && !asked.json;
  const checks: DoctorLine[] = [];
  const report = (line: DoctorLine, under: readonly string[] = []): void => {
    checks.push(line);
    for (const each of [...printedLines(line), ...under]) deps.say(each);
  };

  deps.say(
    'sandforge doctor: what this machine lacks to run SandForge. It writes to no org' +
      (asked.org !== undefined ? ', and reads the one --org names.' : '.'),
  );
  report({ check: 'sandforge', status: 'ok', said: `SandForge ${deps.version}.` });
  report({
    check: 'node',
    status: 'ok',
    said: `Node.js ${deps.node.version} (${fitToPaste(deps.node.path)}).`,
  });

  // The list is asked as the version is: on a laptop where each start of sf
  // takes ten seconds, one after the other would take twenty.
  const stopping = new AbortController();
  const listing = deps.listOrgs(stopping.signal).catch((err: unknown): OrgListRun => ({
    stdout: '',
    stderr: '',
    ended: { error: err instanceof Error ? err.message : String(err) },
  }));
  // Read beside it, for what it leaves out: with no answer, nothing is said of that.
  const sessions = deps.listAuths(stopping.signal).then(
    ({ stdout }) => stdout,
    () => '',
  );
  const started = deps.clock();
  const [version, location] = await Promise.all([
    deps.ask(['--version'], deps.sfTimeoutMs).then(
      (answer): VersionRun => ({ answer, ms: deps.clock() - started }),
      (error: unknown): VersionRun => ({ error, ms: deps.clock() - started }),
    ),
    deps.locate().catch((): SfLocation => ({ sf: [], node: [] })),
  ]);
  const sf = sfLines(version, location, deps.sfTimeoutMs);
  if (!sf.answers) stopping.abort();
  for (const line of sf.lines) report(line);

  report(variablesLine(deps.env));
  report(await journalLine(deps.env, shown));
  report(await envFileLine(deps.cwd, deps.env, shown));

  let orgs: OrgsRead | undefined;
  const run = await listing;
  if (sf.answers) {
    orgs = orgsRead(run, await sessions, shown);
    report(orgs.line, orgs.under);
  } else {
    report({
      check: 'orgs',
      status: 'warn',
      said: 'The orgs sf holds were not read: sf did not answer.',
    });
  }

  let read: { alias: string; kind?: OrgKind } | undefined;
  if (asked.org !== undefined && !sf.answers) {
    report({
      check: 'org',
      status: 'warn',
      said: 'The org --org names was not read: sf did not answer.',
    });
  } else if (asked.org !== undefined) {
    const { line, kind } = await orgLine(
      asked.org,
      deps.readOrg,
      shown,
      listedKindOf(orgs, asked.org),
    );
    read = { alias: asked.org, ...(kind !== undefined ? { kind } : {}) };
    report(line);
  }

  const blocking = checks.filter((check) => check.status === 'fix');
  const next =
    blocking.length > 0
      ? {
          line: blocking[0]?.fix ?? '',
          said: `Fix the lines marked fix, this one first, then run "${doctorCommand()}" again.`,
        }
      : nextLine(orgs, read, shown);
  deps.say(`${'next'.padEnd(STATUS_WIDTH)}${next.line}`);
  deps.say(`${' '.repeat(STATUS_WIDTH)}${next.said}`);
  deps.say(
    blocking.length > 0
      ? `${blocking.length} ${blocking.length === 1 ? 'line marked fix blocks' : 'lines marked fix block'} a run.`
      : read?.kind !== undefined && !WRITTEN_KINDS.includes(read.kind)
        ? `Nothing here blocks a run into another org: SandForge writes nothing to ${shown ? read.alias : '<alias>'}.`
        : 'Nothing here blocks a run.',
  );

  if (asked.json) {
    const answer: DoctorAnswer = {
      ready: blocking.length === 0,
      sandforge: deps.version,
      checks,
      ...(orgs?.counts !== undefined ? { orgs: orgs.counts } : {}),
      next,
    };
    deps.answer(`${JSON.stringify(answer, null, 2)}\n`);
  }
  return blocking.length === 0 ? DONE_EXIT : FAILED_EXIT;
}
