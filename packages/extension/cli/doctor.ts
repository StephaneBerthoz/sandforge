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
import { SfNoAnswerError } from '../src/core/connection/SfNoAnswerError.js';
import {
  WATCHED_VARIABLES,
  firstLineOf,
  locateSf,
  withoutPersonalDetails,
  type SfLocation,
} from '../src/core/connection/sfEnvironment.js';
import {
  SF_READ_TIMEOUT_MS,
  askSf,
  quoted,
  seconds,
  type SfAnswer,
} from '../src/core/connection/sfRun.js';
import { DONE_EXIT, FAILED_EXIT } from './exitCodes.js';
import { commandOf, doctorCommand, typedWord } from './invocation.js';
import { JOURNAL_DIR_VARIABLE, journalDirOf } from './journalDir.js';
import {
  cliOrgsOf,
  documentOf as orgListDocumentOf,
  sfOrgListReader,
  type OrgKind,
  type OrgListReader,
  type OrgListRun,
} from './mcpOrientation.js';
import { doctorSentence } from './sfFailure.js';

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

/** The orgs `sf` holds, counted by kind, and those with no alias a command takes. */
export type OrgCounts = Record<OrgKind, number> & { noAlias: number };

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
  unknown: 'SandForge reads what it is before it writes, and refuses a production org',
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
 * Text read from outside — what `sf` said, a path — fit to paste where others
 * read it: the home folder and the user's name hidden, a username, a URL and
 * an Organization Id replaced, and each of `aliases` as `<alias>`.
 */
