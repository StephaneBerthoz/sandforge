/**
 * `sandforge seed --verify`: what a run wrote, read back from its target once
 * it has settled (`SeedRunVerifier`), from the summary the run printed with
 * `--json`, or from its file — the file's path, or the run's id — which a run
 * killed, stopped or ended by an error leaves too.
 *
 * It reads only: the org is never written to. The summary, or the file, is
 * read and checked before any org is contacted; the target must be the org
 * the run wrote to. A seed has no source: its lookups are checked by what
 * they point at, as its file declares them. It exits 0 when verified, 3 when
 * partial — a record not there, a lookup that does not hold, a part that could
 * not be checked, more records created by the run's user during the run than the
 * run wrote, a contact point someone can be reached at, fewer articles online
 * or linked than the run said —, 4 when unstable, 2 on a bad command line or
 * a summary or a file it cannot read, 1 when the verification could not run:
 * the exit codes of `sandforge sync --verify`.
 */

import { existsSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { z } from 'zod';
import type {
  ForgeRunVerification,
  ForgeVerificationLink,
  SeedKnowledgeOutcome,
  SeedRunVerification,
} from '@sandforge/shared';

import { auditVerifyRun } from './auditTrail.js';
import { refuseUnreadArguments, type CommandFlags } from './commandLine.js';
import { elapsedSince } from './elapsedSince.js';
import { DONE_EXIT, FAILED_EXIT, PARTIAL_EXIT, UNSTABLE_EXIT } from './exitCodes.js';
import { journalDirOf } from './journalDir.js';
import {
  OTHER_ORG,
  RUN_WRITING,
  refusalOfSummary,
  refusedLine,
  refusedSummaryWords,
} from './runRefused.js';
import { saidLine, saidLines } from './saidLine.js';
import { verificationLines } from './sandforge-clone.js';
import { readRunSummary, runOfSummary } from './sandforge-seed.js';
import { removalsPathOf } from './sandforge-sync.js';
import { REMOVALS_ASIDE, removalsKept } from './removal/removalsKept.js';
import { runFileOf } from './runFileOf.js';
import { loadOrg, makeConn } from './sfSession.js';
import { readOrgRecord, typeTarget } from './targetKind.js';
import { savedText } from './savedText.js';
import { extractErrorMessage } from '../src/core/common/extractErrorMessage.js';
import { readKept, sayUnread } from '../src/core/storage/unreadKept.js';
import { verifiedOrg } from '../src/modules/forge/RunVerifier.js';
import { SEED_RUNS_DIR } from '../src/modules/seed/SeedRunCreations.js';
import {
  SeedRunVerifier,
  seedRunLeft,
  seedVerificationTotals,
} from '../src/modules/seed/SeedRunVerifier.js';
import {
  nodeSyncRunCreations,
  readRunFile,
  type SyncRunKept,
} from '../src/modules/sync/SyncRunCreations.js';
import { organizationIdOfRun } from '../src/modules/sync/runOrganization.js';
import { writtenElsewhere } from '../src/modules/sync/runWriter.js';

/** The configuration a Seed run's file names, where a Sync run names its own. */
const SEED_CONFIGURATION = 'sandforge-seed';

/** What `--verify` reads of its line. */
const VERIFY_FLAGS: CommandFlags = {
  switches: ['--json', '--keep-contact-points'],
  values: ['--verify', '--target'],
};

/** What `--verify` was given. */
export interface SeedVerifyArgs {
  /** The summary a run printed with `--json`, saved to a file; or the run's file, or its id. */
  subject: string;
  /** sf CLI alias of the org the run wrote to. */
  target: string;
  /** The run kept the emails and phone numbers as read: those someone can be reached at are expected. */
  keepContactPoints: boolean;
  /** Print the verification as JSON on stdout, every other line on stderr. */
  json: boolean;
}

/** Say why the line cannot be read, and stop: exit 2. */
function refuseLine(message: string): never {
  process.stderr.write(`${saidLines(message)}\n`);
  process.exit(2);
}

/** Read the line of `--verify`, or explain why it cannot be read. Exported so it can be tested. */
export function parseSeedVerifyArgs(argv: string[]): SeedVerifyArgs {
  const args = argv.slice(2);
  refuseUnreadArguments(args, VERIFY_FLAGS);
  const get = (flag: string): string | undefined => {
    const at = args.indexOf(flag);
    return at >= 0 ? args[at + 1] : undefined;
  };
  const subject = get('--verify');
  const target = get('--target');
  if (!subject || !target) {
    refuseLine(
      '--verify takes the file a run printed its --json summary to, or the run file it named ' +
        'as it began, or its run id, and --target the org the run wrote to. Run with --help.',
    );
  }
  return {
    subject,
    target,
    keepContactPoints: args.includes('--keep-contact-points'),
    json: args.includes('--json'),
  };
}

/** What a summary keeps of the Knowledge articles a run published and linked. */
const knowledgeStepSchema = z.object({ asked: z.number(), done: z.number() }).loose();
const summaryKnowledgeSchema = z
  .object({
    result: z
      .object({
        knowledge: z
          .object({
            skipped: z.string().optional(),
            publish: knowledgeStepSchema.optional(),
            links: knowledgeStepSchema.optional(),
          })
          .loose()
          .optional(),
      })
      .loose(),
  })
  .loose();

/** The run a verification reads, and what it knows of it besides its file. */
interface VerifySubject {
  run: SyncRunKept;
  /** The org's own id, when the summary or the file says it. */
  targetOrgId?: string;
  /** The alias the run named its org by: what it is verified in, where no id says it. */
  target: string;
  /** What it did with its articles, when its summary says. */
  knowledge?: SeedKnowledgeOutcome;
}

/**
 * The run a summary names, with what the run's file adds: the lookups it
 * declared, who it wrote as, and when it first and last wrote. What earlier
 * removals of the summary did is read beside it: what they took is not
 * looked for.
 */
function subjectOfSummary(path: string): VerifySubject {
  let text: string;
  try {
    text = savedText(path);
  } catch (err: unknown) {
    refuseLine(`--verify ${path} cannot be read: ${extractErrorMessage(err)}`);
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    // Not JSON: the summary's own reading says so below.
  }
  if (
    z.object({ tool: z.literal('sandforge-seed'), dryRun: z.literal(true) }).safeParse(raw).success
  ) {
    refuseLine(
      `--verify ${path} is the summary of a dry run, which wrote nothing to the target: there is ` +
        'nothing of it to verify.',
    );
  }
  const refused = refusalOfSummary(raw, 'sandforge-seed');
  if (refused) refuseLine(`--verify ${path} ${refusedSummaryWords(refused, 'verify')}`);
  const read = readRunSummary(text);
  if ('refusal' in read) refuseLine(`--verify ${path} ${read.refusal}`);
  const { summary } = read;
  const runId = summary.result.operationId ?? 'sandforge-seed';
  const removalsFile = removalsPathOf(path);
  const removals = removalsKept(removalsFile, runId);
  if ('unread' in removals) refuseLine(`${removalsFile} ${removals.unread} ${REMOVALS_ASIDE}`);
  let run = runOfSummary(summary, 'state' in removals ? removals.state : undefined);
  // The run's file, when the summary names it and it is that run's: the
  // lookups it declared, who it wrote as, and when it wrote.
  const file = summary.runFile;
  if (file !== undefined && existsSync(file)) {
    try {
      const kept = readRunFile(readFileSync(file, 'utf8'));
      if (kept && kept.runId === runId) {
        run = {
          ...run,
          ...(kept.links ? { links: kept.links } : {}),
          ...(kept.keepContactPoints ? { keepContactPoints: true as const } : {}),
          ...(kept.runUserId ? { runUserId: kept.runUserId } : {}),
          ...(kept.firstWrittenAt ? { firstWrittenAt: kept.firstWrittenAt } : {}),
          ...(kept.lastWriteAt ? { lastWriteAt: kept.lastWriteAt } : {}),
        };
      }
    } catch (err: unknown) {
      // Unread, the run is verified from its summary alone.
      sayUnread(`The file of the run, ${file},`, extractErrorMessage(err));
    }
  }
  const runUserId = (raw as { result?: { runUserId?: unknown } }).result?.runUserId;
  if (typeof runUserId === 'string' && run.runUserId === undefined) run = { ...run, runUserId };
  const said = readKept(
    summaryKnowledgeSchema,
    raw,
    `What ${path} says of the articles the run published and linked`,
  )?.result.knowledge;
  return {
    run,
    ...(summary.targetOrgId !== undefined ? { targetOrgId: summary.targetOrgId } : {}),
    target: summary.target,
    ...(said ? { knowledge: said as SeedKnowledgeOutcome } : {}),
  };
}

/** The run a file of the command keeps, with what its removals did, kept beside it. */
async function subjectOfRunFile(file: string): Promise<VerifySubject> {
  let read: ReturnType<typeof readRunFile>;
  try {
    read = readRunFile(readFileSync(file, 'utf8'));
  } catch (err: unknown) {
    refuseLine(`--verify ${file} cannot be read: ${extractErrorMessage(err)}`);
  }
  if (!read || read.configId !== SEED_CONFIGURATION) {
    refuseLine(`--verify ${file} names no run of sandforge seed.`);
  }
  let run: SyncRunKept;
  try {
    run = (await nodeSyncRunCreations(dirname(file), '').get(read.runId)) ?? read;
  } catch (err: unknown) {
    refuseLine(extractErrorMessage(err));
  }
  const organizationId = organizationIdOfRun(run);
  return {
    run,
    ...(organizationId !== undefined ? { targetOrgId: organizationId } : {}),
    target: run.targetAlias ?? run.targetOrgId,
  };
}

/** The exit code each verdict leaves. */
const VERDICT_EXIT: Readonly<Record<SeedRunVerification['verdict'], number>> = {
  verified: DONE_EXIT,
  partial: PARTIAL_EXIT,
  unstable: UNSTABLE_EXIT,
};

/** What a seed's lookup was to point at, as a line says it: never an id the run drew. */
function pointedWords(link: ForgeVerificationLink): string {
  const object = link.expected;
  switch (link.parents) {
    case 'run':
      return `a record of ${object} the run created`;
    case 'org':
      return `a record of ${object} the org held before the run`;
    case 'ids':
      return `one of the records of ${object} it was given by id`;
    case 'run-or-org':
      return `a record of ${object} of the run, or one the org held before it`;
    default:
      return link.expected;
  }
}

/**
 * The verification as the clone's lines read it (`verificationLines`), each
 * lookup that does not hold saying what it was to point at, a seed's being
 * checked by membership and not against an id it was set to.
 */
function withPointedWords(verification: ForgeRunVerification): ForgeRunVerification {
  return {
    ...verification,
    objects: verification.objects.map((object) => ({
      ...object,
      brokenLinks: object.brokenLinks.map((link) => ({ ...link, expected: pointedWords(link) })),
      ...(object.explainedLinks
        ? {
            explainedLinks: object.explainedLinks.map((link) => ({
              ...link,
              expected: pointedWords(link),
            })),
          }
        : {}),
    })),
  };
}

/**
 * What a verification found, as the command says it: the clone's lines for
 * what is there, its lookups and what changed since (`verificationLines`),
 * then how the lookups were checked, the contact points someone can be
 * reached at, and the articles. Field names and counts: no value. Exported
 * so it can be tested.
 */
export function seedVerificationLines(verification: SeedRunVerification, target: string): string[] {
  const [verdict, ...rest] = verificationLines(withPointedWords(verification), target);
  const lines = [
    verdict,
    ...rest,
    verification.linksBy === 'declared'
      ? 'lookups: checked by what each points at, as the run declared them as it began'
      : 'lookups: read from the describe, the run being kept before runs declared them: a lookup ' +
        'to an object of the run holds when it points at a record of the run or one the org held ' +
        'before it, and an empty one is not counted',
  ];
  const points = verification.contactPoints;
  const named = points.fields.map((f) => `${f.objectApiName}.${f.field} ${f.values}`).join(', ');
  lines.push(
    points.reachable === 0 && points.records === 0
      ? 'contact points: no field of the run’s records holds an email address or a phone number'
      : points.reachable === 0
        ? `contact points: none someone can be reached at, in ${points.records} record(s) read`
        : points.kept === true
          ? `contact points: ${points.reachable} someone can be reached at, in ${points.records} ` +
            `record(s) read, kept as read as the run was told (${named})`
          : `contact points: ${points.reachable} someone can be reached at, in ${points.records} ` +
            `record(s) read, where the run drew values that reach nobody (${named})`,
  );
  if (points.unchecked !== undefined)
    lines.push(`contact points not all read: ${points.unchecked}`);
  const knowledge = verification.knowledge;
  if (knowledge !== undefined) {
    if (knowledge.unchecked !== undefined) {
      lines.push(`Knowledge articles not read: ${knowledge.unchecked}`);
    } else {
      const said = (count: number | undefined, words: string): string =>
        count === undefined ? '' : ` (the run said it ${words} ${count})`;
      lines.push(
        `Knowledge: ${knowledge.published} of ${knowledge.articles} article(s) online` +
          said(knowledge.publishedSaid, 'published') +
          `; ${knowledge.linked} case link(s) to an article` +
          said(knowledge.linkedSaid, 'linked'),
      );
    }
  }
  return lines;
}

/**
 * Verify what a run wrote, from the summary it printed with `--json` or from
 * its file: see the module's comment. Exported so it can be tested.
 */
export async function seedVerifyMain(argv: string[] = process.argv): Promise<void> {
  const t0 = Date.now();
  const args = parseSeedVerifyArgs(argv);
  const say = (line: string): void => {
    process[args.json ? 'stderr' : 'stdout'].write(`${saidLine(line)}\n`);
  };

  const file = runFileOf(args.subject, journalDirOf(), SEED_RUNS_DIR);
  const subject =
    file !== undefined ? await subjectOfRunFile(file) : subjectOfSummary(args.subject);
  const { run } = subject;
  if (subject.targetOrgId === undefined && subject.target !== args.target) {
    refuseLine(
      `The run wrote to ${subject.target}, and what it wrote is verified in that org only: ` +
        `give --target ${subject.target}.`,
    );
  }
  // Still being written, by a window or another command line: what it goes
  // on to create would be read as missing from what it says it created.
  if (writtenElsewhere(run)) {
    process.stderr.write(
      `${refusedLine({
        code: RUN_WRITING,
        message:
          `The run is still writing, in process ${run.writer?.pid ?? '?'}: verify it once it ` +
          'has ended.',
      })}\n`,
    );
    process.exit(FAILED_EXIT);
  }
  if (run.created.length === 0) {
    say('The run created no record: there is nothing of it to verify.');
    return;
  }
  if (!seedRunLeft(run)) {
    say(
      'An earlier --remove of this run deleted every record it created: there is nothing of it to verify.',
    );
    return;
  }

  say(`sandforge seed --verify  ${args.subject}  in ${args.target}`);
  const session = await loadOrg(args.target);
  const conn = makeConn(session);
  const org = await readOrgRecord(args.target, () => typeTarget(conn));
  if (
    subject.targetOrgId !== undefined &&
    subject.targetOrgId.slice(0, 15) !== org.id.slice(0, 15)
  ) {
    process.stderr.write(
      `${refusedLine({
        code: OTHER_ORG,
        message:
          `${args.target} is not the org the run wrote to (${subject.targetOrgId}), and what it ` +
          'wrote is verified in that org only. Nothing of the run was read.',
      })}\n`,
    );
    process.exit(FAILED_EXIT);
  }
  // Its entry in this machine's audit trail, as the panel's Verify records
  // one: the command line's recorded none, and Reports said nothing of it.
  let verification: SeedRunVerification;
  try {
    verification = await new SeedRunVerifier({
      target: verifiedOrg(conn, 'sandforge seed --verify'),
    }).verify({
      run,
      ...(subject.knowledge ? { knowledge: subject.knowledge } : {}),
      ...(args.keepContactPoints ? { keepContactPoints: true } : {}),
    });
  } catch (err: unknown) {
    auditVerifyRun('seed', run.runId, org.id, undefined, session);
    throw err;
  }
  auditVerifyRun(
    'seed',
    run.runId,
    org.id,
    { verdict: verification.verdict, totals: seedVerificationTotals(verification) },
    session,
  );

  if (args.json) {
    process.stdout.write(
      `${JSON.stringify(
        {
          tool: 'sandforge-seed',
          version: 1,
          action: 'verify',
          summary: args.subject,
          target: args.target,
          targetOrgId: org.id,
          runId: run.runId,
          result: verification,
          elapsedMs: elapsedSince(t0),
        },
        null,
        2,
      )}\n`,
    );
  } else {
    for (const line of seedVerificationLines(verification, args.target)) say(line);
    say(`\ndone in ${elapsedSince(t0)}ms`);
  }
  const code = VERDICT_EXIT[verification.verdict];
  if (code !== DONE_EXIT) process.exit(code);
}
