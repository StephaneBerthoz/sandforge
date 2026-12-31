#!/usr/bin/env node
/* eslint-disable no-console */
/**
 * sandforge-cleanup — bulk delete records the current user created on a
 * target sandbox in the `--since` window, whether or not a clone wrote them.
 * Practical companion to `sandforge-clone` so dev sandboxes don't fill up
 * with leftover test data after iterative runs.
 *
 * Strategy:
 *   1. Resolve the running user's Id on the target via `sf org display`.
 *   2. For each object the user requests (default: a small whitelist of
 *      common Forge clone targets), run
 *        SELECT Id FROM Object
 *        WHERE CreatedDate >= <since> AND CreatedById = <user>
 *      with an optional LIMIT cap.
 *   3. Read what the target runs as those records go — its flows, Apex
 *      triggers, processes and workflow rules on delete —, the emails that
 *      sends and whether it delivers them, as every other module's command
 *      line reads it, and refuse unless it was accepted.
 *   4. Bulk-delete the matched IDs via `conn.sobject(...).destroy(ids)`.
 *
 * Runs from a checkout of the repository, at its root, after `pnpm install`
 * and `pnpm build:shared`.
 *
 * Usage:
 *   pnpm exec tsx packages/extension/cli/sandforge-cleanup.ts \
 *     --target <alias> [--since today|yesterday|last_n_days:N]
 *     [--objects A,B,C] [--max <n>] [--dry-run] [--json]
 *
 * Example:
 *   pnpm exec tsx packages/extension/cli/sandforge-cleanup.ts \
 *     --target TARGET-DEV --since today --dry-run
 */
import { assertSoqlIdentifier, sanitizeSoqlValue } from '../src/core/common/soqlValidator.js';
import { whatTheWriteLeft } from '../src/core/common/thrownWrite.js';
import { queryAllPages } from '../src/modules/forge/queryAllPages.js';
import {
  heldLines,
  heldRecords,
  refusedLines,
  type HeldRecords,
  type RefusedRecord,
} from './cleanupHolders.js';
import { orgSession } from '../src/modules/dataops/RecordRemoval.js';
import { elapsedSince } from './elapsedSince.js';
import { loadOrg, makeConn } from './sfSession.js';
import { sayDryRunVerdict } from './dryRunVerdict.js';
import { cleanupVerdict } from './moduleVerdicts.js';
import { refuseProductionTarget, targetRefusal, typeTarget } from './targetKind.js';
import { SF_ALIAS_RE, refuseUnreadArguments, type CommandFlags } from './commandLine.js';
import { dryRunExit, endWith } from './exitCodes.js';
import { holdOutputWhole } from './wholeOutput.js';
import type {
  DataOpsAutomationAnswer,
  DataOpsWriteAccord,
  MutedAutomation,
} from '@sandforge/shared';
import {
  accordOf,
  dataOpsAutomationHelp,
  DATAOPS_AUTOMATION_SWITCHES,
  wouldBeRefusedLines,
} from './dataOpsAutomationCli.js';
import { lostSessionFirst } from './lostSession.js';
import { refusedJson, refusedLine, wouldBeRefusedJson } from './runRefused.js';
import {
  dataOpsAutomationOrgOf,
  holdDataOpsMute,
  readDataOpsAct,
} from '../src/modules/dataops/dataOpsAutomation.js';
import { muteLines, type HeldMute } from '../src/modules/forge/AutomationMuteLease.js';
import {
  TargetAutomationReader,
  targetAutomationQueries,
} from '../src/modules/forge/TargetAutomationReader.js';
import { isArticleVersionObject } from '../src/core/common/articleReads.js';
import { leftWithWhatItHangsFrom } from '../src/core/common/changedSinceSent.js';
import { refusalWords } from '../src/core/common/refusalWords.js';
import { KeptAbove } from '../src/core/removal/keptAbove.js';
import {
  emailNobodyDeletes,
  emailsSaidOnce,
  refusedForAnUnknown,
  sentApart,
  undeletableEmailsOf,
  UNKNOWN_EXCEPTION,
  type ApartHooks,
} from '../src/core/removal/undeletableEmails.js';
import { unlessChanged, whenAndWho } from '../src/core/removal/unlessChanged.js';
import { ARTICLES_NOT_CLEANED } from '../src/modules/seed/articleRemoval.js';
import { forgetCallsDone, namesOf } from '../src/modules/sync/callsDone.js';
import { CallsOut } from '../src/modules/sync/callsOut.js';
import { auditCleanupRun } from './cleanupAudit.js';
import { saidLine, saidLines, saidThrown } from './saidLine.js';
import {
  ACCEPT_STAGING,
  stagingArgsOf,
  stagingStop,
  stagingUnconfirmed,
  type StagingArgs,
  type StagingAsk,
} from './stagingGate.js';

