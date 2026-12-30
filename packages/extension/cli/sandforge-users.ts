#!/usr/bin/env tsx
/**
 * sandforge-users — set up the users of a sandbox handed back to its testers,
 * a scratch org or a Developer Edition org, without the editor: an address
 * the copy put under `.invalid` asked back, a user activated, frozen or
 * unfrozen, a profile, permission sets, their groups, groups and queues; and
 * take a run back.
 *
 * It is what `sandforge env` runs for a `kind: users` resource, with
 * `--json`, as it runs every other script; and it runs alone. The work is the
 * users module's (`src/modules/users/`): its plan, its run, its removal and
 * its run files. What this script adds is what a command line needs around
 * them, each the one the other scripts already have:
 *
 * - the org typed before anything of it is read, and a production org
 *   refused, whatever the verb: a plan answers of a scratch org, a Developer
 *   Edition org or a sandbox alone, and a production org's users are never
 *   read;
 * - the deliverability probe, read only when a run would ask an address
 *   back, its reading handed to the plan, which holds the gates of the
 *   emails: this script passes the line's acceptances and words none of
 *   them;
 * - what the org runs as a user or a login is written, read as Forge reads
 *   it: `AUTOMATION_NOT_ACCEPTED` unless the line accepts it, as every other
 *   module's command line refuses it;
 *
 *   those three the users module's own (`usersGates.ts`), where the panel
 *   can reach them;
 * - the question before a write, `--yes` in its place;
 * - the requests counted: a plan says what an apply then sends, its own
 *   reads included, and an apply says what it sent.
 *
 * Usage:
 *   pnpm exec tsx packages/extension/cli/sandforge-users.ts plan --org uat --config testers.json
 *   pnpm exec tsx packages/extension/cli/sandforge-users.ts apply --org uat --config testers.json --accept-user-emails --yes
 *   pnpm exec tsx packages/extension/cli/sandforge-users.ts remove --org uat --run 1 --yes
 *
 * Run from the repository root of a checkout, after pnpm install and
 * pnpm build:shared.
 */

import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { Connection } from 'jsforce';
import {
  USERS_MAX,
  USERS_MAX_GROUPS,
  USERS_MAX_PERMISSION_SET_GROUPS,
  USERS_MAX_PERMISSION_SETS,
  usersConfigSchema,
  usersWithDefaults,
  type UsersApplyAnswer,
  type UsersChange,
  type UsersConfigUser,
  type UsersPlanAnswer,
  type UsersRemoveAnswer,
} from '@sandforge/shared';
import { extractErrorMessage } from '../src/core/common/extractErrorMessage.js';
import type { WriteRun } from '../src/modules/audit/auditTrail.js';
import { automationUnreadOf } from '../src/modules/forge/ForgeRunGate.js';
import type { DeliverabilityRead } from '../src/modules/forge/targetDeliverability.js';
import {
  usersAuditObjectsOf,
  usersRemovalAuditObjectsOf,
} from '../src/modules/recovery/recoveryUsers.js';
import { applyUsers } from '../src/modules/users/usersApply.js';
import {
  automationRequestsOf,
  firedEntryWords,
  firedOf,
  gatedPlanAnswerOf,
  planUsersGated,
  reachUsersOrg,
  readUsersAutomation,
  unreadPartWords,
  usersAutomationRefusal,
  writtenByRemoval,
  type UsersAutomationRead,
} from '../src/modules/users/usersGates.js';
import type { UsersOrg } from '../src/modules/users/usersOrg.js';
import type { UsersOrgSummary, UsersRefusal } from '../src/modules/users/usersPlan.js';
import { previewUsersRemoval, removeUsersRun } from '../src/modules/users/usersRemoval.js';
import {
  usersRemovalWritesOf,
  usersWritesOf,
  type UsersWrites,
} from '../src/modules/users/usersWrites.js';
import { ADDRESS_LINK_HOURS } from '../src/modules/users/usersResolve.js';
import {
  USERS_RUN_AT_WORK,
  UsersRunStore,
  defaultUsersStoreRoot,
  type UsersRunRecord,
} from '../src/modules/users/usersRunStore.js';
import { auditCliRun } from './auditTrail.js';
import { SF_ALIAS_RE, unreadArgument, type CommandFlags } from './commandLine.js';
import { DONE_EXIT, FAILED_EXIT, PARTIAL_EXIT, dryRunExit, endWith } from './exitCodes.js';
import { sayCommittedWithHome } from './homeInGit.js';
import { commandOf, nameOf } from './invocation.js';
import { noteRefusal, PRODUCTION_TARGET } from './jsonFailure.js';
import { sayDryRunVerdict } from './dryRunVerdict.js';
import { usersVerdict } from './moduleVerdicts.js';
import { confirm } from './prompt.js';
import { relayedBy } from './relayWords.js';
import { refusedLine, wouldBeRefusedLine } from './runRefused.js';
import { saidLine, saidThrown } from './saidLine.js';
import { loadOrg, makeConn, type SfOrg } from './sfSession.js';
import { onStopSignal, sayInterrupted, stopExitCode, type StopSignal } from './stopSignals.js';
import {
  ACCEPT_STAGING,
  stagedQuestion,
  stagingArgsOf,
  stagingUnconfirmed,
  type StagingArgs,
  type StagingAsk,
} from './stagingGate.js';
import { untypedTargetCode, untypedTargetRefusal, type TypedTarget } from './targetKind.js';
import { holdOutputWhole } from './wholeOutput.js';

const TOOL = 'sandforge-users';

/** The code of a run to replace, or to take back, that this machine does not keep for the org. */
export const USERS_RUN_NOT_FOUND = 'USERS_RUN_NOT_FOUND';

/** The code of a run to replace that another run replaced already. */
export const USERS_RUN_REPLACED = 'USERS_RUN_REPLACED';

