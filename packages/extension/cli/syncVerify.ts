/**
 * `sandforge sync --verify`: what a run wrote, read back from its target once
 * it has settled (`SyncRunVerifier`), from the summary the run printed with
 * `--json`, or from its file — the file's path, or the run's id — which a run
 * killed, stopped or ended by an error leaves too.
 *
 * It reads only: neither org is written to. The summary, or the file, is read
 * and checked before any org is contacted; the target must be the org the run
 * wrote to. It exits 0 when verified, 3 when partial — a record not there, a
 * lookup that does not hold, a part that could not be checked, more records
 * created by the run's user during the run than the run wrote, an email address
 * or a phone number someone can be reached at that the run should have written
 * unreachable, a name of the source left in a text it anonymized —, 4 when unstable, 2 on a bad command line or a summary or a
 * file it cannot read, 1 when the verification could not run: the exit codes
 * of `sandforge clone --verify`.
 */

import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { z } from 'zod';
import {
  peopleNotLookedForWords,
  type SyncNamesLeft,
  type SyncObjectConfig,
  type SyncRunVerification,
} from '@sandforge/shared';

import { auditVerifyRun } from './auditTrail.js';
import { refuseUnreadArguments, type CommandFlags } from './commandLine.js';
import { elapsedSince } from './elapsedSince.js';
import { DONE_EXIT, PARTIAL_EXIT, UNSTABLE_EXIT } from './exitCodes.js';
import { fileConfigStore } from './fileConfigStore.js';
import { typedWord } from './invocation.js';
import { ownOptionWords } from './relayWords.js';
import { refusalOfSummary, refusedLine, refusedSummaryWords } from './runRefused.js';
import { saidLine, saidLines } from './saidLine.js';
import { verificationLines } from './sandforge-clone.js';
import { readRunSummary, removalsPathOf, runOfSummary } from './sandforge-sync.js';
import { REMOVALS_ASIDE, removalsKept } from './removal/removalsKept.js';
import { runFileOf } from './runFileOf.js';
import { SFDMU_FLAG, readSfdmuExport } from './sfdmuExport.js';
import { loadOrg, makeConn } from './sfSession.js';
import { readOrgRecord, typeTarget } from './targetKind.js';
import { extractErrorMessage } from '../src/core/common/extractErrorMessage.js';
import { sayUnread, unreadWords } from '../src/core/storage/unreadKept.js';
import { verifiedOrg, type SourceOrg } from '../src/modules/forge/RunVerifier.js';
import { savedText } from './savedText.js';
import { otherOrgRefusal } from './removal/otherOrgWords.js';
import { SyncConfigStore } from '../src/modules/sync/SyncConfigStore.js';
import { nodeSyncIdMap, type SyncIdMap } from '../src/modules/sync/SyncIdMap.js';
import { copiesBeside, mappingsUnknownWords } from './removal/pageRunLines.js';
import { leftAsReadLines, leftAsReadOf, withLeftAsRead } from '../src/modules/sync/keysAsRead.js';
import { toldByTheRunFile } from '../src/modules/sync/notAsRead.js';
import { organizationIdOfRun } from '../src/modules/sync/runOrganization.js';
import {
  AUTOPILOT_RUN,
  LINE_RUN,
  configOrgsOf,
  configTargetOf,
  nodeSyncRunCreations,
  readRunFile,
  type SyncRunKept,
} from '../src/modules/sync/SyncRunCreations.js';
import {
  lookupsLeftOutByObject,
  SyncRunVerifier,
  syncRunWrites,
  syncVerificationTotals,
  type SyncRunToVerify,
} from '../src/modules/sync/SyncRunVerifier.js';
import {
  rewrittenFieldsOf,
  shortTextsReadOf,
  withShortTextsApart,
} from '../src/modules/sync/syncAnonymization.js';

/** What `--verify` reads of its line. */
const VERIFY_FLAGS: CommandFlags = {
  switches: ['--json', '--keep-contact-points'],
  values: ['--verify', '--target', '--source', '--store', SFDMU_FLAG],
};

