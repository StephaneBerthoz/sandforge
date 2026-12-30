/* eslint-disable no-console */
/**
 * `sandforge clone --record <id> --source <alias> --as-apex <dir>`: the Apex
 * test class of a clone of one record, written to `<dir>`. The record and
 * what its clone takes are read from the one org and prepared as a run
 * prepares them, every field told as personal anonymized, into a writer that keeps
 * the rows; nothing is written to the org.
 *
 * In a module of its own so that the clone does not grow; `sandforge-clone.ts`
 * starts it on `--as-apex`.
 */
import { basename, dirname, join, resolve } from 'node:path';
import type { Connection } from 'jsforce';
import type { ForgeTraversalDepth } from '@sandforge/shared';
import { loadOrg, makeConn } from '../sfSession.js';
import { refuseUnreadArguments, SF_ALIAS_RE, type CommandFlags } from '../commandLine.js';
import { typedWord } from '../invocation.js';
import {
  acceptUnreadClassificationOf,
  type AcceptUnreadClassificationArgs,
} from '../acceptUnreadClassification.js';
import { refusedLine } from '../runRefused.js';
import { noteRefusal, USAGE } from '../jsonFailure.js';
import { elapsedSince } from '../elapsedSince.js';
import {
  adaptDescribe,
  describeObjectInfo,
  describeOnce,
  fieldInfosOf,
} from '../sandforge-clone.js';
import { HELP } from './args.js';
import { saidLine, saidLines } from '../saidLine.js';
import { GraphDiscoveryService } from '../../src/modules/forge/GraphDiscoveryService.js';
import type { ForgeExecutorDeps } from '../../src/modules/forge/ForgeExecutor.js';
import {
  classificationOfTheMetLines,
  forgeClassificationLines,
} from '../../src/modules/forge/forgeClassification.js';
import { queryAllPages } from '../../src/modules/forge/queryAllPages.js';
import { PIIDetector, personalFieldsByApiName } from '../../src/core/precheck/PIIDetector.js';
import {
  readOrgClassification,
  toolingReadOf,
} from '../../src/core/precheck/readOrgClassification.js';
import {
  ACCEPT_UNREAD_CLASSIFICATION,
  CLASSIFICATION_UNREAD,
} from '../../src/core/precheck/unreadClassification.js';
import { readRecordTypePicklists } from '../../src/core/metadata/recordTypePicklists.js';
import {
  apexCheckLine,
  isApexClassName,
  type ApexTestClass,
  type ApexTestClassRefused,
  type ApexTestClassWritten,
} from '../../src/modules/forge/apexFixture/apexTestClass.js';
import {
  apexFileThere,
  apexPathsIn,
  writeApexFiles,
  type ApexFilePaths,
} from '../../src/modules/forge/apexFixture/apexFiles.js';
import {
  classClassificationRefusal,
  planRecordAsApex,
  recordAsApexClass,
} from '../../src/modules/forge/apexFixture/recordAsApex.js';

/** What `--as-apex` reads of its line. */
export const AS_APEX_FLAGS: CommandFlags = {
  switches: ['--json'],
  values: [
    '--as-apex',
    '--record',
    '--source',
    '--depth',
    '--custom-depth',
    '--max',
    ACCEPT_UNREAD_CLASSIFICATION,
  ],
};

/** The line of `--as-apex`, read and checked. */
export interface AsApexArgs extends AcceptUnreadClassificationArgs {
  dir: string;
  record: string;
  source: string;
  depth: ForgeTraversalDepth;
  customDepth?: number;
  maxRecordsPerObject?: number;
  className?: string;
  json: boolean;
}

/** The flags that do what a refusal says to, in the words of the panel. */
const ON_THIS_LINE: Partial<Record<ApexTestClassRefused['code'], string>> = {
  APEX_TOO_MANY_RECORDS: '--depth direct, and --max <n> of each object',
  APEX_REQUIRED_RECORD: '--depth full, or --record <id> with the Id of the record it names',
  APEX_NOT_ANONYMIZED: '--depth direct, or --record <id> with the Id of another record',
};

/** The refusals the line itself answers, by a flag of it: exit 2, as a clone's. */
const REFUSED_LINE: ReadonlySet<ApexTestClassRefused['code']> = new Set<
  ApexTestClassRefused['code']