export const HELP = `sandforge users — set up the users of a sandbox handed back to its testers, a scratch org
or a Developer Edition org: an address the copy put under .invalid asked back, a user activated,
frozen or unfrozen, a profile, permission sets, permission set groups, groups and queues given;
and undo a run.

It is what sandforge env runs for a users resource of sandforge.yaml, which it applies before
every other resource and undoes after them all; it runs alone as well.

Examples (DEV stands for the sf alias of your org):
  pnpm exec tsx packages/extension/cli/sandforge-users.ts apply --org DEV --config users.json --dry-run
  pnpm exec tsx packages/extension/cli/sandforge-users.ts apply --org DEV --config users.json --yes
  pnpm exec tsx packages/extension/cli/sandforge-users.ts remove --org DEV --run 1 --yes

Usage:
  pnpm exec tsx packages/extension/cli/sandforge-users.ts plan --org <alias> --config <file.json> [options]
  pnpm exec tsx packages/extension/cli/sandforge-users.ts apply --org <alias> --config <file.json> (--dry-run | --yes) [options]
  pnpm exec tsx packages/extension/cli/sandforge-users.ts remove --org <alias> --run <n> [--yes] [options]

  Run from the repository root of a checkout, after pnpm install and
  pnpm build:shared.

Verbs:
  plan      read the org and say, user by user, what a run would change; the
            licenses it takes, the emails Salesforce would send to people, what
            the org runs as users are written, the requests an apply sends, and
            each refusal a run would meet. Nothing is written. Exit 1 when a
            run would be refused
  apply     the plan, then, when nothing refuses it, the writes in this order:
            profiles; deactivations, then activations; freezes and unfreezes;
            the permission set licenses the sets need, then permission sets
            and their groups; groups and queues; the addresses last, so that a
            run stopped before has mailed nobody; then a read of what it
            wrote. The run is kept on this machine as run <n> before its first
            write, and again after each step
  remove    undo run <n>: the memberships, the assignments and the
            permission set licenses it created deleted, each by its id, then each
            freeze, activation and profile put back as it was before the run,
            where the org still holds what the run left. An assignment, a
            license or a membership the user held before is never touched

Required:
  --org <alias>          sf CLI alias of the sandbox, scratch org or Developer
                         Edition org. A production org is refused before
                         anything of it is read, whatever the verb, and nothing
                         lifts it
  --config <file.json>   (plan, apply) the users to set up, as a users resource
                         of sandforge.yaml lists them (below)
  --run <n>              (remove) the run to undo, as apply named it

Options:
  --dry-run              (apply) the plan, nothing written: what the run would
                         change and the requests it would send
  --preview              (remove) what the removal would undo of each user
                         now, what it would keep, and what it would be refused
                         for — what the org runs as the users are put back —,
                         nothing written: what sandforge env reads before it
                         undoes a users resource
  --yes                  (apply, remove) do not ask; without it and with no
                         terminal, stop at the question, exit 2
  --replaces <n>         (plan, apply) the run this one replaces, which
                         sandforge env names: converge from what it held — add
                         what is missing, undo what it added that the
                         config no longer names, put a user it no longer lists
                         back as it was. Never all undone then done again
  --accept-user-emails   (plan, apply) let Salesforce email the people whose
                         address is asked back: the confirmation link, a system
                         email, which leaves under System email only too.
                         USERS_EMAILS_NOT_ACCEPTED, exit 1, without it, as soon
                         as one address is asked
  --accept-emails        (plan, apply) ask addresses back in an org that
                         delivers all email (Setup > Deliverability, read with
                         one line of anonymous Apex that sends nothing), where
                         what runs there emails these people from then on.
                         USERS_EMAILS_OPEN, exit 1, without it; set the org to
                         System email only until the masking is done instead
  --accept-automation    (plan, apply, remove) write although the org runs
                         flows, Apex triggers, processes or workflow rules as a
                         user or a login is written, or could not say what it
                         runs: AUTOMATION_NOT_ACCEPTED, exit 1, nothing
                         written, without it. sandforge env gives it for a
                         resource that says accept: { automation: true }
  --accept-staging       (plan, apply, remove) take accesses back in a sandbox
                         marked Staging in the extension on this machine, which
                         may hold real data: a removal, or a run that takes back
                         what the one it replaces gave. Without it the question
                         says so, and --yes is refused, exit 1
                         (STAGING_UNCONFIRMED), nothing written; plan, --dry-run
                         and --preview say so
  --include-changed      (remove) put back a profile someone changed since the
                         run all the same
  --json                 print the answer as JSON on stdout, every other line on
                         stderr
  -h, --help             show this help and exit

The config, JSON:
  {"defaults": {"email": "restore", "frozen": false},
   "users": [{"username": "jane.qa@acme.com", "permissionSets": ["QA_Tools"], "groups": ["QA_Team"]},
             {"username": "paul.qa@acme.com", "active": true, "profile": "QA Tester"}]}

  users                  1 to ${USERS_MAX}, each username once, whatever its case
  username               production's (jane.qa@acme.com) or the sandbox's whole
                         (jane.qa@acme.com.uat): read as given, then as given
                         followed by .<sandbox>, which must name exactly one user
  email                  restore asks back the address the copy put under
                         .invalid; keep (the default) leaves it
  active, frozen         true or false; absent, left as they are
  profile                Profile.Name, exact, in the org's language for a
                         standard profile
  permissionSets         API names, ${USERS_MAX_PERMISSION_SETS} at most; a set that needs a
                         permission set license the user lacks has it
                         assigned first, counted against its free seats, and
                         taken back after the set
  permissionSetGroups    API names, ${USERS_MAX_PERMISSION_SET_GROUPS} at most
  groups                 DeveloperName of a public group or a queue, ${USERS_MAX_GROUPS} at most
  defaults               the same keys but username; a key a user gives
                         replaces the default's whole, a list included

What it never does: take away an assignment, a membership or a permission set
the config does not name; delete a user, which Salesforce does not do; reset a
password — once an address is restored, its owner asks for one with
"Forgot your password?" on the sandbox's login page; or put an address back
under .invalid. An address asked back is not restored at once: Salesforce
mails a link to it and keeps the old one until the link is clicked
(${ADDRESS_LINK_HOURS} h). The run says it awaits its owner; a later plan reads it restored.

Refused before its first write, exit 1, nothing written: a production org, or
one that will not say what it is; USERS_NO_USER, a username no user has;
USERS_TWO_USERS, one two users have; USERS_NO_RIGHT, a connection without
Manage Users; USERS_SELF, the user connected frozen, deactivated or given
another profile; USERS_LICENSE, more activations or profiles than the licenses
have free, or more permission set licenses than their seats, counted on the
whole plan; USERS_PROFILE_UNKNOWN, USERS_PERMISSION_SET_UNKNOWN,
USERS_GROUP_UNKNOWN, a name the org does not hold, its close names listed;
USERS_TWO_GROUPS, a group name a public group and a queue share;
USERS_PERMISSION_SET_LICENSE, a permission set whose user license the user's
profile does not give, or whose permission set license the org does not list;
USERS_EMAILS_NOT_ACCEPTED, USERS_EMAILS_OPEN,
AUTOMATION_NOT_ACCEPTED and STAGING_UNCONFIRMED, above;
USERS_RUN_NOT_FOUND, a run this machine does not keep for the org (a refreshed
sandbox answers another Organization Id);
USERS_RUN_REPLACED, a run to replace that another run replaced already;
USERS_RUN_AT_WORK, a run to replace, or to undo, that is still writing on
this machine: once it has ended.

Each run is kept in <SANDFORGE_JOURNAL_DIR, or ~/.sandforge>/users/<Organization
Id>/run-<n>.json, its owner's alone and never inside a repository: ids,
usernames, booleans and the names of profiles, permission sets, their licenses
and groups; never an address, never a person's name. In a home folder kept in git
that does not leave ~/.sandforge out, the run says so, with the line to add to
its .gitignore, on stderr and under notes with --json.
The file names each call before it goes: of a run stopped during one, remove
reads in the org what the call gave or set, undoes it with the rest and says
so (cutShort with --json). What it cannot tell the run gave is kept and named,
exit 3: an access the org dates from another time, a call it may still be at.
A run whose org stops answering part way, its session ended among others, or
whose file the disk refuses, stops there, exit 3: it says what it wrote and what
it did not (stopped with --json). --replaces <n> goes on with it, remove --run
<n> takes back what it wrote. What a call whose answer never came back may have
written is said apart, never refused (unanswered with --json): remove reads it.

Exit codes:
  0  plan: a run would go; apply: every user set up, an address awaiting its
     owner included, said; remove: everything put back, or, with --preview, that
     everything would be
  1  refused before its first write, every refusal said (the plan, the dry run
     and the apply alike), or the org could not be reached, or stopped
     answering before the first write
  2  a bad command line or config, or a question with no terminal to answer it
     (give --yes)
  3  partial: the org refused a write the plan took for possible — a license
     taken since, a deactivation it will not do —, the user named in the org's
     code and words, the others set up; a run stopped part way; or a removal
     kept something, said why, or could not tell what a run stopped during a
     call had given; or a --preview of a removal that would end so
  130  Ctrl-C (143 SIGTERM, 129 SIGHUP): the run ends after the step under
     way, its file saying what it holds, for remove to undo
`;