/** SF user/record ID. */
const SF_ID_RE = /^[A-Za-z0-9]{15}([A-Za-z0-9]{3})?$/;
/** An ISO date, as `--since` takes one. */
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Standard objects only, deepest child first.
 *
 * This list used to carry six custom objects from one org's data model. A
 * default is a suggestion to every user, and a `__c` from someone else's org
 * is a suggestion nobody can act on — besides publishing that org's schema.
 * Pass `--objects` to clean custom objects.
 *
 * Industry-cloud objects (InsurancePolicy and its coverages) are left out for
 * the same reason: they exist only in orgs with that data model, and there a
 * default sweep would delete policies the user created by hand that day. Name
 * them in `--objects` when a clone wrote them.
 */
const DEFAULT_OBJECTS = [
  'CaseComment',
  'EmailMessage',
  'Asset',
  'Contract',
  'Case',
  'Contact',
  'Account',
];

interface CliArgs extends StagingArgs {
  target: string;
  since: string;
  /** `since` as the SOQL date literal it was validated into. */
  sinceSoql: string;
  objects: string[];
  max: number;
  dryRun: boolean;
  /** Print what became of each object as JSON on stdout, every other line on stderr. */
  json: boolean;
  /** What the line accepts of what the target runs as it deletes, and the mute it asks for. */
  accord: DataOpsWriteAccord;
}

const HELP = `sandforge cleanup — Bulk delete records you created on a sandbox in the
--since window, whether or not a clone wrote them. Preview with --dry-run and
narrow with --objects before deleting.

Examples (DEV stands for the sf alias of your org):
  pnpm exec tsx packages/extension/cli/sandforge-cleanup.ts --target DEV --dry-run
  pnpm exec tsx packages/extension/cli/sandforge-cleanup.ts --target DEV --since yesterday --objects Contact,Case --dry-run
  pnpm exec tsx packages/extension/cli/sandforge-cleanup.ts --target DEV --since yesterday --objects Contact,Case

Usage:
  pnpm exec tsx packages/extension/cli/sandforge-cleanup.ts --target <alias> [options]

  Run from the repository root of a checkout, after pnpm install and
  pnpm build:shared.

Required:
  --target <alias>      sf CLI alias of the target sandbox, or Developer
                        Edition org. A production org is refused.

Options:
  --since <when>        the records created from the start of: today
                        (default), yesterday, last_week, this_week,
                        last_n_days:N (N days ago), or an ISO date
                        YYYY-MM-DD (midnight UTC), up to now.
  --objects <a,b,c>     Comma-separated object API names. Defaults to a
                        whitelist of common Forge targets.
  --max <n>             Max records to delete per object (default: 200).
                        Past it, the rest is left, named per object, and the
                        cleanup exits 3: run it again, or give a higher --max.
  --dry-run             Print counts, the records that would keep some of them
                        from being deleted and what to do about those, and
                        what the target runs as they would go, don't delete.
${dataOpsAutomationHelp('deleted', '--dry-run')}  --accept-staging      delete although the target is a sandbox marked
                        Staging in the extension on this machine, which may
                        hold real data. Without it the cleanup asks for the
                        target's alias at a terminal once it says what it
                        found, and is refused elsewhere, exit 1
                        (STAGING_UNCONFIRMED), nothing deleted; --dry-run
                        says so
  --json                print per object the records found, deleted,
                        refused and kept as JSON on stdout, every other line
                        on stderr
  -h, --help            Show this help.

Before it deletes, the cleanup says what the target runs as it deletes:
its record-triggered flows, Apex triggers, processes and workflow rules on
delete, before and after, the emails that sends against what the target has
left today, and whether it delivers them (with --json, under automation).
What the target deletes along with the records (a contact's tasks, an
account's contacts) goes too, uncounted, and runs none of its delete
automation: Salesforce runs none on a record deleted with its parent, so it
is not read.
Right before each delete, of 200 records at most, it reads again who last
changed them, and when: a record someone else changed since the cleanup read it
stays, counted refused, and what it hangs from stays with it, counted kept:
Salesforce would delete the contact with its account. The accounts still to go
are read so before their contacts' delete too, which may sign them.

A cleanup that deleted, or was refused before it did, adds its entry to this
machine's audit trail, which sandforge audit and Reports list: per object,
the records deleted and refused, never an id.

Exit codes: 0 every record found was deleted (or counted, with --dry-run);
1 the cleanup could not start, the target is a production org
(PRODUCTION_TARGET, --dry-run counting there all the same), an object could
not be read or deleted (one the target does not have is passed over),
or the cleanup was refused for what the target runs as it deletes, without
--accept-automation (AUTOMATION_NOT_ACCEPTED), emails it delivers, without
--accept-emails (EMAILS_NOT_ACCEPTED), more emails than it has left today
(EMAILS_EXCEEDED), or a mute refused, or in a sandbox marked Staging that
nobody answered for (STAGING_UNCONFIRMED, DECLINED) — a --dry-run that saw a real run would be
refused among them —, or its session ended before it deleted anything
(SESSION_REFUSED, said before the others); 2 a bad command line; 3 the target
refused to delete some of the records found, some were kept for a record that
stays, or an object holds more than --max of them, the rest left (with
--dry-run too, which reads what the target is sure to refuse: an account with
an entitlement, a contact with cases).
`;