export function fitToPaste(text: string, aliases: readonly string[] = []): string {
  let out = withoutPersonalDetails(text)
    // The punctuation a sentence puts after a URL stays the sentence's.
    .replace(/\bhttps?:\/\/[^\s"'`<>)]+/g, (url) => `<url>${/[.,;:!?]+$/.exec(url)?.[0] ?? ''}`)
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

/** What `sf --version` said of the CLI, where it is, and whether it answers as it should. */
function sfLines(run: VersionRun, location: SfLocation, timeoutMs: number): SfRead {
  const where = location.runs !== undefined ? ` (${fitToPaste(location.runs)})` : '';
  if ('error' in run) {
    const { error } = run;
    if (error instanceof SfNoAnswerError && error.why === 'missing') {
      return {
        answers: false,
        lines: [
          {
            check: 'sf',
            status: 'fix',
            said:
              'The Salesforce CLI (sf) is not installed, or not on the PATH: SandForge reaches ' +
              `every org through it (${SF_CLI_INSTALL_URL}).`,
            fix: INSTALL_SF,
          },
        ],
      };
    }
    if (error instanceof SfNoAnswerError && error.why === 'timeout') {
      return {
        answers: false,
        lines: [
          {
            check: 'sf',
            status: 'fix',
            said: `sf${where} did not say its version within ${Math.round(timeoutMs / 1000)} s.`,
            fix:
              'Run "sf --version" in a terminal: if it takes as long there, look at the proxy ' +
              'it goes through and at what "sf plugins" loads.',
          },
        ],
      };
    }
    if (error instanceof SfNoAnswerError) {
      return {
        answers: false,
        lines: [
          {
            check: 'sf',
            status: 'fix',
            said: `sf${where} ended without an error and printed nothing, through a pipe or to a file.`,
            fix: `${INSTALL_SF}, to install it again`,
          },
        ],
      };
    }
    const why = error instanceof Error ? error.message : String(error);
    return {
      answers: false,
      lines: [
        {
          check: 'sf',
          status: 'fix',
          said: `sf could not be run: ${fitToPaste(firstLineOf(why) ?? why).slice(0, 200)}`,
          fix: INSTALL_SF,
        },
      ],
    };
  }
  const { answer, ms } = run;
  if (answer.failure !== undefined) {
    const said = quoted(answer.stderr) ?? quoted(answer.failure.message) ?? 'no reason given';
    return {
      answers: false,
      lines: [
        {
          check: 'sf',
          status: 'fix',
          said: `"sf --version" failed${where}: ${fitToPaste(said)}`,
          fix: `${INSTALL_SF}, to install it again`,
        },
      ],
    };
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
  const watched = WATCHED_VARIABLES.filter((wanted) =>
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
  const fix = `Give your user write access to it, or set ${JOURNAL_DIR_VARIABLE} to a folder it can write to.`;
  try {
    const found = await stat(dir);
    if (!found.isDirectory()) {
      return {
        check: 'journal',
        status: 'fix',
        said: `${shown} is a file: SandForge keeps its run files in a folder of that name.`,
        fix: `Move the file, or set ${JOURNAL_DIR_VARIABLE} to another folder.`,
      };
    }
  } catch (err: unknown) {
    if (codeOf(err) !== 'ENOENT') {
      return {
        check: 'journal',
        status: 'fix',
        said: `${shown}, where SandForge keeps its run files, cannot be read (${codeOf(err)}).`,
        fix,
      };
    }
    let above = dirname(dir);
    for (;;) {
      try {
        await stat(above);
        break;
      } catch {
        const up = dirname(above);
        if (up === above) break;
        above = up;
      }
    }
    try {
      await access(above, fsConstants.W_OK);
      return {
        check: 'journal',
        status: 'ok',
        said: `SandForge keeps its run files in ${shown}, made by its first run that writes.`,
      };
    } catch (denied: unknown) {
      return {
        check: 'journal',
        status: 'fix',
        said: `SandForge cannot make ${shown}, where it keeps its run files (${codeOf(denied)}).`,
        fix,
      };
    }
  }
  const probe = join(dir, `.doctor-${process.pid}-${Date.now()}`);
  try {
    await writeFile(probe, '', { flag: 'wx', mode: 0o600 });
    await unlink(probe);
    return {
      check: 'journal',
      status: 'ok',
      said: `SandForge keeps its run files in ${shown}, and can write there.`,
    };
  } catch (err: unknown) {
    return {
      check: 'journal',
      status: 'fix',
      said: `SandForge cannot write to ${shown}, where it keeps its run files (${codeOf(err)}).`,
      fix,
    };
  }
}

/**
 * The `sandforge.yaml` of the folder, checked offline as `sandforge env
 * validate` checks it. A refusal quotes the file: off a terminal only its
 * count is said.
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
      status: 'fix',
      said: `The sandforge.yaml of this folder cannot be read (${codeOf(err)}).`,
      fix: validate,
    };
  }
  const { checkEnvFile, documentOf, refusalLine, unsetVariablesOf } =
    await import('./env/envFile.js');
  const invalid = (refusals: readonly string[]): DoctorLine => ({
    check: 'envFile',
    status: 'fix',
    said:
      `The sandforge.yaml of this folder does not validate, ${refusals.length} ` +
      `${refusals.length === 1 ? 'issue' : 'issues'}` +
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
  if ('error' in ended) return `it could not be run (${fitToPaste(ended.error).slice(0, 200)})`;
  const cli = [document?.name, document?.message]
    .filter((word): word is string => typeof word === 'string' && word.trim() !== '')
    .map((word) => fitToPaste(firstLineOf(word) ?? word).slice(0, 200));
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

/** What `sf org list` says of the orgs it holds. */
function orgsRead(run: OrgListRun, shown: boolean): OrgsRead {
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
  const counts: OrgCounts = {
    scratch: 0,
    sandbox: 0,
    developerEdition: 0,
    production: 0,
    unknown: 0,
    noAlias: notListed,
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
        said:
          'sf holds no org a command can name.' +
          noAlias +
          ' Sign in to a sandbox, a scratch org or a Developer Edition org, free at ' +
          'https://developer.salesforce.com/signup.',
        fix: FIRST_LOGIN,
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
    (shown ? '' : ' Their aliases are shown on a terminal only.');
  const writable = counts.scratch + counts.sandbox + counts.developerEdition;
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
  if (writable === 0 && counts.unknown === 0) {
    return {
      line: {
        check: 'orgs',
        status: 'fix',
        said:
          `${held} SandForge writes to none of them: only to a sandbox, a scratch org or a ` +
          'Developer Edition org, free at https://developer.salesforce.com/signup.',
        fix: FIRST_LOGIN,
      },
      under,
      counts,
      aliases: byKind,
    };
  }
  if (writable === 0) {
    return {
      line: {
        check: 'orgs',
        status: 'warn',
        said:
          `${held} sf does not say what ${counts.unknown === 1 ? 'one of them is' : 'some of them are'}: ` +
          'a command that writes reads it first, and refuses a production org.',
      },
      under,
      counts,
      aliases: byKind,
    };
  }
  return { line: { check: 'orgs', status: 'ok', said: held }, under, counts, aliases: byKind };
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

/** What `--org` read of an org, its alias hidden off a terminal. */
async function orgLine(
  alias: string,
  read: OrgReader,
  shown: boolean,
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
    // A refusal of sf names this report, which needs not name itself.
    const message = (err instanceof Error ? err.message : String(err)).replace(
      ` ${doctorSentence()}`,
      '',
    );
    const code = (err as { code?: unknown } | null)?.code;
    const fix =
      code === 'SF_MISSING'
        ? INSTALL_SF
        : code === 'SF_SILENT' || code === 'SF_TIMEOUT'
          ? 'See the line of sf above.'
          : `sf org login web --alias ${shown ? typedWord(alias) : '<alias>'}`;
    return {
      line: {
        check: 'org',
        status: 'fix',
        said: fitToPaste(firstLineOf(message) ?? message, hidden).slice(0, 400),
        fix,
      },
    };
  }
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
  let typed: Awaited<ReturnType<typeof typeTarget>>;
  try {
    typed = await typeTarget(conn);
  } catch (err: unknown) {
    if (organizationRefused(err)) return 'unknown';
    throw err;
  }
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
    readOrg: readOrgKind,
    sfTimeoutMs: SF_READ_TIMEOUT_MS,
    clock: () => Date.now(),
    say: (line) => {
      (asked.json ? process.stderr : process.stdout).write(`${line}\n`);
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
    orgs = orgsRead(run, shown);
    report(orgs.line, orgs.under);
  } else {
    report({
      check: 'orgs',
      status: 'warn',
      said: 'The orgs sf holds were not read: sf did not answer.',
    });
  }

  let read: { alias: string; kind?: OrgKind } | undefined;
  if (asked.org !== undefined) {
    const { line, kind } = await orgLine(asked.org, deps.readOrg, shown);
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
    blocking.length === 0
      ? 'Nothing here blocks a run.'
      : `${blocking.length} ${blocking.length === 1 ? 'line marked fix blocks' : 'lines marked fix block'} a run.`,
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