// ─── The line ────────────────────────────────────────────────────────────────

const VERBS = ['plan', 'apply', 'remove'] as const;
type Verb = (typeof VERBS)[number];

/** Every flag the command reads, each verb some of them. */
export const USERS_FLAGS: CommandFlags = {
  words: 1,
  switches: [
    '--dry-run',
    '--yes',
    '--json',
    '--accept-user-emails',
    '--accept-emails',
    '--accept-automation',
    ACCEPT_STAGING,
    '--include-changed',
    '--preview',
  ],
  values: ['--org', '--config', '--run', '--replaces'],
};

const PLAN_FLAGS = [
  '--org',
  '--config',
  '--replaces',
  '--accept-user-emails',
  '--accept-emails',
  '--accept-automation',
  ACCEPT_STAGING,
  '--json',
] as const;

/** The flags each verb reads: any other of the command's is refused for it. */
const VERB_FLAGS: Readonly<Record<Verb, readonly string[]>> = {
  plan: PLAN_FLAGS,
  apply: [...PLAN_FLAGS, '--dry-run', '--yes'],
  remove: [
    '--org',
    '--run',
    '--include-changed',
    '--accept-automation',
    ACCEPT_STAGING,
    '--preview',
    '--yes',
    '--json',
  ],
};

/** What a line asks. */
export interface UsersArgs extends StagingArgs {
  verb: Verb;
  org: string;
  config?: string;
  run?: number;
  replaces?: number;
  dryRun: boolean;
  yes: boolean;
  json: boolean;
  acceptUserEmails: boolean;
  acceptEmails: boolean;
  acceptAutomation: boolean;
  includeChanged: boolean;
  /** remove: what it would be refused for, nothing written. */
  preview: boolean;
}

/** Stop the command, exit 2, before any org is reached. */
function refuseLine(reason: string): never {
  process.stderr.write(`${reason} Nothing was run. Run with --help.\n`);
  process.exit(2);
}

/** A run's number: a whole number from 1. */
function runNumber(flag: string, value: string): number {
  if (!/^[1-9]\d{0,5}$/.test(value)) {
    refuseLine(`${flag} takes a run's number, as apply named it: "${value}" is not one.`);
  }
  return Number(value);
}

/**
 * What the words after the command ask, or the line refused, exit 2: a verb
 * first, then the flags that verb reads, each value after its flag.
 */
export function parseArgs(words: readonly string[]): UsersArgs {
  const [verb] = words;
  if (verb === undefined) refuseLine('Name the verb: plan, apply or remove.');
  if (!(VERBS as readonly string[]).includes(verb)) {
    refuseLine(
      verb.startsWith('-')
        ? `"${verb}" comes before the verb: name plan, apply or remove first.`
        : `"${verb}" is not a verb of ${nameOf(TOOL)}: plan, apply or remove.`,
    );
  }
  const asked = verb as Verb;
  const unread = unreadArgument(words, USERS_FLAGS);
  if (unread !== undefined) refuseLine(unread.replace(/ Nothing was run\.$/, ''));
  const given = new Map<string, string>();
  const on = new Set<string>();
  for (let at = 1; at < words.length; at++) {
    const word = words[at];
    if (USERS_FLAGS.values.includes(word)) {
      if (given.has(word)) refuseLine(`${word} is given twice.`);
      given.set(word, words[at + 1]);
      at++;
    } else on.add(word);
  }
  for (const flag of [...given.keys(), ...on]) {
    if (!VERB_FLAGS[asked].includes(flag)) {
      refuseLine(`${flag} is not read by ${asked}: it reads ${VERB_FLAGS[asked].join(', ')}.`);
    }
  }
  const org = given.get('--org');
  if (org === undefined) refuseLine(`${asked} needs --org <alias>.`);
  if (!SF_ALIAS_RE.test(org)) {
    refuseLine(
      `--org takes an sf alias or a username: "${org}" is neither (letters, digits, _ . @ + ` +
        'and -, not first . @ + or -).',
    );
  }
  const config = given.get('--config');
  if (asked !== 'remove' && config === undefined)
    refuseLine(`${asked} needs --config <file.json>.`);
  const run = given.get('--run');
  if (asked === 'remove' && run === undefined) refuseLine('remove needs --run <n>.');
  const replaces = given.get('--replaces');
  if (asked === 'apply' && on.has('--dry-run') && on.has('--yes')) {
    refuseLine('--dry-run writes nothing and --yes writes: give one of them.');
  }
  if (on.has('--preview') && on.has('--yes')) {
    refuseLine('--preview writes nothing and --yes writes: give one of them.');
  }
  return {
    verb: asked,
    org,
    ...(config !== undefined ? { config } : {}),
    ...(run !== undefined ? { run: runNumber('--run', run) } : {}),
    ...(replaces !== undefined ? { replaces: runNumber('--replaces', replaces) } : {}),
    dryRun: on.has('--dry-run'),
    yes: on.has('--yes'),
    json: on.has('--json'),
    acceptUserEmails: on.has('--accept-user-emails'),
    acceptEmails: on.has('--accept-emails'),
    acceptAutomation: on.has('--accept-automation'),
    ...stagingArgsOf([...on]),
    includeChanged: on.has('--include-changed'),
    preview: on.has('--preview'),
  };
}