>(['APEX_TOO_MANY_RECORDS', CLASSIFICATION_UNREAD]);

/** The flags that do what `refused` says to, on a line that asked for `depth`. */
export function onThisLineOf(
  { code, noDepthHelps }: ApexTestClassRefused,
  depth: ForgeTraversalDepth,
): string | undefined {
  // No deeper clone creates such a record: a smaller one may go without what names it.
  if (noDepthHelps) {
    const another = '--record <id> with the Id of another record';
    return depth === 'direct' ? another : `${another}, or --depth direct`;
  }
  return ON_THIS_LINE[code];
}

/** The most fields named on a line of the terminal: the class and --json name them all. */
const FIELDS_NAMED = 10;

/** The most levels discovery walks from a record, whatever it is asked for. */
const MOST_LEVELS = 10;

const RECORD_ID_RE = /^[A-Za-z0-9]{15}(?:[A-Za-z0-9]{3})?$/;

/**
 * The line read, or the refusal of it, exit 2: what to give instead. A
 * `--target` is refused by name: the class writes to no org. Exported so it
 * can be tested.
 */
export function asApexArgsOf(args: readonly string[]): AsApexArgs | { refused: string } {
  if (args.includes('--target')) {
    return {
      refused:
        '--as-apex writes to no org: give --source alone, the org that holds the record, and ' +
        'leave out --target. Nothing was run.',
    };
  }
  const value = (flag: string): string | undefined => {
    const at = args.indexOf(flag);
    return at >= 0 ? args[at + 1] : undefined;
  };
  const given = value('--as-apex');
  const record = value('--record');
  const source = value('--source');
  if (given === undefined || record === undefined || source === undefined) {
    return {
      refused:
        '--as-apex <dir> takes --record <id> and --source <alias>: the record to write a test ' +
        'class of, and the org that holds it. Nothing was run.',
    };
  }
  if (!RECORD_ID_RE.test(record)) {
    return {
      refused: `--record ${record} is no record Id: 15 or 18 letters and digits. Nothing was run.`,
    };
  }
  if (!SF_ALIAS_RE.test(source)) {
    return { refused: `--source ${source} is no org alias or username. Nothing was run.` };
  }
  const levels = value('--custom-depth');
  const depth = value('--depth') ?? (levels === undefined ? 'direct' : 'custom');
  if (depth !== 'direct' && depth !== 'full' && depth !== 'custom') {
    return {
      refused:
        `--depth ${depth} is not read with --as-apex: give direct (the default), full or ` +
        'custom. Nothing was run.',
    };
  }
  if (levels !== undefined && depth !== 'custom') {
    return {
      refused:
        `--custom-depth goes with --depth custom: give --depth custom --custom-depth ${levels}, ` +
        `or --depth ${depth} alone. Nothing was run.`,
    };
  }
  const count = (flag: string, most?: number): number | undefined | { refused: string } => {
    const given = value(flag);
    if (given === undefined) return undefined;
    const n = Number(given);
    return Number.isInteger(n) && n >= 1 && n <= (most ?? n)
      ? n
      : {
          refused:
            `${flag} ${given} is not read: give a whole number ` +
            `${most === undefined ? 'of 1 or more' : `from 1 to ${most}`}. Nothing was run.`,
        };
  };
  const customDepth = count('--custom-depth', MOST_LEVELS);
  const max = count('--max');
  for (const n of [customDepth, max]) if (typeof n === 'object') return n;
  // A file named in place of a folder names the class.
  const named = /\.cls$/i.test(given) ? basename(given).slice(0, -'.cls'.length) : undefined;
  if (named !== undefined && !isApexClassName(named)) {
    return {
      refused:
        `--as-apex ${given} names no Apex class: a letter first, then letters, digits and ` +
        'single underscores, 40 at most, no underscore last. Nothing was run.',
    };
  }
  return {
    dir: named === undefined ? given : dirname(given),
    record,
    source,
    depth,
    ...(depth === 'custom' ? { customDepth: (customDepth as number | undefined) ?? 5 } : {}),
    ...(typeof max === 'number' ? { maxRecordsPerObject: max } : {}),
    ...(named !== undefined ? { className: named } : {}),
    ...acceptUnreadClassificationOf(args),
    json: args.includes('--json'),
  };
}