/** What `--verify` was given. */
export interface SyncVerifyArgs {
  /** The summary a run printed with `--json`, saved to a file; or the run's file, or its id. */
  subject: string;
  /** sf CLI alias of the org the run wrote to. */
  target: string;
  /** sf CLI alias of the org the run read from; absent, the one the run names. */
  source?: string;
  /** The store of the saved configuration the run was of: its mappings, and its pairs. */
  store?: string;
  /** The SFDMU export the run was of: its mappings, and the fields it names. */
  sfdmu?: string;
  /** The run kept the emails and phone numbers as the source holds them. */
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
export function parseSyncVerifyArgs(argv: string[]): SyncVerifyArgs {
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
  const source = get('--source');
  const store = get('--store');
  const sfdmu = get(SFDMU_FLAG);
  return {
    subject,
    target,
    ...(source !== undefined ? { source } : {}),
    ...(store !== undefined ? { store } : {}),
    ...(sfdmu !== undefined ? { sfdmu } : {}),
    keepContactPoints: args.includes('--keep-contact-points'),
    json: args.includes('--json'),
  };
}

/** What a summary keeps of a run that its verification reads beside its records. */
const summaryResultSchema = z
  .object({
    sfdmu: z.object({ file: z.string() }).loose().optional(),
    result: z
      .object({
        objectResults: z
          .array(
            z
              .object({
                objectApiName: z.string(),
                writtenWithoutFields: z
                  .object({ fields: z.array(z.object({ field: z.string() }).loose()) })
                  .loose()
                  .optional(),
                lookupsLeftOut: z
                  .array(
                    z
                      .object({
                        records: z.number(),
                        fields: z.array(z.string()),
                        reason: z.string().optional(),
                      })
                      .loose(),
                  )
                  .optional(),
              })
              .loose(),
          )
          .optional(),
        contactPoints: z.object({ neutralized: z.boolean() }).loose().optional(),
        anonymization: z
          .object({ fields: z.record(z.string(), z.array(z.string())) })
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
  /** The alias the run's orgs are named by. */
  source: string;
  /** Per object, the fields its rows were written again without. */
  writtenWithout?: Readonly<Record<string, readonly string[]>>;
  /** Per object and lookup, on how many records it could not set it, when its summary says. */
  lookupsLeftOut?: SyncRunToVerify['lookupsLeftOut'];
  /** Whether it kept the emails and phone numbers as read, when its summary says. */
  keptContactPoints?: boolean;
  /** Per object, the fields it anonymized and the short texts it read, when its summary says. */
  anonymized?: Readonly<Record<string, readonly string[]>>;
  /** Per object, the short texts it read, none of them a field it anonymized, said apart. */
  shortTexts?: Record<string, string[]>;
  /** Per object, the fields it left as read that are personal or hold personal data. */
  leftAsRead?: Record<string, string[]>;
  /** Set when neither a summary nor its file says which fields it anonymized. */
  anonymizationUnknown?: true;
  /** The SFDMU export the run was of (`--sfdmu`), as its summary or its file names it. */
  ofExport?: string;
}

/**
 * The run a summary names, with what the run's file adds: which source record
 * each record came from, and who the run wrote as. What earlier removals of
 * the summary did is read beside it: what they took is not looked for.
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
    z.object({ tool: z.literal('sandforge-sync'), dryRun: z.literal(true) }).safeParse(raw).success
  ) {
    refuseLine(
      `--verify ${path} is the summary of a dry run, which wrote nothing to the target: there is ` +
        'nothing of it to verify.',
    );
  }
  const refused = refusalOfSummary(raw, 'sandforge-sync');
  if (refused) refuseLine(`--verify ${path} ${refusedSummaryWords(refused, 'verify')}`);
  const read = readRunSummary(text);
  if ('refusal' in read) refuseLine(`--verify ${path} ${read.refusal}`);
  const { summary } = read;
  const removalsFile = removalsPathOf(path);
  const removals = removalsKept(removalsFile, summary.created?.runId);
  if ('unread' in removals) refuseLine(`${removalsFile} ${removals.unread} ${REMOVALS_ASIDE}`);
  let run = runOfSummary(summary, 'state' in removals ? removals.state : undefined);
  // The run's file, when the summary names it and it is that run's: which
  // source record each record came from, who the run wrote as, and the key
  // each object matched on.
  const file = summary.created?.runFile;
  if (file !== undefined && existsSync(file)) {
    try {
      const kept = readRunFile(readFileSync(file, 'utf8'));
      if (kept && kept.runId === summary.created?.runId) {
        run = {
          ...run,
          ...(kept.copies ? { copies: kept.copies } : {}),
          ...(kept.runUserId ? { runUserId: kept.runUserId } : {}),
          ...(kept.firstWrittenAt ? { firstWrittenAt: kept.firstWrittenAt } : {}),
          ...(kept.lastWriteAt ? { lastWriteAt: kept.lastWriteAt } : {}),
          // The key each object matched on, as the run's file says it.
          ...(kept.matchFields ? { matchFields: kept.matchFields } : {}),
        };
      }
    } catch (err: unknown) {
      // Unread, the run is verified from its summary alone.
      sayUnread(`The file of the run, ${file},`, extractErrorMessage(err));
    }
  }
  const said = summaryResultSchema.safeParse(raw);
  // Read without it, each field the run anonymized counts as one the target wrote over.
  if (!said.success) {
    refuseLine(
      `--verify ${path} holds what its run wrote in a way this version cannot read ` +
        `(${unreadWords(said.error)}): verify it with the version of sandforge that wrote it` +
        (file !== undefined && existsSync(file)
          ? `, or from the file of the run, --verify ${typedWord(file)}.`
          : '.'),
    );
  }
  const { result, sfdmu } = said.data;
  const writtenWithout: Record<string, string[]> = {};
  for (const object of result.objectResults ?? []) {
    const fields = object.writtenWithoutFields?.fields.map((f) => f.field) ?? [];
    if (fields.length > 0) writtenWithout[object.objectApiName] = fields;
  }
  const neutralized = result.contactPoints?.neutralized;
  // Its pseudonyms and its redacted short texts: not compared with the source.
  const anonymized = rewrittenFieldsOf(result.anonymization);
  const shortTexts = shortTextsReadOf(result.anonymization);
  // What it left as read that is personal, or holds personal data.
  const leftAsRead = leftAsReadOf(result.anonymization);
  const runUserId = (raw as { result?: { runUserId?: unknown } }).result?.runUserId;
  if (typeof runUserId === 'string' && run.runUserId === undefined) run = { ...run, runUserId };
  return {
    run,
    ...(summary.targetOrgId !== undefined ? { targetOrgId: summary.targetOrgId } : {}),
    source: summary.source,
    ...(Object.keys(writtenWithout).length > 0 ? { writtenWithout } : {}),
    lookupsLeftOut: lookupsLeftOutByObject(result.objectResults ?? []),
    ...(neutralized === false ? { keptContactPoints: true } : {}),
    ...(anonymized && Object.keys(anonymized).length > 0 ? { anonymized } : {}),
    ...(shortTexts ? { shortTexts } : {}),
    ...(leftAsRead ? { leftAsRead } : {}),
    ...(sfdmu ? { ofExport: sfdmu.file } : {}),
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
  if (!read) refuseLine(`--verify ${file} names no run of sandforge sync.`);
  let run: SyncRunKept;
  try {
    run = (await nodeSyncRunCreations(dirname(file), '').get(read.runId)) ?? read;
  } catch (err: unknown) {
    refuseLine(extractErrorMessage(err));
  }
  const organizationId = organizationIdOfRun(run);
  return {
    run,
    ...toldByTheRunFile(run),
    ...(organizationId !== undefined ? { targetOrgId: organizationId } : {}),
    source: run.sourceOrgId,
    // A run of the line's objects is named by the command alone.
    ...(run.configId === LINE_RUN && run.configName !== LINE_RUN
      ? { ofExport: run.configName }
      : {}),
  };
}

/**
 * The objects an SFDMU export gave its run, matched on the fields the run
 * matched them on, or why they are not known.
 */
async function objectsOfExport(
  path: string | undefined,
  { run, ofExport }: VerifySubject,
  target: string,
): Promise<{ objects: SyncObjectConfig[] } | { unknown: string }> {
  if (path === undefined) {
    return {
      unknown:
        `the run was of an SFDMU export, ${ofExport ?? ''}, which was not given: give ` +
        `${ownOptionWords(SFDMU_FLAG)} <export.json> to compare its fields through its mappings`,
    };
  }
  const match = Object.entries(run.matchFields ?? {}).flatMap(([object, fields]) =>
    Array.isArray(fields) ? [`${object}=${fields.join(',')}`] : [],
  );
  const read = await readSfdmuExport(
    { path, match },
    { source: run.sourceOrgId, target, batchSize: 200 },
  );
  return 'refusal' in read ? { unknown: read.refusal } : { objects: read.objects };
}

/** The exit code each verdict leaves. */
const VERDICT_EXIT: Readonly<Record<SyncRunVerification['verdict'], number>> = {
  verified: DONE_EXIT,
  partial: PARTIAL_EXIT,
  unstable: UNSTABLE_EXIT,
};

/**
 * What a verification found, as the command says it: the clone's lines for
 * what is there, its lookups and what changed since (`verificationLines`),
 * after what the run wrote of each object; then what the target rewrote on
 * the sample compared, and the contact points someone can be reached at.
 * Field names and counts: no value. Exported so it can be tested.
 */
export function syncVerificationLines(verification: SyncRunVerification, target: string): string[] {
  const [verdict, ...rest] = verificationLines(verification, target);
  const lines = [
    verdict,
    `  written: ${verification.writes
      .map(
        (w) =>
          `${w.objectApiName} ${[
            w.created > 0 ? `${w.created} created` : '',
            w.updated > 0 ? `${w.updated} written over` : '',
          ]
            .filter(Boolean)
            .join(', ')}`,
      )
      .join('; ')}`,
    ...leftAsReadLines(verification).map((line) => `  ${line}`),
    ...rest,
  ];
  if (verification.rewrittenUnchecked !== undefined) {
    lines.push(`fields not compared with the source: ${verification.rewrittenUnchecked}`);
  } else if (verification.rewritten.length > 0) {
    lines.push('fields, on a sample compared with the source as the run wrote it:');
    for (const o of verification.rewritten) {
      if (o.unchecked !== undefined) {
        lines.push(
          `  ${o.objectApiName}: not compared (${o.unchecked})` +
            (o.mayPass ? '; verify the run again once both orgs answer' : ''),
        );
        continue;
      }
      const apart = [
        (o.notInTarget ?? 0) > 0 ? `${o.notInTarget} no longer in ${target}` : '',
        o.targetChanged > 0 ? `${o.targetChanged} changed in ${target} since the run` : '',
        o.sourceChanged > 0 ? `${o.sourceChanged} changed in the source since the run began` : '',
        o.notInSource > 0 ? `${o.notInSource} no longer in the source` : '',
      ].filter(Boolean);
      // The fields it anonymized hold its pseudonyms, and are not compared.
      if (o.anonymized && o.anonymized.length > 0) {
        apart.push(
          `${o.anonymized.length} field(s) the run anonymized: ${o.anonymized.join(', ')}`,
        );
      }
      // Nothing compared says nothing of the fields: "0 compared, every
      // field as the run wrote it" vouched for records no one had read.
      lines.push(
        `  ${o.objectApiName}: ${o.compared === 0 ? 'none' : o.compared} compared` +
          (apart.length > 0 ? ` (not compared: ${apart.join(', ')})` : '') +
          (o.compared === 0
            ? ''
            : o.fields.length === 0
              ? ', every field as the run wrote it'
              : `, ${o.fields.length} field(s) ${target} holds otherwise: ` +
                o.fields.map((f) => `${f.field} on ${f.records}`).join(', ') +
                (o.anonymizationUnknown
                  ? ' — rewritten by the target, or anonymized by the run itself: not known, its ' +
                    'file having been kept before files named the fields a run anonymizes. ' +
                    '--verify of its --json summary, if it was run with --json, tells them ' +
                    "apart; so does the Sync page's history, for a run made there"
                  : " — rewritten as the run wrote them: the target's automation, or a value it sets itself")),
      );
      // The short texts it read, on their own line: most hold what the
      // source holds, and said among the fields it anonymized they counted
      // as pseudonyms.
      if (o.shortTexts && o.shortTexts.length > 0) {
        lines.push(
          `    ${o.shortTexts.length} short text(s) the run read for personal data, not compared: ` +
            o.shortTexts.join(', '),
        );
      }
      // The names of the source in the texts it anonymized: fields and counts.
      const on = (names: readonly SyncNamesLeft[]): string =>
        names.map((f) => `${f.field} on ${f.records}`).join(', ');
      if (o.namesLeft) {
        lines.push(
          `    a name of the source left, whole or half of it, in ${o.namesLeft.length} text(s) ` +
            `the run anonymized: ${on(o.namesLeft)} record(s)`,
        );
      }
      if (o.namesToRead) {
        lines.push(
          `    to read again, words that may be a name or say something else, in ` +
            `${o.namesToRead.length} text(s): ${on(o.namesToRead)} record(s)`,
        );
      }
    }
  }
  for (const words of peopleNotLookedForWords(verification)) {
    lines.push(`not looked for in the texts: ${words}`);
  }
  const points = verification.contactPoints;
  const named = points.fields.map((f) => `${f.objectApiName}.${f.field} ${f.values}`).join(', ');
  lines.push(
    points.reachable === 0 && points.records === 0
      ? 'contact points: no field the run wrote holds an email address or a phone number'
      : points.reachable === 0
        ? `contact points: none someone can be reached at, in ${points.records} record(s) read`
        : points.kept === true
          ? `contact points: ${points.reachable} someone can be reached at, in ${points.records} ` +
            `record(s) read, kept as the source holds them as the run was told (${named})`
          : `contact points: ${points.reachable} someone can be reached at, in ${points.records} ` +
            `record(s) read, which the run should have written unreachable (${named})`,
  );
  if (points.unchecked !== undefined) {
    lines.push(`contact points not all read: ${points.unchecked}`);
  }
  return lines;
}

/**
 * Verify what a run wrote, from the summary it printed with `--json` or from
 * its file: see the module's comment. Exported so it can be tested.
 */
export async function syncVerifyMain(argv: string[] = process.argv): Promise<void> {
  const t0 = Date.now();
  const args = parseSyncVerifyArgs(argv);
  const say = (line: string): void => {
    process[args.json ? 'stderr' : 'stdout'].write(`${saidLine(line)}\n`);
  };

  const file = runFileOf(args.subject);
  const subject =
    file !== undefined ? await subjectOfRunFile(file) : subjectOfSummary(args.subject);
  const { run } = subject;
  if (subject.targetOrgId === undefined && configTargetOf(run) !== args.target) {
    refuseLine(
      `The run wrote to ${configTargetOf(run)}, and what it wrote is verified in that org only: ` +
        `give --target ${configTargetOf(run)}.`,
    );
  }
  if (run.created.length === 0 && (run.overwritten ?? []).length === 0) {
    say('The run wrote no record: there is nothing of it to verify.');
    return;
  }
  if (syncRunWrites(run).length === 0) {
    say(
      'An earlier --remove of this run deleted every record it created and gave back every one ' +
        'it wrote over: there is nothing of it to verify.',
    );
    return;
  }

  // The configuration it ran, and the pairs it keeps between its runs, from
  // its store: a run of objects named on the line keeps neither.
  let objects: readonly SyncObjectConfig[] | undefined;
  let keepContactPoints = args.keepContactPoints || subject.keptContactPoints === true;
  let earlierCopies: Record<string, string> | undefined;
  let configurationUnknown: string | undefined;
  if (args.sfdmu !== undefined && subject.ofExport === undefined) {
    refuseLine(`The run was of no SFDMU export: leave ${SFDMU_FLAG} out.`);
  }
  if (subject.ofExport !== undefined) {
    const read = await objectsOfExport(args.sfdmu, subject, args.target);
    if ('unknown' in read) configurationUnknown = read.unknown;
    else ({ objects } = read);
  } else if (run.configId === AUTOPILOT_RUN) {
    configurationUnknown =
      'the run is an Autopilot copy, whose file does not say which of its fields it rewrote';
  } else if (run.configId !== LINE_RUN) {
    // The pairs of a run of the page are beside its file.
    const beside = args.store === undefined ? copiesBeside(file) : undefined;
    const pairsAt = async (copies: SyncIdMap, where: string): Promise<void> => {
      try {
        const pairs = await copies.load(run.configId, configOrgsOf(run));
        earlierCopies = Object.fromEntries(pairs);
      } catch (err: unknown) {
        say(`the pairs ${where} keeps could not be read: ${extractErrorMessage(err)}`);
      }
    };
    if (args.store === undefined) {
      configurationUnknown = mappingsUnknownWords(
        { run, runFile: file },
        ownOptionWords('--store'),
      );
      if (beside) await pairsAt(beside, 'VS Code');
    } else {
      const config = new SyncConfigStore(
        fileConfigStore(join(args.store, 'configStore.json')),
      ).load(run.configId);
      if (config) {
        objects = config.objects;
        keepContactPoints ||= config.keepContactPoints === true;
        // One that says it anonymizes nothing settles what its file does not say.
        if (config.anonymize === false) delete subject.anonymizationUnknown;
      } else {
        configurationUnknown = `${args.store} keeps no configuration ${run.configId}`;
      }
      await pairsAt(nodeSyncIdMap(args.store), args.store);
    }
  }

  say(`sandforge sync --verify  ${args.subject}  in ${args.target}`);
  const session = await loadOrg(args.target);
  const conn = makeConn(session);
  const org = await readOrgRecord(args.target, () => typeTarget(conn));
  if (
    subject.targetOrgId !== undefined &&
    subject.targetOrgId.slice(0, 15) !== org.id.slice(0, 15)
  ) {
    process.stderr.write(`${refusedLine(otherOrgRefusal(args.target, subject, 'verify'))}\n`);
    process.exit(1);
  }
  const sourceAlias = args.source ?? subject.source;
  let source: SourceOrg | { unavailable: string };
  try {
    source = verifiedOrg(makeConn(await loadOrg(sourceAlias)), 'sandforge sync --verify source');
  } catch (err: unknown) {
    source = {
      unavailable: `the org the run read from, ${sourceAlias}, could not be reached: ${extractErrorMessage(err)}`,
    };
  }
  const input: SyncRunToVerify = {
    run,
    ...(objects ? { objects } : {}),
    ...(earlierCopies ? { earlierCopies } : {}),
    ...(subject.writtenWithout ? { writtenWithout: subject.writtenWithout } : {}),
    ...(subject.lookupsLeftOut ? { lookupsLeftOut: subject.lookupsLeftOut } : {}),
    ...(subject.anonymized ? { anonymized: subject.anonymized } : {}),
    ...(subject.anonymizationUnknown ? { anonymizationUnknown: true } : {}),
    ...(configurationUnknown !== undefined ? { configurationUnknown } : {}),
    keepContactPoints,
  };
  // Its entry in this machine's audit trail, as the panel's Verify records
  // one: the command line's recorded none, and Reports said nothing of it.
  let verification: SyncRunVerification;
  try {
    verification = withLeftAsRead(
      withShortTextsApart(
        await new SyncRunVerifier({
          target: verifiedOrg(conn, 'sandforge sync --verify'),
          source,
        }).verify(input),
        subject.shortTexts,
      ),
      subject.leftAsRead,
    );
  } catch (err: unknown) {
    auditVerifyRun('sync', run.runId, org.id, undefined, session);
    throw err;
  }
  auditVerifyRun(
    'sync',
    run.runId,
    org.id,
    { verdict: verification.verdict, totals: syncVerificationTotals(verification) },
    session,
  );

  if (args.json) {
    process.stdout.write(
      `${JSON.stringify(
        {
          tool: 'sandforge-sync',
          version: 1,
          action: 'verify',
          summary: args.subject,
          target: args.target,
          targetOrgId: org.id,
          source: sourceAlias,
          runId: run.runId,
          result: verification,
          elapsedMs: elapsedSince(t0),
        },
        null,
        2,
      )}\n`,
    );
  } else {
    for (const line of syncVerificationLines(verification, args.target)) say(line);
    say(`\ndone in ${elapsedSince(t0)}ms`);
  }
  const code = VERDICT_EXIT[verification.verdict];
  if (code !== DONE_EXIT) process.exit(code);
}