/**
 * The users of a config file, each with the defaults it does not override,
 * or the line refused, exit 2, with where the contract refuses it.
 */
export function readConfig(file: string): UsersConfigUser[] {
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch (err: unknown) {
    refuseLine(`--config ${file} could not be read (${extractErrorMessage(err)}).`);
  }
  let document: unknown;
  try {
    document = JSON.parse(text);
  } catch (err: unknown) {
    refuseLine(`--config ${file} is not JSON (${extractErrorMessage(err)}).`);
  }
  const parsed = usersConfigSchema.safeParse(document);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((issue) => {
      const path = issue.path
        .map((part, at) =>
          typeof part === 'number' ? `[${part}]` : `${at === 0 ? '' : '.'}${String(part)}`,
        )
        .join('');
      return path === '' ? issue.message : `${path}: ${issue.message}`;
    });
    refuseLine(`--config ${file}: ${issues.join('; ')}.`);
  }
  return usersWithDefaults(parsed.data);
}

// ─── Words ───────────────────────────────────────────────────────────────────

const KIND_WORDS: Readonly<Record<UsersOrgSummary['kind'], string>> = {
  scratch: 'scratch org',
  developer: 'Developer Edition org',
  sandbox: 'sandbox',
};

/** One change of a user, as a line says it: the same words for a run and its removal. */
export function changeWords(change: UsersChange): string {
  const done = (to: 'added' | 'removed'): string => (to === 'added' ? 'added' : 'taken back');
  switch (change.what) {
    case 'email':
      return 'address asked back';
    case 'active':
      return change.to ? 'activated' : 'deactivated';
    case 'frozen':
      return change.to ? 'frozen' : 'unfrozen';
    case 'profile':
      return `profile ${change.to} in place of ${change.from}`;
    case 'permissionSet':
      return `permission set ${change.name} ${done(change.to)}`;
    case 'permissionSetGroup':
      return `permission set group ${change.name} ${done(change.to)}`;
    case 'permissionSetLicense':
      return `permission set license ${change.name} ${done(change.to)}`;
    case 'group':
      return `${change.type === 'Queue' ? 'queue' : 'group'} ${change.name} ${done(change.to)}`;
  }
}

/** The line of an address asked back, which awaits its owner. */
const AWAITING =
  "address awaiting its owner's confirmation — Salesforce sent the link to it; until it is " +
  `clicked (${ADDRESS_LINK_HOURS} h), the address stays .invalid`;

/** The org a line names: its alias, its kind and its Organization Id. */
function orgWords(org: UsersOrgSummary): string {
  return `${org.alias ?? org.organizationId} (${KIND_WORDS[org.kind]}, ${org.organizationId})`;
}

/** Each refusal a run would meet, as the lines of a plan say it. */
function wouldBeRefusedLines(refusals: readonly UsersRefusal[]): string[] {
  return refusals.map((refusal) => wouldBeRefusedLine(refusal, 'a run now'));
}

// ─── The org ─────────────────────────────────────────────────────────────────

/**
 * Why the command reads nothing of the org: it is a production org. The rule
 * is the guard every command shares (`isProductionTarget`), its words those
 * of `productionTargetRefusal` but for the read-only way out that one names:
 * here no verb reads such an org, a plan included, since a plan answers of a
 * scratch org, a Developer Edition org or a sandbox alone.
 */
export function usersProductionRefusal(alias: string, org: TypedTarget): string {
  const said = org.edition
    ? `IsSandbox false, edition ${org.edition}`
    : 'IsSandbox false, and no edition';
  return (
    `${alias} is a production org (its Organization record says ${said}): ${nameOf(TOOL)} sets ` +
    'up the users of a sandbox, a scratch org or a Developer Edition org, and reads nothing of a ' +
    'production org. Nothing was read or written.'
  );
}

/** The org reached, typed, as the answers name it; and the requests its typing sent. */
interface Reached {
  conn: Connection;
  org: UsersOrg;
  organization: UsersOrgSummary;
  /** The requests sent outside the users module's port: the Organization record's. */
  typingRequests: number;
  /** The user the command writes as, which its entry in the audit trail names by a hash. */
  username: string;
}

/**
 * Reach the org the alias names and type it before anything else is read:
 * a production org, or one that will not say what it is, stops the command,
 * exit 1. Then the user connected, whose username the answers carry.
 */
async function reachOrg(alias: string): Promise<Reached> {
  let sfOrg: SfOrg;
  try {
    sfOrg = await loadOrg(alias);
  } catch (err: unknown) {
    process.stderr.write(`${saidLine(extractErrorMessage(err))}\n`);
    process.exit(FAILED_EXIT);
  }
  const conn = makeConn(sfOrg);
  const reached = await reachUsersOrg(conn, { alias, scratch: sfOrg.scratch === true });
  if (reached.kind === 'untyped') {
    const untyped = untypedTargetRefusal(alias, reached.err, {
      tool: nameOf(TOOL),
      action: 'write',
      readOnly: 'plan',
    });
    noteRefusal(untypedTargetCode(reached.err), untyped);
    process.stderr.write(`${saidLine(untyped)}\n`);
    process.exit(FAILED_EXIT);
  }
  if (reached.kind === 'production') {
    const production = usersProductionRefusal(alias, reached.typed);
    noteRefusal(PRODUCTION_TARGET, production);
    process.stderr.write(`${saidLine(production)}\n`);
    process.exit(FAILED_EXIT);
  }
  if (reached.kind === 'otherSession') {
    process.stderr.write(
      `The session sf gave for ${alias} is of ${reached.sessionOrganizationId}, and its Organization ` +
        `record says ${reached.typed.id}: nothing was read or written. Sign in to ${alias} again with sf.\n`,
    );
    process.exit(FAILED_EXIT);
  }
  return {
    conn,
    org: reached.org,
    organization: reached.organization,
    typingRequests: reached.typingRequests,
    username: sfOrg.username,
  };
}

/**
 * Add a run of the users, or its removal, to this machine's audit trail, as
 * the Back into service page records its own: by the org's Organization Id,
 * in counts per object and the run's number, never a username or an
 * address. A run and a removal from a terminal wrote to the org and left no
 * entry: Reports, Home and `sandforge audit` said nothing of them.
 */
function auditUsersRun(
  reached: Pick<Reached, 'organization' | 'username'>,
  alias: string,
  run: Pick<WriteRun, 'action' | 'outcome' | 'objects' | 'details'>,
): void {
  auditCliRun(
    {
      ...run,
      module: 'recovery',
      operationId: `users-${run.action === 'users_apply' ? 'run' : 'removal'}-${randomUUID()}`,
      orgId: reached.organization.organizationId,
    },
    { target: { alias, username: reached.username } },
  );
}