/** What the line reads. */
const FLAGS: CommandFlags = {
  switches: ['--dry-run', '--json', ACCEPT_STAGING, ...DATAOPS_AUTOMATION_SWITCHES],
  values: ['--target', '--since', '--objects', '--max'],
};

/** The exit code of an object that could not be read or deleted. */
const FAILED_EXIT = 1;

/** The exit code of a cleanup whose deletes the target refused in part. */
const RECORDS_LEFT_EXIT = 3;

/**
 * What the cleanup says of what the target deletes along with the records:
 * it goes too, the cleanup does not count it, and Salesforce runs none of
 * its delete automation, so none of it is read or asked about.
 */
export function alongLine(target: string): string {
  return (
    `  what ${target} deletes along with them (a contact's tasks, an account's contacts) goes ` +
    'too, uncounted, and runs none of its delete automation: Salesforce runs none on a record ' +
    'deleted with its parent'
  );
}

/** Refuse a bad flag: exit 2, the code both CLIs use for a command line they will not run. */
function refuse(message: string): never {
  process.stderr.write(`${saidLines(message)}\n`);
  process.exit(2);
}

/**
 * Read and check every flag before anything leaves the machine. `--since` and
 * `--max` used to be checked only after `sf org display` had handed over a
 * session, and a bad alias or object name exited 1 like a failed delete.
 */
function parseArgs(argv: string[]): CliArgs {
  const args = argv.slice(2);
  if (args.includes('-h') || args.includes('--help')) {
    process.stdout.write(HELP);
    process.exit(0);
  }
  // `--dry-run=true` or `--dryrun` dropped without a word deleted for real.
  refuseUnreadArguments(args, FLAGS);
  const get = (flag: string, fallback?: string): string | undefined => {
    const i = args.indexOf(flag);
    return i >= 0 && i + 1 < args.length ? args[i + 1] : fallback;
  };
  const has = (flag: string): boolean => args.includes(flag);

  const target = get('--target');
  if (!target) refuse('Missing --target. Run with --help.');
  // The alias reaches the sf command line, and everything below reaches SOQL.
  if (!SF_ALIAS_RE.test(target)) {
    refuse(
      `Invalid --target alias: ${target}. An sf alias or a username: letters, digits, ` +
        '_ . @ + and -, not starting with . @ + or -.',
    );
  }

  const objectsCsv = get('--objects');
  const objects = objectsCsv
    ? objectsCsv
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
    : DEFAULT_OBJECTS;
  for (const obj of objects) {
    try {
      assertSoqlIdentifier(obj);
    } catch {
      refuse(`Invalid object name in --objects: ${obj}`);
    }
  }

  const since = get('--since', 'today') ?? 'today';
  let sinceSoql = '';
  try {
    sinceSoql = sinceClause(since);
  } catch (err: unknown) {
    refuse(err instanceof Error ? err.message : `Invalid --since: ${since}`);
  }

  const maxRaw = get('--max', '200') ?? '200';
  const max = Number(maxRaw);
  if (!Number.isInteger(max) || max <= 0) {
    refuse(`Invalid --max: ${maxRaw}. Expected a whole number above 0.`);
  }

  return {
    target,
    since,
    sinceSoql,
    objects,
    max,
    dryRun: has('--dry-run'),
    json: has('--json'),
    accord: accordOf(args),
    ...stagingArgsOf(args),
  };
}

/**
 * Translate `--since` into the strictly validated SOQL value that
 * `CreatedDate >=` is held to: the start of the period it names, up to now.
 *
 * The query read `CreatedDate = <since>`: `--since yesterday` took yesterday's
 * records and none of today's, `this_week` was read as last week, and an ISO
 * date was compared, as a date, with a dateTime field, which SOQL refuses —
 * every object failed, and the cleanup said it had deleted nothing. An ISO
 * date is midnight UTC of that day. Exported so it can be tested.
 */