/** The lines a class written ends on: where, what it holds, and the check to run. Exported so it can be tested. */
export function asApexLines(
  written: ApexTestClassWritten,
  clsPath: string,
  source: string,
): string[] {
  const records = written.objects.reduce((sum, o) => sum + o.records, 0);
  const { leftOut, textsReplaced, textsAsRead, valuesAsRead, judgedByName, moreObjects } = written;
  const more = valuesAsRead.length - FIELDS_NAMED;
  const setup = written.notCreated.filter((o) => o.why === 'setupRecord');
  const notCreated = new Set(
    written.notCreated.filter((o) => o.why !== 'setupRecord').map((o) => o.objectApiName),
  );
  return [
    `wrote ${clsPath} and its -meta.xml: ${records} record(s) of ${written.objects.length} object(s)`,
    ...(leftOut.length > 0
      ? [`left out: ${leftOut.length} field(s), named at the top of the class with why`]
      : []),
    ...(notCreated.size > 0
      ? [
          `not created, or not all of them: ${[...notCreated].join(', ')}, with why at the top ` +
            'of the class',
        ]
      : []),
    ...setup.map(
      ({ objectApiName, records, names }) =>
        `not created: ${records} ${objectApiName}: each must name a ${names} of the org's setup, ` +
        'which no class creates',
    ),
    ...(moreObjects
      ? ['the clone stopped looking for related objects: records of others may be missing']
      : []),
    ...(textsReplaced.length > 0 ? [`given a fixed value: ${textsReplaced.join(', ')}`] : []),
    ...(textsAsRead.length > 0
      ? [`as the org holds them, to read before you commit: ${textsAsRead.join(', ')}`]
      : []),
    ...(valuesAsRead.length > 0
      ? [
          'picklists, numbers, dates, times and checkboxes as the org holds them, to read too: ' +
            valuesAsRead.slice(0, FIELDS_NAMED).join(', ') +
            (more > 0 ? ` and ${more} more, all named at the top of the class` : ''),
        ]
      : []),
    ...(judgedByName.length > 0
      ? [
          'personal fields told by name alone, how the org classifies them not being read; read ' +
            `every value of theirs before you commit: ${judgedByName.join(', ')}`,
        ]
      : []),
    'check it in the org, nothing saved, from the project that holds it:',
    `  ${apexCheckLine(written.className, source)}`,
  ];
}

/** The reads of one org a clone's rows are prepared through: no writer, the rehearsal's in its place. */
function readsOf(conn: Connection, describe: ReturnType<typeof describeOnce>): ForgeExecutorDeps {
  const refuseWrite = async (): Promise<never> => {
    throw new Error('--as-apex writes to no org.');
  };
  return {
    queryRecords: async (_org, soql, onTruncated) => {
      const { records, truncated } = await queryAllPages<Record<string, unknown>>(
        {
          query: async (q) => conn.query<Record<string, unknown>>(q),
          queryMore: async (url) => conn.queryMore<Record<string, unknown>>(url),
        },
        soql,
      );
      if (truncated) onTruncated?.();
      return records;
    },
    describeFields: async (org, name) => fieldInfosOf(await describe(org, name)),
    isObjectCreatable: async (org, name) => (await describe(org, name)).createable !== false,
    describeObject: async (_org, name) => describeObjectInfo(conn, name),
    recordTypePicklists: async (_org, name, recordTypeId) =>
      readRecordTypePicklists(conn, name, recordTypeId),
    insertRecords: refuseWrite,
    updateRecords: refuseWrite,
  };
}