/** The store of the runs, outside any repository; a store inside one stops the command, exit 1. */
function storeOf(): UsersRunStore {
  try {
    return new UsersRunStore({ root: defaultUsersStoreRoot() });
  } catch (err: unknown) {
    process.stderr.write(`${saidLine(extractErrorMessage(err))} Nothing was read or written.\n`);
    process.exit(FAILED_EXIT);
  }
}

// ─── What the org runs as users are written ──────────────────────────────────

/** The lines a plan, or a removal, says of what the org runs as it writes. */
function automationLines(read: UsersAutomationRead, alias: string, writes: string): string[] {
  if (read.kind === 'none') {
    return ['automation: none read: this run writes no user and no login'];
  }
  if (read.kind === 'unread') {
    return [`automation: what ${alias} runs as ${writes} could not be read (${read.reason})`];
  }
  const fired = firedOf(read);
  const unread = automationUnreadOf(read.automation);
  if (fired.length === 0 && unread.length === 0) {
    return [`automation: ${alias} runs nothing as ${writes}`];
  }
  return [
    ...(fired.length > 0 ? [`automation: ${alias} runs as ${writes}:`] : []),
    ...fired.map((entry) => `  ${firedEntryWords(entry)}`),
    ...unread.map(
      ({ part, reason }) => `  ${unreadPartWords(part)} of ${alias} could not be read: ${reason}`,
    ),
  ];
}

// ─── The deliverability ──────────────────────────────────────────────────────

/** The line a plan says of the probe's reading. */
function deliverabilityLine(read: DeliverabilityRead, alias: string): string {
  const { reading } = read;
  if ('unread' in reading) return `deliverability: not read (${reading.unread})`;
  return reading.level === 'all'
    ? `deliverability: All email — what runs in ${alias} emails the addresses its records hold`
    : 'deliverability: closed — System email only or No access: what runs there emails nobody. ' +
        'Which of the two, no API says.';
}

// ─── The verbs ───────────────────────────────────────────────────────────────

/** Say a line: on stdout, or on stderr under --json, where stdout carries the answer alone. */
function sayer(json: boolean): (line: string) => void {
  return (line) => (json ? process.stderr : process.stdout).write(`${saidLine(line)}\n`);
}

function printAnswer(answer: UsersPlanAnswer | UsersApplyAnswer | UsersRemoveAnswer): void {
  process.stdout.write(`${JSON.stringify(answer, null, 2)}\n`);
}

/** A plan refused before anything of the users was read: no user, no request to come. */
function refusedPlan(
  organization: UsersOrgSummary,
  refusal: UsersRefusal,
  sent: number,
): UsersPlanAnswer {
  return {
    org: organization,
    users: [],
    emailsToPeople: 0,
    apiRequests: sent,
    refusals: [refusal],
  };
}

/** The run `--replaces` names, or why it cannot be replaced. */
async function replacedRun(
  store: UsersRunStore,
  organizationId: string,
  run: number,
): Promise<{ record: UsersRunRecord } | { refusal: UsersRefusal }> {
  const kept = await store.readNow(organizationId, run);
  if (!kept) {
    return {
      refusal: {
        code: USERS_RUN_NOT_FOUND,
        message:
          `--replaces ${run}: this machine keeps no run of that number for this org, whose ` +
          `Organization Id is ${organizationId}: a sandbox refreshed since answers another, and what ` +
          'its runs set up was deleted by the refresh. Plan without --replaces to set the users up anew',
      },
    };
  }
  // Taken over half way, it would go on giving what no run holds then.
  if (kept.atWork) {
    return {
      refusal: {
        code: USERS_RUN_AT_WORK,
        message: `run ${run} is still writing: replace it once it has ended`,
      },
    };
  }
  const replacing = (await store.list(organizationId)).find((each) => each.replaces === run);
  if (replacing) {
    return {
      refusal: {
        code: USERS_RUN_REPLACED,
        message:
          `run ${run} was replaced by run ${replacing.run}, which holds what it set up: ` +
          `--replaces ${replacing.run}`,
      },
    };
  }
  return { record: kept.record };
}

/** The lines of a plan. */
function planLines(
  answer: UsersPlanAnswer,
  extra: { deliverability?: DeliverabilityRead; automation: UsersAutomationRead; sent: number },
  args: UsersArgs,
): string[] {
  const alias = args.org;
  const lines = [`plan of the users of ${orgWords(answer.org)}`];
  const refusals = answer.refusals ?? [];
  // A refusal names a user by the username the file gave.
  const refusedFor = (user: UsersPlanAnswer['users'][number]): boolean =>
    refusals.some((refusal) =>
      [user.username, user.given].some(
        (name) => name !== undefined && name.toLowerCase() === refusal.username?.toLowerCase(),
      ),
    );
  for (const user of answer.users) {
    const who =
      user.given !== undefined ? `${user.username} (${user.given} in the config)` : user.username;
    let what: string;
    if (user.userId === undefined) what = 'no single user has this username (below)';
    else if (user.changes.length > 0 && refusals.length > 0) {
      // A refusal holds for the run, whoever it names: no change is made, and
      // none reads as made. Run for real, the seats of a license short for
      // three users read "… added" for each, just above the refusal.
      what = refusedFor(user)
        ? 'nothing planned: a run now would be refused for this user (below)'
        : 'nothing planned: a run now would be refused (below)';
    } else if (user.changes.length > 0) what = user.changes.map(changeWords).join(', ');
    else if (user.address === 'awaiting') {
      what = "its address asked back by an earlier run, awaiting its owner's click";
    } else if (refusedFor(user)) {
      // What the file asks of it could not all be planned: never nothing to do.
      what = 'nothing planned: a run now would be refused for this user (below)';
    } else if (refusals.length > 0) what = 'as the config says already';
    else what = 'as the config says already: nothing to do';
    lines.push(`  ${who}: ${what}`);
  }
  for (const note of answer.notes ?? []) lines.push(note);
  if (answer.licenses !== undefined) {
    lines.push(
      `licenses: ${answer.licenses
        .map(
          (license) =>
            `${license.permissionSetLicense ? 'permission set license ' : ''}${license.name} ` +
            `${license.used} of ${license.total} used, ${license.toUse} more`,
        )
        .join('; ')}`,
    );
  }
  if (answer.emailsToPeople > 0) {
    lines.push(
      `emails to people: ${answer.emailsToPeople}, the confirmation of each address asked back, ` +
        'a system email, which leaves under System email only too' +
        (args.acceptUserEmails ? '; accepted (--accept-user-emails)' : ''),
    );
  }
  if (extra.deliverability !== undefined)
    lines.push(deliverabilityLine(extra.deliverability, alias));
  lines.push(...automationLines(extra.automation, alias, 'users are written'));
  lines.push(
    `API requests: ${extra.sent} sent by this plan; an apply sends about ${answer.apiRequests}`,
  );
  lines.push(...wouldBeRefusedLines(answer.refusals ?? []));
  return lines;
}