export function sinceClause(since: string): string {
  const lc = since.toLowerCase();
  if (lc === 'today') return 'TODAY';
  if (lc === 'yesterday') return 'YESTERDAY';
  if (lc === 'this_week') return 'THIS_WEEK';
  if (lc === 'last_week') return 'LAST_WEEK';
  if (lc.startsWith('last_n_days:')) {
    const raw = lc.slice('last_n_days:'.length);
    const n = Number(raw);
    if (!/^\d+$/.test(raw) || !Number.isInteger(n) || n <= 0) {
      throw new Error(`Invalid --since: ${since}`);
    }
    return `LAST_N_DAYS:${n}`;
  }
  // ISO date — strictly matched, and a day the calendar has; no verbatim passthrough.
  if (ISO_DATE_RE.test(since)) {
    const midnight = new Date(`${since}T00:00:00Z`);
    if (!Number.isNaN(midnight.getTime()) && midnight.toISOString().startsWith(since)) {
      return `${since}T00:00:00Z`;
    }
  }
  throw new Error(
    `Invalid --since: ${since}. Allowed: today, yesterday, this_week, last_week, ` +
      'last_n_days:N, YYYY-MM-DD.',
  );
}

/**
 * The query of one object: what the user created from the start of `since`,
 * at most `cap`. The cleanup asks one row past `--max`, which tells an object
 * that holds more from one that holds exactly as many.
 */
export function cleanupSoql(
  objectName: string,
  since: string,
  userId: string,
  cap: number,
): string {
  return (
    `SELECT Id FROM ${assertSoqlIdentifier(objectName)} WHERE CreatedDate >= ${since} ` +
    `AND CreatedById = '${sanitizeSoqlValue(userId)}' LIMIT ${cap}`
  );
}

/** What became of one object, as `--json` says it. */
export interface CleanupObject extends HeldRecords {
  objectApiName: string;
  /** The records the query found. */
  found: number;
  deleted: number;
  /** The records the target refused to delete, and those someone changed as their delete waited to go again. */
  failed: number;
  /**
   * The records left where they are for one that stays and hangs from them:
   * their delete would take it along.
   */
  kept?: number;
  /** The first reasons the target gave for them, and why the others were kept. */
  reasons?: string[];
  /** Each of them, by its Id, with the reason the target gave. */
  refusedRecords?: RefusedRecord[];
  /** The target has no such object: passed over. */
  notPresent?: true;
  /** It holds more than `--max` of them: the rest is left. */
  pastMax?: true;
  /**
   * Of a delete that stopped part way, the records of the call that failed
   * once it was out: they may have been deleted, and are not counted so.
   */
  unconfirmed?: number;
  /** Of a delete that stopped part way, the records never sent. */
  notSent?: number;
  /** Why the object could not be read or deleted. */
  error?: string;
}

/** The most records one delete request takes: Salesforce refuses more. */
const DELETES_PER_CALL = 200;

/**
 * The calls an object's records go again in, at most, apart from an email
 * nobody can delete: one had the 199 others of its call refused.
 */
const CALLS_APART = 500;

/** Why a delete stopped, in the target's words, and what it left unknown or unsent. */
function stoppedWords(err: unknown, outcome: CleanupObject): string {
  const words = [(err instanceof Error ? err.message : String(err)).slice(0, 200)];
  if (outcome.unconfirmed !== undefined) {
    words.push(
      `the ${outcome.unconfirmed} record(s) of that call may have been deleted all the same`,
    );
  }
  if (outcome.notSent !== undefined) words.push(`${outcome.notSent} record(s) were never sent`);
  return words.join('; ');
}

/** Reasons a refused delete prints; the others are counted. */
const MAX_REASONS = 3;

/** One delete's answer, as jsforce gives it. */
type DeleteAnswer = {
  success: boolean;
  errors?: Array<{ statusCode?: string; message?: string } | string>;
};

/** What the target said of a record it refused to delete: its answers come in the order sent. */
function refusedRecord(id: string, answer: DeleteAnswer): RefusedRecord {
  const error = answer.errors?.[0];
  if (error === undefined || typeof error === 'string') return { id, reason: error ?? 'refused' };
  return {
    id,
    ...(error.statusCode !== undefined ? { code: error.statusCode } : {}),
    reason: refusalWords(error.message ?? 'refused'),
  };
}

/**
 * The exit code of a cleanup, from what became of its objects: an object that
 * could not be read or deleted is a failure, deletes the target refused — or,
 * read by a dry run, is sure to refuse —, and records kept for one that stays,
 * leave records behind. Exported so it can be tested.
 */
export function cleanupExitCode(objects: readonly CleanupObject[]): number {
  if (objects.some((o) => o.error !== undefined)) return FAILED_EXIT;
  const left = ({ failed, kept = 0, heldBack = 0, activated = 0 }: CleanupObject) =>
    failed + kept + heldBack + activated;
  if (objects.some((o) => left(o) > 0 || o.pastMax === true)) {
    return RECORDS_LEFT_EXIT;
  }
  return 0;
}