/** `--as-apex`: see the module's comment. Exits 2 on its line, 1 when the class is refused. */
export async function asApexMain(argv: string[]): Promise<void> {
  const t0 = Date.now();
  const line = argv.slice(2);
  if (line.includes('-h') || line.includes('--help')) {
    process.stdout.write(HELP);
    process.exit(0);
  }
  // Named before any other word: a clone's line with --as-apex added holds one.
  if (!line.includes('--target')) refuseUnreadArguments(line, AS_APEX_FLAGS);
  const args = asApexArgsOf(line);
  const refuseLine = (message: string): never => {
    noteRefusal(USAGE, message);
    process.stderr.write(`${saidLines(message)}\n`);
    process.exit(2);
  };
  if ('refused' in args) return refuseLine(args.refused);
  const say = (text: string): void => (args.json ? console.error : console.log)(saidLine(text));
  /** With --json, the summary on stdout: what the class holds, or why none was written. */
  const end = (code: number, result: ApexTestClass, files?: ApexFilePaths): void => {
    if (args.json) {
      const facts = result.ok
        ? {
            className: result.className,
            files,
            objects: result.objects,
            leftOut: result.leftOut,
            notCreated: result.notCreated,
            ...(result.moreObjects ? { moreObjects: true } : {}),
            textsReplaced: result.textsReplaced,
            textsAsRead: result.textsAsRead,
            valuesAsRead: result.valuesAsRead,
            judgedByName: result.judgedByName,
            updates: result.updates,
            check: apexCheckLine(result.className, args.source),
          }
        : { refused: { code: result.code, message: result.message } };
      process.stdout.write(
        `${JSON.stringify(
          {
            tool: 'sandforge-clone',
            version: 1,
            action: 'as-apex',
            source: args.source,
            record: args.record,
            ...facts,
            elapsedMs: elapsedSince(t0),
          },
          null,
          2,
        )}\n`,
      );
    }
    if (code !== 0) process.exit(code);
  };

  say(`sandforge clone  --as-apex  ${args.source}  --record ${args.record}`);
  say('anonymize: on, every field told as personal; nothing is written to the org');
  const org = args.source;
  const conn = makeConn(await loadOrg(org));
  const describe = describeOnce(async (_org, name) => conn.sobject(name).describe());
  const detector = new PIIDetector();
  const discovery = new GraphDiscoveryService({
    describeObject: async (_org, name) => adaptDescribe(await describe(org, name)),
    queryCount: async (_org, soql, _signal, options) =>
      (await conn.query(soql, options?.all ? { scanAll: true } : undefined)).totalSize,
    detectPII: (fields) => personalFieldsByApiName(detector, fields),
    readFieldClassification: async (_org, objects) =>
      readOrgClassification(toolingReadOf(conn), objects),
    describeGlobal: async () =>
      (await conn.describeGlobal()).sobjects.map((s) => ({
        name: s.name,
        keyPrefix: s.keyPrefix ?? null,
      })),
  });
  say('discovery…');
  const plan = await planRecordAsApex(
    { discovery },
    {
      orgId: org,
      recordId: args.record,
      depth: args.depth,
      ...(args.customDepth !== undefined ? { customDepth: args.customDepth } : {}),
      ...(args.maxRecordsPerObject !== undefined
        ? { maxRecordsPerObject: args.maxRecordsPerObject }
        : {}),
      ...(args.acceptUnreadClassification !== undefined
        ? { acceptUnreadClassification: args.acceptUnreadClassification }
        : {}),
    },
  );
  /** The end of a line whose class is refused: why, then what to give instead. */
  const refuse = (refused: ApexTestClassRefused): void => {
    process.stderr.write(`${refusedLine(refused)}\n`);
    const onThisLine = onThisLineOf(refused, args.depth);
    if (onThisLine !== undefined) process.stderr.write(`On this line: ${saidLine(onThisLine)}.\n`);
    end(REFUSED_LINE.has(refused.code) ? 2 : 1, refused);
  };
  // Refused before a record is read; its own lines say what the org answered.
  const unread = classClassificationRefusal(plan);
  if (unread) return refuse(unread);
  if (plan.classification) {
    for (const text of forgeClassificationLines(plan.classification)) say(text);
  }
  const className = args.className ?? plan.defaultClassName;
  const dir = resolve(args.dir);
  // Before the records are read: the class would not be written over it.
  const there = apexFileThere(apexPathsIn(dir, className));
  if (there !== undefined) {
    return refuseLine(
      `${there} is there already: move it, or name another class with ` +
        `--as-apex ${typedWord(join(args.dir, `${className}2.cls`))}. No class was written.`,
    );
  }
  say(`reading what the clone of ${args.record} takes…`);
  const result = await recordAsApexClass(
    {
      reads: readsOf(conn, describe),
      discovery,
      apiVersion: conn.version,
      onClassified: (objects, said) => {
        for (const text of classificationOfTheMetLines(objects, said)) say(text);
      },
    },
    plan,
    className,
  );
  if (!result.ok) return refuse(result);
  const files = writeApexFiles(dir, result);
  for (const text of asApexLines(result, files.cls, args.source)) say(text);
  end(0, result, files);
}