/**
 * What a run or a removal came to take back and found gone already. Salesforce
 * takes a permission set license back with the last set that needs it; any
 * other access, someone took back before the run came to it.
 */
function goneWords(change: UsersChange): string {
  return change.what === 'permissionSetLicense'
    ? `${changeWords(change)} by the org already, with the last permission set that needed it`
    : `${changeWords(change)} already: the org no longer held it`;
}

/** The kinds of change a run makes, as the lines of one stopped count them. */
const KIND_NAMES: Record<UsersChange['what'], string> = {
  email: 'address(es) asked back',
  active: 'activation(s)',
  frozen: 'freeze(s)',
  profile: 'profile(s)',
  permissionSet: 'permission set(s)',
  permissionSetGroup: 'permission set group(s)',
  permissionSetLicense: 'permission set license(s)',
  group: 'group(s) or queue(s)',
};

/** Changes counted per kind, in the order they come: `10 permission set(s), 2 profile(s)`. */
function countedByKind(changes: readonly UsersChange[]): string {
  const counts = new Map<UsersChange['what'], number>();
  for (const change of changes) counts.set(change.what, (counts.get(change.what) ?? 0) + 1);
  return [...counts].map(([what, count]) => `${count} ${KIND_NAMES[what]}`).join(', ');
}

/** The changes whose call was out when its answer was lost: the org may hold them. */
function unansweredOf(users: UsersApplyAnswer['users']): UsersChange[] {
  return users.flatMap((user) =>
    (user.refused ?? []).filter((row) => row.unanswered).map((row) => row.change),
  );
}

/** What a change that did not go through says: refused, never answered for, or not sent. */
function notDoneWords(row: NonNullable<UsersApplyAnswer['users'][number]['refused']>[number]) {
  const change = changeWords(row.change);
  if (row.unanswered) return `no answer to ${change}: ${row.code} ${row.message}`;
  if (row.code === 'NOT_SENT') return `${change}, ${row.message}`;
  return `refused ${change}: ${row.code} ${row.message}`;
}

/** What a run stopped before its end says: why, what it wrote or may have, what it did not come to, and the way on. */
function stoppedLines(answer: UsersApplyAnswer): string[] {
  const { stopped } = answer;
  if (stopped === undefined) return [];
  const why = {
    session: `the session of the org ended (${stopped.reason})`,
    org: `the org stopped answering (${stopped.reason})`,
    runFile: `its file on this machine could not be written (${stopped.reason})`,
  }[stopped.cause];
  if (stopped.left.length === 0) {
    return [`nothing was left to send, but ${why}: its file may not say how the run ended`];
  }
  const wrote = countedByKind(answer.users.flatMap((user) => user.done));
  const maybe = countedByKind(unansweredOf(answer.users));
  const left = stopped.left.map(({ what, count }) => `${count} ${KIND_NAMES[what]}`).join(', ');
  return [
    `stopped before its end: ${why}`,
    ...(wrote !== '' || maybe === '' ? [`  written: ${wrote === '' ? 'nothing' : wrote}`] : []),
    ...(maybe !== '' ? [`  may have been written, no answer came back: ${maybe}`] : []),
    `  not written: ${left}`,
    `gone on with by: the same line with --replaces ${answer.run}, which writes what is left`,
  ];
}

/** The lines of a run. */
function applyLines(answer: UsersApplyAnswer, alias: string): string[] {
  const lines = [`run ${answer.run} of the users of ${orgWords(answer.org)}: ${answer.status}`];
  for (const user of answer.users) {
    const done = user.done.filter((change) => change.what !== 'email');
    if (done.length > 0) lines.push(`  ${user.username}: ${done.map(changeWords).join(', ')}`);
    if (user.address === 'awaiting' && user.done.some((change) => change.what === 'email')) {
      lines.push(`  ${user.username}: ${AWAITING}`);
    }
    if (user.address === 'restored' && user.done.some((change) => change.what === 'email')) {
      lines.push(`  ${user.username}: address restored`);
    }
    for (const gone of user.alreadyGone ?? []) lines.push(`  ${user.username}: ${goneWords(gone)}`);
    for (const refused of user.refused ?? []) {
      lines.push(`  ${user.username}: ${notDoneWords(refused)}`);
    }
    if (
      user.done.length === 0 &&
      (user.refused ?? []).length === 0 &&
      (user.alreadyGone ?? []).length === 0 &&
      (answer.stopped?.left ?? []).length === 0
    ) {
      lines.push(`  ${user.username}: nothing to do`);
    }
  }
  if (answer.notReadBack !== undefined) {
    lines.push(
      `the users were not read again once written (${answer.notReadBack}): each write is as the ` +
        'org answered it, and the next plan reads them',
    );
  }
  lines.push(...stoppedLines(answer));
  lines.push(`undone by: ${commandOf('users')} remove --org ${alias} --run ${answer.run} --yes`);
  lines.push(`API requests: ${answer.apiRequests}`);
  return lines;
}

/** The lines of what a removal would take back now, before it is asked or as a preview says it. */
function removalPreviewLines(answer: UsersRemoveAnswer, alias: string): string[] {
  const lines = [`removal of run ${answer.run} of the users of ${alias}, as the org stands now:`];
  for (const user of answer.users) {
    lines.push(
      `  ${user.username}: ${user.toUndo ? user.toUndo.map(changeWords).join(', ') : 'nothing to put back'}`,
    );
    for (const kept of user.kept ?? []) {
      lines.push(`  ${user.username}: would leave out ${changeWords(kept.change)}: ${kept.why}`);
    }
  }
  if (answer.cutShort !== undefined) lines.push(`  ${answer.cutShort}`);
  return lines;
}

/** The most changes kept the last line of a preview names; each is on a line of its own above. */
const KEPT_NAMED = 5;

/**
 * What a preview nothing refuses ends on: that the run can be undone, and,
 * as the removal it reads for would end partial, how much of it that removal
 * would keep, and why.
 */