/** Run one cleanup from the given command line; exported so its flag checks can be tested. */
export async function main(argv: string[] = process.argv): Promise<void> {
  const t0 = Date.now();
  const args = parseArgs(argv);
  /** A line said whatever the mode: on stderr with --json, where stdout carries the JSON alone. */
  const say = (line: string): void => (args.json ? console.error : console.log)(saidLine(line));
  say(
    `sandforge cleanup  target=${args.target}  since=${args.since}  ${args.dryRun ? 'DRY-RUN' : 'REAL'}`,
  );

  // The session every headless tool shares. This script used to read its own
  // from `sf org display`, whose token CLI 2.150 prints as "[REDACTED] …":
  // every run sent that sentence as the token.
  // A refusal of sf — an alias it does not know, a sign-in to renew — said as
  // it is: it was printed after "FATAL:" as a fault, frames and all.
  let org: Awaited<ReturnType<typeof loadOrg>>;
  try {
    org = await loadOrg(args.target);
  } catch (err: unknown) {
    process.stderr.write(`${saidThrown(err)}\n`);
    process.exit(FAILED_EXIT);
  }
  const conn = makeConn(org);
  // Refused on a production org, or one that will not say what it is, before
  // a record is read: the cleanup deleted on whatever org --target named. No
  // flag lifts it. A dry run only counts, and runs no Apex in a production
  // org, or in one that will not say what it is. The org a real run deletes
  // from, as typed, names its entry in this machine's audit trail.
  const typedTarget = args.dryRun
    ? undefined
    : await refuseProductionTarget(conn, args.target, {
        tool: 'sandforge cleanup',
        action: 'delete',
        readOnly: '--dry-run',
      });
  /** What refuses the real run of a dry run before anything else: the org it would delete from. */
  const orgRefused = args.dryRun
    ? await targetRefusal(conn, args.target, {
        tool: 'sandforge cleanup',
        action: 'delete',
        readOnly: '--dry-run',
      })
    : undefined;
  const production = orgRefused !== undefined;
  // sf CLI doesn't surface User.Id directly — query it via SOQL using the
  // authenticated username.
  const userQuery = await conn.query<{ Id: string }>(
    `SELECT Id FROM User WHERE Username = '${sanitizeSoqlValue(org.username)}' LIMIT 1`,
  );
  const userId = userQuery.records[0]?.Id ?? '';
  if (!userId) {
    console.error(`Could not resolve userId for ${org.username} on ${org.alias}.`);
    process.exit(1);
  }
  if (!SF_ID_RE.test(userId)) {
    console.error(`Invalid userId returned by org: ${userId}`);
    process.exit(1);
  }
  say(`user: ${org.username} (${userId})\n`);

  const objects: CleanupObject[] = [];
  /** The records each object holds that the cleanup deletes, in the order it deletes them. */
  const found = new Map<string, string[]>();
  for (const objectName of args.objects) {
    const outcome: CleanupObject = { objectApiName: objectName, found: 0, deleted: 0, failed: 0 };
    objects.push(outcome);
    try {
      if (isArticleVersionObject(objectName)) throw new Error(ARTICLES_NOT_CLEANED);
      // Every page: a query answers with 2 000 records at most and a cursor
      // to the rest, and a --max above that found 2 000.
      const { records } = await queryAllPages<{ Id: string }>(
        {
          query: async (q) => conn.query<{ Id: string }>(q),
          queryMore: async (url) => conn.queryMore<{ Id: string }>(url),
        },
        cleanupSoql(objectName, args.sinceSoql, userId, args.max + 1),
      );
      // One row past --max says the object holds more: the cleanup took the
      // first --max of them, said nothing of the rest, and exited 0.
      const ids = records.slice(0, args.max).map((r) => r.Id);
      if (records.length > args.max) outcome.pastMax = true;
      outcome.found = ids.length;
      // A record found is said once: by the dry run here, by its delete below.
      if (ids.length === 0) say(`  ${objectName.padEnd(40)} 0`);
      else if (args.dryRun) say(`  ${objectName.padEnd(40)} ${ids.length}  [dry-run]`);
      if (ids.length > 0) found.set(objectName, ids);
      if (outcome.pastMax) {
        say(
          `  ${objectName.padEnd(40)} more past --max ${args.max} left: run it again, or give a ` +
            'higher --max',
        );
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      // Object missing on this sandbox — passed over.
      if (msg.includes('INVALID_TYPE') || msg.includes("sObject type '")) {
        outcome.notPresent = true;
        say(`  ${objectName.padEnd(40)} -  (object not present on target)`);
        continue;
      }
      outcome.error = msg;
      say(`  ${objectName.padEnd(40)} ERROR: ${msg.slice(0, 200)}`);
    }
  }

  // What keeps some of them there, on a dry run: a real one names the records
  // the target refused, and asks nothing beforehand. A dry run counted an
  // account the target refuses for its entitlement as one it would delete.
  if (args.dryRun && found.size > 0) {
    const held = await heldRecords(orgSession(conn, 'cleanup'), found);
    for (const outcome of objects) {
      const what = held.get(outcome.objectApiName);
      if (what === undefined) continue;
      Object.assign(outcome, what);
      say(`  ${outcome.objectApiName.padEnd(40)} what depends on them:`);
      for (const line of heldLines(outcome.objectApiName, what, args.target)) say(line);
    }
  }

  // What the target runs as the records go, before the first delete: its
  // flows before and after a delete, its triggers, the emails they send and
  // whether it delivers them. A cleanup deleted with no question asked,
  // where every other module's command line refuses without its acceptance.
  const reader = new TargetAutomationReader(targetAutomationQueries(async () => conn));
  const read = await readDataOpsAct({
    act: 'cleanup',
    target: args.target,
    objects: [...found].map(([objectApiName, ids]) => ({ objectApiName, records: ids.length })),
    org: dataOpsAutomationOrgOf(conn, (names) => reader.read(args.target, names), production),
    accord: args.accord,
    mayMute: true,
  });
  /** What the summary carries of it. */
  const automation: DataOpsAutomationAnswer = read.answer;
  /** Whether an object could not be read, or its delete stopped, on an error of the org. */
  const stopped = (): boolean => objects.some((object) => object.error !== undefined);
  /**
   * Why the real run would delete nothing, or this one does not: a session the
   * org stopped taking first, then its org, then what the org runs.
   */
  let refusals = lostSessionFirst(
    [...(orgRefused ? [orgRefused] : []), ...automation.refusals],
    stopped(),
  );
  say('');
  for (const line of automation.lines) say(line);
  // What the target deletes along with the records it deletes itself goes
  // too, and runs none of its delete automation: on a scratch org, a task
  // deleted with its contact ran neither the before delete trigger nor the
  // before delete flow of Task, and contacts deleted with their account
  // neither the before delete flow nor the after delete trigger of Contact,
  // each of which ran on its own delete. Said, not read, and not counted.
  if (found.size > 0) say(alongLine(args.target));
  if (found.size > 0 && !production) {
    // Production Guard's question, as the panel puts it before its delete,
    // last: at a terminal it is asked of a cleanup nothing else refuses.
    const typedNow = async (): Promise<string> =>
      (await typeTarget(conn).catch(() => undefined))?.id ?? '';
    const ask: StagingAsk = {
      act: 'cleanup',
      target: args.target,
      organizationId: typedTarget?.id ?? org.orgId ?? (await typedNow()),
      deletes: found.size,
      ...(args.acceptStaging ? { acceptStaging: true } : {}),
    };
    const unanswered = args.dryRun
      ? await stagingUnconfirmed(ask)
      : refusals.length === 0
        ? await stagingStop(ask, 'delete them')
        : undefined;
    if (unanswered) refusals = [...refusals, unanswered];
  }
  let held: HeldMute | undefined;
  /** Why a real run deleted none of the records it found, by code. */
  let refused: { code: string } | undefined;
  /** What it muted of the target's automation, given back. */
  let muted: MutedAutomation | undefined;
  if (args.dryRun) {
    for (const line of wouldBeRefusedLines({ refusals })) say(line);
    endWith(dryRunExit(refusals));
  } else if (refusals.length > 0) {
    for (const refusal of refusals) process.stderr.write(`${refusedLine(refusal)}\n`);
    if (found.size > 0 && refusals[0]) refused = { code: refusals[0].code };
    found.clear();
    process.exitCode = FAILED_EXIT;
  } else {
    const holding = await holdDataOpsMute(
      read,
      `sandforge-cleanup-${Date.now()}`,
      args.accord.acceptEmails === true,
    );
    if ('refused' in holding) {
      refusals = lostSessionFirst([holding.refused]);
      for (const refusal of refusals) process.stderr.write(`${refusedLine(refusal)}\n`);
      if (found.size > 0 && refusals[0]) refused = { code: refusals[0].code };
      found.clear();
      process.exitCode = FAILED_EXIT;
    } else {
      held = holding.held;
    }
  }

  // Each delete is noted while it is out: a rewind of the org waits for one no answer came of.
  const notedUnder = typedTarget?.id ?? org.orgId;
  const callsOut =
    notedUnder !== undefined
      ? new CallsOut({ orgId: notedUnder, runId: `sandforge-cleanup-${t0}`, by: 'cleanup' })
      : undefined;
  // Those a cleanup before this one was killed during and the org ran: it waits for them no more.
  if (notedUnder !== undefined && !args.dryRun) {
    await forgetCallsDone(
      { query: async (soql, options) => conn.query(soql, { ...options }) },
      { orgId: notedUnder, by: 'cleanup' },
    );
  }
  // What a record left as changed hangs from: deleted next, its account took
  // along the contact the cleanup had just said it left.
  const above = new KeptAbove({
    query: async (soql) => conn.query(soql),
    describe: (objectName) => conn.describe(objectName),
    describeGlobal: () => conn.describeGlobal(),
  });
  /** Of each object, the records it has yet to send. */
  const toGo = new Map([...found].map(([objectName, ids]) => [objectName, ids.length]));
  // Read, then asked about, then deleted object after object: what someone
  // changed meanwhile went with the rest. Each delete reads its records again.
  const looked = unlessChanged(
    {
      query: async (soql: string) => conn.query(soql),
      destroy: (objectName: string, ids: string[]): Promise<unknown> => {
        const send = (): Promise<unknown> => conn.sobject(objectName).destroy(ids);
        const call = {
          doing: 'delete',
          objectApiName: objectName,
          rows: ids.length,
          ...namesOf(ids),
        } as const;
        return callsOut ? callsOut.through(call, send) : send();
      },
      describe: (objectName: string) => conn.describe(objectName),
      ...whenAndWho(conn),
      userId: async () => userId,
    },
    { from: t0, toGo: () => toGo },
  );
  try {
    for (const outcome of objects) {
      const objectName = outcome.objectApiName;
      const ids = found.get(objectName);
      if (args.dryRun || !ids) continue;
      await deleteObject(objectName, ids, outcome);
      toGo.delete(objectName);
    }
  } finally {
    if (held) {
      muted = await held.release();
      for (const line of muteLines(muted, args.target)) say(`  ${line}`);
    }
  }
  // Ended at the first delete, the session is what refused the run, which
  // deleted nothing: its objects alone said it, under no code.
  if (!args.dryRun && refusals.length === 0) {
    refusals = lostSessionFirst(refusals, stopped());
    if (refusals[0]) {
      if (found.size > 0) refused = { code: refusals[0].code };
      process.stderr.write(`${refusedLine(refusals[0])}\n`);
    }
  }
  // Its entry in this machine's audit trail, which Reports, Home, the
  // launcher and sandforge audit read: a bulk delete from a terminal or a CI
  // job was in none.
  if (typedTarget !== undefined) {
    auditCleanupRun(
      {
        orgId: typedTarget.id,
        operationId: `sandforge-cleanup-${t0}`,
        since: args.since,
        objects,
        ...(refused !== undefined ? { refused } : {}),
        ...(muted !== undefined ? { muted } : {}),
      },
      { alias: org.alias, username: org.username },
    );
  }

  /**
   * Delete one object's records, 200 to a request, and say what became of
   * them. Each answer is counted as it comes: handed to jsforce whole, the
   * records of a call that failed took with them the answers of the calls
   * before it, and 400 records deleted were said to be none.
   */
  async function deleteObject(
    objectName: string,
    ids: string[],
    outcome: CleanupObject,
  ): Promise<void> {
    const refused: RefusedRecord[] = [];
    const held = new Set<string>();
    const send = async (part: string[]): Promise<DeleteAnswer[]> => {
      const answer = await looked.destroy(objectName, part);
      return (Array.isArray(answer) ? answer : [answer]) as DeleteAnswer[];
    };
    let callsApart = 0;
    /** A call sent apart that threw, which ends the object's delete as any other does. */
    let broken: { ids: ReadonlySet<string>; err: unknown } | undefined;
    const apart: ApartHooks<DeleteAnswer> = {
      unknown: ({ success, errors = [] }) =>
        !success &&
        errors.some((error) =>
          refusedForAnUnknown(
            typeof error === 'string' ? error : `${error.statusCode ?? ''}: ${error.message ?? ''}`,
          ),
        ),
      send: async (part) => {
        try {
          return await send(part);
        } catch (err: unknown) {
          broken = { ids: new Set(part), err };
          return [];
        }
      },
      emailsOf: (part) =>
        undeletableEmailsOf(
          async (soql, options) => (options ? conn.query(soql, { ...options }) : conn.query(soql)),
          objectName,
          part,
        ),
      mayCall: () => broken === undefined && callsApart++ < CALLS_APART,
    };
    /** The object's delete ends on a call that threw: the next would most likely meet the same end. */
    const endOn = (err: unknown, sent: number, left: number): void => {
      if (whatTheWriteLeft(err) === 'may-have-written') outcome.unconfirmed = sent;
      if (left > 0) outcome.notSent = left;
      outcome.error = stoppedWords(err, outcome);
    };
    for (let at = 0; at < ids.length && outcome.error === undefined; at += DELETES_PER_CALL) {
      const next = ids.slice(at, at + DELETES_PER_CALL);
      const part = next.filter((id) => above.reasonOf(id) === undefined);
      if (part.length < next.length) {
        outcome.kept = (outcome.kept ?? 0) + next.length - part.length;
        for (const id of next) held.add(above.reasonOf(id) ?? '');
        if (part.length === 0) continue;
      }
      const left = ids.length - at - next.length;
      try {
        const { answers, emails } = await sentApart(part, await send(part), apart);
        answers.forEach((each, i) => {
          if (each.success) outcome.deleted++;
          if (each.success || broken?.ids.has(part[i])) return;
          const email = emails.get(part[i]);
          refused.push(
            email === undefined
              ? refusedRecord(part[i], each)
              : { id: part[i], code: UNKNOWN_EXCEPTION, reason: emailNobodyDeletes(email) },
          );
        });
        if (broken) endOn(broken.err, broken.ids.size, left);
        await above.leave(
          objectName,
          part.filter((_, index) => leftWithWhatItHangsFrom(answers[index]?.errors)),
        );
      } catch (err: unknown) {
        // What went before it stays counted.
        endOn(err, part.length, left);
      }
    }
    outcome.failed = refused.length;
    held.delete('');
    const reasons = emailsSaidOnce([...new Set(refused.map(({ reason }) => reason))]).slice(
      0,
      MAX_REASONS,
    );
    if (refused.length > 0) outcome.refusedRecords = refused;
    if (reasons.length + held.size > 0) outcome.reasons = [...reasons, ...held];
    const failTag =
      (outcome.failed > 0 ? `  (${outcome.failed} failed)` : '') +
      (outcome.kept !== undefined ? `  (${outcome.kept} kept)` : '');
    say(`  ${objectName.padEnd(40)} ${ids.length}  deleted ${outcome.deleted}${failTag}`);
    for (const line of refusedLines(refused, MAX_REASONS)) say(line);
    for (const reason of held) say(`      ${reason.slice(0, 200)}`);
    // The run did not do what it was asked: the line names it, and it exits 1.
    if (outcome.error !== undefined) say(`      ERROR: ${outcome.error}`);
  }

  const foundTotal = objects.reduce((sum, o) => sum + o.found, 0);
  const deleted = objects.reduce((sum, o) => sum + o.deleted, 0);
  const failed = objects.reduce((sum, o) => sum + o.failed, 0);
  const keptTotal = objects.reduce((sum, o) => sum + (o.kept ?? 0), 0);
  const elapsedMs = elapsedSince(t0);
  endWith(cleanupExitCode(objects));
  /** What a dry run ends on, last on stderr under --json. */
  const sayVerdict = (): void => {
    if (!args.dryRun) return;
    sayDryRunVerdict(cleanupVerdict(argv.slice(2), args.target, objects, refusals), say);
  };
  if (args.json) {
    process.stdout.write(
      `${JSON.stringify(
        {
          tool: 'sandforge-cleanup',
          target: args.target,
          since: args.since,
          condition: `CreatedDate >= ${args.sinceSoql}`,
          dryRun: args.dryRun,
          objects,
          automation,
          // What a real run would be refused for, by code, as every dry run says it.
          ...(args.dryRun ? wouldBeRefusedJson(refusals) : {}),
          ...(!args.dryRun ? refusedJson(refusals) : {}),
          found: foundTotal,
          deleted,
          failed,
          ...(keptTotal > 0 ? { kept: keptTotal } : {}),
          ...(objects.some((o) => o.pastMax === true)
            ? { pastMax: objects.filter((o) => o.pastMax === true).map((o) => o.objectApiName) }
            : {}),
          elapsedMs,
        },
        null,
        2,
      )}\n`,
    );
    sayVerdict();
    return;
  }
  const pastMax = objects.filter((o) => o.pastMax === true).length;
  console.log(
    `\n${args.dryRun ? 'would delete' : 'deleted'} ${args.dryRun ? foundTotal : deleted} record(s)` +
      `${failed > 0 ? `, ${failed} refused` : ''}${keptTotal > 0 ? `, ${keptTotal} kept` : ''}` +
      `${pastMax > 0 ? `; ${pastMax} object(s) hold more past --max ${args.max}` : ''} in ${elapsedMs}ms`,
  );
  sayVerdict();
}

// Only when run as a script: importing the module must not start a cleanup.
if (/sandforge-cleanup\.[cm]?[jt]s$/.test(process.argv[1] ?? '')) {
  holdOutputWhole();
  main()
    .then(() => process.exit(process.exitCode ?? 0))
    .catch((err) => {
      console.error(`FATAL: ${saidThrown(err, { stack: true })}`);
      process.exit(1);
    });
}