function removalPreviewEnd(answer: UsersRemoveAnswer, alias: string): string {
  const can = `Run ${answer.run} of the users of ${alias} can be undone`;
  if (answer.status === 'success') return `${can}. Nothing was written.`;
  const kept = answer.users.flatMap((user) =>
    (user.kept ?? []).map((each) => `${user.username}: ${changeWords(each.change)}: ${each.why}`),
  );
  const more = kept.length - KEPT_NAMED;
  const named = [
    ...kept.slice(0, KEPT_NAMED),
    ...(more > 0 ? [`and ${more} more, said above`] : []),
  ];
  const why =
    kept.length > 0
      ? `${kept.length} change(s) would be kept (${named.join('; ')})`
      : 'what the run gave cannot all be told, as said above';
  return (
    `${can}, in part. Nothing was written. A removal now would end partial` +
    `${relayedBy() === undefined ? ', exit 3' : ''}: ${why}`
  );
}

/** The lines of a removal. */
function removeLines(answer: UsersRemoveAnswer, alias: string): string[] {
  const lines = [`removal of run ${answer.run} of the users of ${alias}: ${answer.status}`];
  for (const user of answer.users) {
    lines.push(
      `  ${user.username}: ${user.undone.length > 0 ? user.undone.map(changeWords).join(', ') : 'nothing put back'}`,
    );
    for (const gone of user.alreadyGone ?? []) lines.push(`  ${user.username}: ${goneWords(gone)}`);
    for (const kept of user.kept ?? []) {
      lines.push(`  ${user.username}: kept ${changeWords(kept.change)}: ${kept.why}`);
    }
  }
  if (answer.cutShort !== undefined) lines.push(`  ${answer.cutShort}`);
  if (answer.notKept !== undefined) {
    lines.push(
      `the run's file could not say this removal (${answer.notKept}): what is above is done; ` +
        'once the file can be written, the same line again finds it gone and says so there',
    );
  }
  for (const refusal of answer.refusals ?? []) lines.push(refusedLine(refusal));
  lines.push(`API requests: ${answer.apiRequests}`);
  return lines;
}

/** The exit code of a run or a removal, from how it ended. */
function statusExit(status: UsersApplyAnswer['status'], stopped: StopSignal | undefined): number {
  if (status === 'cancelled') return stopExitCode(stopped ?? 'SIGINT');
  if (status === 'partial') return PARTIAL_EXIT;
  if (status === 'failure') return FAILED_EXIT;
  return DONE_EXIT;
}

/** Hear Ctrl-C as a stop after the step under way, and say so. */
function stopAfterStep(): {
  signal: AbortSignal;
  stopped: () => StopSignal | undefined;
  release: () => void;
} {
  const controller = new AbortController();
  let stopped: StopSignal | undefined;
  const release = onStopSignal((signal) => {
    stopped = signal;
    sayInterrupted('the run ends after the step under way, its file saying what it holds', signal);
    controller.abort();
  });
  return { signal: controller.signal, stopped: () => stopped, release };
}

/** What Production Guard is asked, on the page, of what a run or a removal writes. */
function askOf(args: UsersArgs, organizationId: string, writes: UsersWrites): StagingAsk {
  return {
    act: 'accesses',
    target: args.org,
    organizationId,
    deletes: writes.removed,
    others: Math.max(writes.updated, writes.added),
    ...(args.acceptStaging ? { acceptStaging: true } : {}),
  };
}

/** plan, and apply: see the verbs of {@link HELP}. */
async function planOrApply(
  args: UsersArgs,
  users: readonly UsersConfigUser[],
  typed: readonly string[],
): Promise<void> {
  const say = sayer(args.json);
  const reached = await reachOrg(args.org);
  const { conn, org, organization } = reached;
  const store = storeOf();

  const sentSoFar = (more: number): number => reached.typingRequests + org.requests() + more;
  let previous: UsersRunRecord | undefined;
  if (args.replaces !== undefined) {
    const replaced = await replacedRun(store, organization.organizationId, args.replaces);
    if ('refusal' in replaced) {
      const answer = refusedPlan(organization, replaced.refusal, sentSoFar(0));
      say(`plan of the users of ${orgWords(organization)}`);
      process.stderr.write(`${refusedLine(replaced.refusal)}\n`);
      if (args.json) printAnswer(answer);
      endWith(FAILED_EXIT);
      return;
    }
    previous = replaced.record;
  }

  const gated = await planUsersGated({
    conn,
    org,
    orgName: args.org,
    users,
    ...(previous ? { previous } : {}),
    acceptUserEmails: args.acceptUserEmails,
    acceptEmails: args.acceptEmails,
    acceptAutomation: args.acceptAutomation,
  });
  const { deliverability, automation } = gated;
  const sent = sentSoFar(gated.outsideRequests);
  // An apply sends all this plan sent, then reads the users again before its
  // first write, then writes: what the plan's answer says it sends.
  const planned = gatedPlanAnswerOf(gated, organization, sent);
  const staged = await stagingUnconfirmed(
    askOf(args, organization.organizationId, usersWritesOf(planned)),
  );
  // Put in the question where one is asked: a refusal of every other line.
  const asks = args.verb === 'apply' && !args.dryRun && !args.yes;
  const answer: UsersPlanAnswer =
    staged === undefined || asks
      ? planned
      : { ...planned, refusals: [...(planned.refusals ?? []), staged] };
  const refusals = answer.refusals ?? [];

  for (const line of planLines(
    answer,
    { ...(deliverability ? { deliverability } : {}), automation, sent },
    args,
  )) {
    say(line);
  }

  if (args.verb === 'plan' || args.dryRun) {
    // Relayed, the verdict below is not said: its reader runs another line.
    if (args.dryRun && relayedBy() !== undefined) say('a dry run: nothing was written');
    if (args.json) printAnswer(answer);
    sayDryRunVerdict(usersVerdict(typed, args.org, answer), say);
    endWith(dryRunExit(refusals));
    return;
  }

  if (refusals.length > 0) {
    for (const refusal of refusals) process.stderr.write(`${refusedLine(refusal)}\n`);
    process.stderr.write('Nothing was written.\n');
    if (args.json) printAnswer(answer);
    endWith(FAILED_EXIT);
    return;
  }

  const changing = answer.users.filter((user) => user.changes.length > 0).length;
  if (!args.yes) {
    const question =
      `Set up ${changing} user${changing === 1 ? '' : 's'} of ${args.org} as above` +
      (answer.emailsToPeople > 0
        ? `, Salesforce emailing ${answer.emailsToPeople} ${answer.emailsToPeople === 1 ? 'person' : 'people'}?`
        : '?');
    if (!(await confirm(stagedQuestion(staged, args.org, question)))) {
      say('Nothing was written.');
      return;
    }
  }

  const kept = sayCommittedWithHome(store.root);
  const stop = stopAfterStep();
  let outcome: Awaited<ReturnType<typeof applyUsers>>;
  try {
    outcome = await applyUsers({
      org,
      organization,
      users,
      store,
      signal: stop.signal,
      ...gated.options,
    });
  } catch (err: unknown) {
    // Failed before its first write: stopped later, a run answers what it wrote.
    auditUsersRun(reached, args.org, { action: 'users_apply', outcome: 'failure' });
    throw err;
  } finally {
    stop.release();
  }

  if (outcome.kind === 'refused') {
    // The org changed between the plan's read and the run's: refused as the plan refuses.
    const again = outcome.plan;
    for (const refusal of again.refusals ?? []) process.stderr.write(`${refusedLine(refusal)}\n`);
    process.stderr.write('The org changed since the plan read it. Nothing was written.\n');
    if (args.json) printAnswer(again);
    endWith(FAILED_EXIT);
    return;
  }
  const notes = [...(answer.notes ?? []), ...(kept !== undefined ? [kept] : [])];
  const applied: UsersApplyAnswer = {
    ...outcome.answer,
    apiRequests: sentSoFar(gated.outsideRequests),
    ...(notes.length > 0 ? { notes } : {}),
  };
  auditUsersRun(reached, args.org, {
    action: 'users_apply',
    outcome: applied.status,
    objects: usersAuditObjectsOf(applied),
    details: { run: applied.run, emailsToPeople: applied.emailsToPeople },
  });
  for (const line of applyLines(applied, args.org)) say(line);
  if (args.json) printAnswer(applied);
  endWith(statusExit(applied.status, stop.stopped()));
}

/** remove: see the verbs of {@link HELP}. */
async function remove(args: UsersArgs): Promise<void> {
  const say = sayer(args.json);
  const run = args.run ?? 0;
  const reached = await reachOrg(args.org);
  const { conn, org, organization } = reached;
  const store = storeOf();
  let automation: UsersAutomationRead = { kind: 'none' };

  // A run this machine keeps, ended, and none has replaced: what the org runs
  // as it is put back is read. Any other is refused by the read of what goes,
  // before it reads a user, with nothing asked.
  const kept = await store.readNow(organization.organizationId, run);
  const record = kept?.atWork === true ? undefined : kept?.record;
  const replaced =
    record !== undefined &&
    (await store.list(organization.organizationId)).some((each) => each.replaces === run);
  let refused: UsersRefusal | undefined;
  let staged: UsersRefusal | undefined;
  if (record !== undefined && !replaced) {
    automation = await readUsersAutomation(conn, args.org, writtenByRemoval(record));
    refused = usersAutomationRefusal(
      automation,
      args.org,
      'users are put back',
      args.acceptAutomation,
      'removal',
    );
    if (automation.kind !== 'none') {
      for (const line of automationLines(automation, args.org, 'users are put back')) say(line);
    }
    staged = await stagingUnconfirmed(
      askOf(args, organization.organizationId, usersRemovalWritesOf(record)),
    );
    // Staging: refused with --yes, said by a preview, and put in the question of a terminal.
    const stops = [refused, args.yes ? staged : undefined].filter((each) => each !== undefined);
    if (stops.length > 0 && !args.preview) {
      const answer: UsersRemoveAnswer = {
        org: organization,
        run,
        status: 'failure',
        users: [],
        apiRequests: reached.typingRequests + org.requests() + automationRequestsOf(automation),
        refusals: stops,
      };
      for (const refusal of stops) process.stderr.write(`${refusedLine(refusal)}\n`);
      if (args.json) printAnswer(answer);
      endWith(FAILED_EXIT);
      return;
    }
  }

  // What goes, read and said before anything does: all a preview does, and
  // what the question asks about.
  if (!args.yes) {
    const { preview, ...found } = await previewUsersRemoval({
      org,
      organization,
      store,
      run,
      includeChanged: args.includeChanged,
    });
    const refusals = [
      ...(found.refusals ?? []),
      ...[refused, args.preview ? staged : undefined].filter((each) => each !== undefined),
    ];
    if (args.preview || refusals.length > 0) {
      const answer: UsersRemoveAnswer = {
        ...found,
        status: refusals.length > 0 ? 'failure' : found.status,
        apiRequests: reached.typingRequests + org.requests() + automationRequestsOf(automation),
        ...(refusals.length > 0 ? { refusals } : {}),
        ...(args.preview ? { preview } : {}),
      };
      if (!args.preview) for (const line of removeLines(answer, args.org)) say(line);
      else {
        if (answer.users.length > 0) {
          for (const line of removalPreviewLines(answer, args.org)) say(line);
        }
        for (const refusal of refusals) process.stderr.write(`${refusedLine(refusal)}\n`);
        if (refusals.length === 0) say(removalPreviewEnd(answer, args.org));
      }
      if (args.json) printAnswer(answer);
      endWith(dryRunExit(refusals, statusExit(found.status, undefined)));
      return;
    }
    for (const line of removalPreviewLines(found, args.org)) say(line);
    const question = `Undo run ${run} of the users of ${args.org} as above?`;
    if (!(await confirm(stagedQuestion(staged, args.org, question)))) {
      say('Nothing was written.');
      return;
    }
  }

  const stop = stopAfterStep();
  let removed: UsersRemoveAnswer;
  try {
    removed = await removeUsersRun({
      org,
      organization,
      store,
      run,
      includeChanged: args.includeChanged,
      signal: stop.signal,
    });
  } finally {
    stop.release();
  }
  const answer: UsersRemoveAnswer = {
    ...removed,
    apiRequests: reached.typingRequests + org.requests() + automationRequestsOf(automation),
  };
  // A removal refused before it read a user wrote nothing, and is no run.
  if (answer.users.length > 0) {
    auditUsersRun(reached, args.org, {
      action: 'cleanup_delete',
      outcome: answer.status,
      objects: usersRemovalAuditObjectsOf(answer),
      details: { run: answer.run },
    });
  }
  for (const line of removeLines(answer, args.org)) say(line);
  if (args.json) printAnswer(answer);
  endWith(statusExit(answer.status, stop.stopped()));
}

/**
 * Run what the line asks: its help, a plan, a run or a removal.
 *
 * @param argv - The whole line, runtime and this file first.
 */
export async function main(argv: string[] = process.argv): Promise<void> {
  const words = argv.slice(2);
  if (words.includes('--help') || words.includes('-h')) {
    process.stdout.write(HELP);
    return;
  }
  const args = parseArgs(words);
  if (args.verb === 'remove') {
    await remove(args);
    return;
  }
  await planOrApply(args, readConfig(args.config ?? ''), words);
}

// Only when run as a script: importing the module must start nothing.
if (/sandforge-users\.[cm]?[jt]s$/.test(process.argv[1] ?? '')) {
  holdOutputWhole();
  main()
    .then(() => process.exit(process.exitCode ?? 0))
    .catch((err: unknown) => {
      process.stderr.write(`${saidThrown(err, { stack: true })}\n`);
      process.exit(FAILED_EXIT);
    });
}
