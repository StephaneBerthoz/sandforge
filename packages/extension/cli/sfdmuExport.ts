/**
 * `sandforge sync --sfdmu <export.json>`: an SFDMU export run between two
 * orgs, with no editor. The file is read as the panel's SFDMU Import reads it
 * (`SfdmuImporter`), what Sync does otherwise than SFDMU is printed, and its
 * objects then go through the run of `sandforge sync`: the same gate, dry run,
 * run file and `--remove`. Whatever keeps the export from running as it is is
 * refused here, before any org is reached, with what to give or to change.
 */

import { readFile, stat } from 'node:fs/promises';
import { basename, join } from 'node:path';
import {
  groupImportNotes,
  soqlRootQueryIssue,
  type MigrationImportNote,
  type MigrationImportNoteCode,
  type SyncConfig,
  type SyncMatchedObject,
  type SyncObjectConfig,
} from '@sandforge/shared';
import { syncExecutePayloadSchema } from '../src/bridge/validatePayload.js';
import { SfdmuImporter, SfdmuRefusal } from '../src/modules/migration/SfdmuImporter.js';
import { commandOf, typedWord } from './invocation.js';
import { MATCH_FLAG, matchKeysOfLine } from './syncMatchKeys.js';

/** The flag that runs an SFDMU export. */
export const SFDMU_FLAG = '--sfdmu';

/** SFDMU's name for the CSV files beside an export, where a line gives an org. */
const CSV_FILES = 'csvfile';

/** The file SFDMU reads in the folder its `--path` names. */
const EXPORT_FILE = 'export.json';

/** What a line of `--sfdmu` cannot give: the export holds it, or a run of one keeps none. */
const HELD_BY_THE_EXPORT = ['--object', '--where', '--operation', '--store'] as const;

/** `--help` of the command, on an export. */
export const SFDMU_HELP = `Run an SFDMU export:
  pnpm exec tsx packages/extension/cli/sandforge-sync.ts \\
    --sfdmu <export.json> --source <alias> --target <alias> [--dry-run] [--json]

  --sfdmu <export.json>  the export.json, or the folder that holds it, with its
                         FieldMapping.csv and ValueMapping.csv. Read as the
                         panel's SFDMU Import reads it: its objects, filters,
                         operations, keys and mappings. What Sync does
                         otherwise than SFDMU is printed first, object by
                         object, on stderr with --json, which lists it under
                         sfdmu.notes. Then it runs as any sync does: --dry-run
                         writes nothing, a run keeps its file, and --remove
                         takes it back. Emails and phone numbers are written
                         unreachable unless --keep-contact-points, but for
                         those of an object's key, written as read.
                         ${MATCH_FLAG} <Object>=<Field>[,<Field>...] gives an
                         object of the export other fields to be matched on
                         than its externalId. An object whose key Sync cannot
                         hold is refused without it, exit 2, before any org is
                         reached; so are a file that is no export, and an org
                         named csvfile: Sync runs between two orgs. Not with
                         --object, --where, --operation, --config-file or
                         --store. --verify takes it too, for a run of one.
`;

/** What a line of `--sfdmu` asks. */
export interface SfdmuLine {
  /** The export, or the folder that holds it, as given. */
  path: string;
  /** Each value given to `--match`. */
  match: readonly string[];
}

/** What a run of an export takes from the rest of its line. */
interface SfdmuRunLine {
  source: string;
  target: string;
  /** The records per write call, for every object: an export says none per object. */
  batchSize: number;
}

/** Why `alias` names no org here: SFDMU's `csvfile` stands for files. */
function csvFilesRefusal(flag: '--source' | '--target'): string {
  return flag === '--source'
    ? `--source ${CSV_FILES} is not an org: SFDMU then reads the records from CSV files beside ` +
        "the export, and Sync reads them from an org. Give the source org's alias, or load each " +
        "file with Seed's CSV Upload in the panel."
    : `--target ${CSV_FILES} is not an org: SFDMU then writes CSV files, and Sync writes to an ` +
        "org. Give the target org's alias, or keep the records in files " +
        'as a Frozen Dataset (sandforge frozen).';
}

/**
 * The export a line names, nothing when it names none, or why the line is
 * refused, before the file is read.
 *
 * @param line - The words given to `--sfdmu` and `--match`, the two orgs, and
 *   whether the line holds a flag.
 */
export function sfdmuOfLine(line: {
  paths: readonly string[];
  match: readonly string[];
  source: string | undefined;
  target: string | undefined;
  has: (flag: string) => boolean;
}): SfdmuLine | { refusal: string } | undefined {
  const { paths, match, source, target } = line;
  if (paths.length === 0) return undefined;
  if (paths.length > 1) {
    return { refusal: `${SFDMU_FLAG} takes one export, not ${paths.length}: run them one by one.` };
  }
  const given = HELD_BY_THE_EXPORT.filter(line.has);
  if (given.length > 0) {
    return {
      refusal:
        `${SFDMU_FLAG} takes its objects, filters and operations from the export: ` +
        `${given.join(', ')} cannot be given with it.`,
    };
  }
  if (!source || !target) {
    return { refusal: `${SFDMU_FLAG} wants --source and --target, the two orgs it runs between.` };
  }
  if (source.toLowerCase() === CSV_FILES) return { refusal: csvFilesRefusal('--source') };
  if (target.toLowerCase() === CSV_FILES) return { refusal: csvFilesRefusal('--target') };
  return { path: paths[0], match };
}

/** One note of an export, as `--json` lists it. */
export interface SfdmuRunNote extends MigrationImportNote {
  /** The note in words, as the command prints it. */
  message: string;
}

/** An export as a run takes it. */
export interface SfdmuRun {
  /** The file read. */
  file: string;
  /** What the run's file calls the configuration it ran. */
  name: string;
  objects: SyncObjectConfig[];
  /** The objects it only reads, found in the target for the others' lookups (`SyncConfig.matched`). */
  matched?: SyncMatchedObject[];
  notes: SfdmuRunNote[];
}

/** The notes that say which fields an object is matched on, or why on none. */
const KEY_NOTES: ReadonlySet<MigrationImportNoteCode> = new Set([
  'updateKey',
  'defaultKey',
  'upsertKey',
  'personNameKey',
  'unusableKey',
  'parentKey',
  'unnamedParentKey',
  'contactPointKey',
]);

/** Whether a run finds the target's records of an object by a key. */
const isMatched = (object: SyncObjectConfig): boolean =>
  object.operation === 'update' || object.operation === 'upsert';

/**
 * The clone that copies what an export's one filtered object reaches: SFDMU
 * reads of a `master: false` object the records the others need, where Sync
 * reads them all. Undefined with no such object or several, and for a filter
 * the clone does not take.
 *
 * @param orgs - The two orgs of the line.
 */
function cloneInstead(
  objects: readonly SyncObjectConfig[],
  notes: readonly MigrationImportNote[],
  orgs: { source: string; target: string },
): { root: string; line: string } | undefined {
  const said = (code: MigrationImportNoteCode, object: string): MigrationImportNote | undefined =>
    notes.find((note) => note.code === code && note.object === object);
  const roots = objects.filter(
    (object) => object.where?.trim() && !said('notMaster', object.objectApiName),
  );
  if (roots.length !== 1) return undefined;
  const [{ objectApiName: root, where, orderBy }] = roots;
  const limit = said('limit', root)?.detail;
  const query =
    `SELECT Id FROM ${root} WHERE ${where}` +
    (orderBy ? ` ORDER BY ${orderBy}` : '') +
    (limit ? ` LIMIT ${limit}` : '');
  if (soqlRootQueryIssue(query) !== undefined) return undefined;
  const words = ['--source', orgs.source, '--target', orgs.target, '--query', query, '--dry-run'];
  return { root, line: `${commandOf('clone')} ${words.map((word) => typedWord(word)).join(' ')}` };
}

/** What a note's words name beside its detail. */
interface NoteContext {
  objects: readonly string[];
  /** The lookup the note names (`MigrationImportNote.lookup`), when it names one. */
  lookup: string;
  target: string;
  clone: { root: string; line: string } | undefined;
}

/**
 * Each note in the command's words: what stands for a row or a button of the
 * page is a flag here, or the export itself.
 */
const NOTE_WORDS: Readonly<
  Record<MigrationImportNoteCode, (detail: string, context: NoteContext) => string>
> = {
  excluded: () => 'left out: the export marks it excluded.',
  readonlyMatched: (detail) =>
    "its operation is Readonly, SFDMU's own when the file names none: nothing is written to it. " +
    `Its records are found in the target by ${detail}, and the lookups of the other objects ` +
    'name those. One the target holds none of, or several, leaves its lookups with the ' +
    "source's ids: the run and --dry-run count them.",
  readonly: () =>
    "its operation is Readonly, SFDMU's own when the file names none, and its key is Id: " +
    "nothing is written to it, and the lookups at its records go with the source's ids, which " +
    'only an org copied from the source holds. Key it on another field to have them found.',
  readonlyNoKey: (detail) =>
    `left out: it is only read, and Sync cannot find its records in the target by ${detail}. ` +
    'A key is one to five fields of the object, or of a parent one relationship away. Until ' +
    "the export's externalId is one, the lookups at its records go with the source's ids.",
  noQuery: () => 'left out: it has no query, and SFDMU leaves such an object out.',
  unknownOperation: (detail) =>
    `left out: "${detail}" is no operation of SFDMU's, which reads it as Readonly.`,
  deletesElsewhere: (detail) =>
    `left out: ${detail} deletes in the source org or along a hierarchy, and Sync does neither.`,
  mockAllFields: () =>
    'left out: SFDMU writes fake values into all its fields, and Sync, which has none, would ' +
    "copy the real ones. To copy the object, name in the export's mockFields only the fields " +
    'to keep out.',
  notCopied: () =>
    'left out: no copy of Sync writes this object. It holds users and their access, metadata, ' +
    "a record's history, feed or sharing rows, files, or what the platform keeps for itself. " +
    "The record type of the other objects' records is still matched by its name.",
  csvSource: (detail) =>
    `left out: the export reads its records from ${detail} (useSourceCSVFile), and Sync reads ` +
    "them in the source org. Seed's CSV Upload, in the panel, loads the file into an org.",
  duplicate: (detail) =>
    `another entry of it, ${detail}, is left out: a run holds an object once. Put that entry in ` +
    'an export of its own to run it.',
  delete: (detail) =>
    `${detail} works differently here. SFDMU deletes what its query selects in the target; Sync ` +
    'deletes, into the recycle bin, the target records that hold the ids it reads in the source.',
  updateKey: (detail) =>
    `each record to update is found by ${detail}, the export's key. A record with an empty ` +
    'field there, one the target does not hold, or one it holds twice, is refused: --dry-run ' +
    'counts them.',
  defaultKey: (detail, { objects }) =>
    `the export names no externalId: SFDMU goes by the record's name, and Sync matches on ` +
    `${detail}. An object with no Name field needs other fields to match on: ` +
    matchToGive(objects),
  upsertKey: (detail) =>
    `matched on ${detail}, the export's key. A record with an empty field there is refused, ` +
    'not created, and so are two records that hold the same values there, rather than one ' +
    'picked: --dry-run counts them.',
  personNameKey: () =>
    'the export matches on Name, which Salesforce makes from the first and last names and lets ' +
    'nobody write. Sync matches on LastName and FirstName, and refuses a record with no first ' +
    'name.',
  unusableKey: (detail, { objects }) =>
    `Sync cannot hold its key ${detail}: it matches on one to five fields of the object, and ` +
    `never on Id. Give ${matchToGive(objects)}.`,
  parentKey: (detail, { objects }) =>
    `Sync cannot hold its key ${detail}: it goes through a parent the export does not match on ` +
    `the same field. Give ${matchToGive(objects)}, a lookup among them if it takes one.`,
  unnamedParentKey: (detail, { objects, lookup }) =>
    `Sync cannot hold its key ${detail}: no object of the export has the name of the ` +
    'relationship it goes through, so the export does not say which object that is. Its lookup ' +
    `is ${lookup}: give ${objects.map((object) => `${MATCH_FLAG} ${object}=${lookup}`).join(' ')} ` +
    'if the export copies the parent, with the other fields of the key; otherwise, fields of ' +
    'the object itself.',
  contactPointKey: (detail) =>
    `its key holds ${detail}, written as read: the target org's automation can reach these ` +
    'addresses or numbers. To write them unreachable, key it on other fields, in the ' +
    `export's externalId or with ${MATCH_FLAG} for an update or an upsert.`,
  fieldMappingOff: (detail) =>
    `useFieldMapping is off: SFDMU ignores its field mappings (${detail}), and so does Sync.`,
  valueRows: (detail) =>
    `these rows of ValueMapping.csv are not applied: ${detail}. A row maps one exact value to ` +
    'another, with no regular expression, no eval and no empty value.',
  notMaster: (_detail, { clone }) =>
    'master is false: SFDMU copies only the records the other objects need, and Sync reads ' +
    'every record its filter selects.' +
    (clone === undefined
      ? ' Add a WHERE to its query to read fewer.'
      : ` To copy the records ${clone.root} chooses with what each reaches: ` + clone.line),
  limit: (detail) =>
    `LIMIT ${detail} is not carried: Sync reads every record its filter selects. Add a range of ` +
    'CreatedDate to its WHERE to read fewer.',
  queryClause: (detail) => `"${detail}" in its query is not carried: Sync does not run the query.`,
  queryUnread: () =>
    'its query could not be read, so no filter comes from it: Sync reads every record of it.',
  whereRefused: () =>
    'its WHERE does more than filter, with a subquery for instance: rewrite it in the export.',
  deleteOldData: (_detail, { objects, target }) =>
    "deleteOldData is not carried: the target's old records are not deleted first. To start " +
    `from none: ${commandOf('empty')} --target ${typedWord(target)} --objects ` +
    `${objects.join(',')} --dry-run`,
  mockFields: (detail) =>
    `SFDMU writes fake values into ${detail}. Sync has none, and leaves these fields out rather ` +
    'than copy their real values. A required one fails the record: take it out of mockFields ' +
    'to copy it.',
  nameDiffers: (detail) =>
    `the file names it ${detail}, and its query selects this object: SFDMU goes by the query, ` +
    'and so does Sync.',
  settings: (detail) => `not carried: ${detail}. Sync does not read these settings of the export.`,
  everyField: (detail) =>
    `its query selects ${detail}, not a list of fields Sync can follow, so Sync copies every ` +
    "field the source org describes. To leave one out, add it to the export's excludedFields.",
  contactPoints: () =>
    'every email address is written under .invalid and every phone number as a fictional one, ' +
    "where SFDMU copies them as read. The fields of an object's key, its externalId or its " +
    `${MATCH_FLAG}, are written as read all the same. --keep-contact-points copies them all ` +
    'as read.',
  objectSets: (detail) =>
    `its ${detail} object sets run as one, in the order their lookups decide, where SFDMU runs ` +
    'one set after the other.',
  mappingFileUnread: (detail) =>
    `${detail} was not read: it does not have the columns SFDMU expects, so none of its ` +
    'mappings is applied.',
};

/** The `--match` a line gives each of `objects`, its fields left to fill in. */
function matchToGive(objects: readonly string[]): string {
  return objects.map((object) => `${MATCH_FLAG} ${object}=<Field>[,<Field>...]`).join(' ');
}

/** The lines the notes of an export are printed as, those that say the same thing once. */
export function sfdmuNoteLines(run: Pick<SfdmuRun, 'file' | 'notes'>): string[] {
  const keyOf = ({ code, detail, lookup }: Pick<SfdmuRunNote, 'code' | 'detail' | 'lookup'>) =>
    `${code} ${detail ?? ''} ${lookup ?? ''}`;
  const words = new Map(run.notes.map((note) => [keyOf(note), note]));
  return [
    `SFDMU export: ${run.file}`,
    ...groupImportNotes(run.notes).map(({ objects, ...note }) => {
      const message = words.get(keyOf(note))?.message ?? '';
      return `  ${objects.length > 0 ? `${objects.join(', ')}: ` : ''}${message}`;
    }),
  ];
}

/** The notes in words: each names every object it is said of, where its words name one. */
function worded(
  notes: readonly MigrationImportNote[],
  objects: readonly SyncObjectConfig[],
  orgs: { source: string; target: string },
): SfdmuRunNote[] {
  const clone = cloneInstead(objects, notes, orgs);
  const groups = groupImportNotes(notes);
  return notes.map((note) => {
    const said = groups.find(
      ({ code, detail, lookup }) =>
        code === note.code && detail === note.detail && lookup === note.lookup,
    );
    return {
      ...note,
      message: NOTE_WORDS[note.code](note.detail ?? '', {
        objects: said?.objects ?? [],
        lookup: note.lookup ?? '',
        target: orgs.target,
        clone,
      }),
    };
  });
}

/** The export's file: the one given, or `export.json` in the folder given, as SFDMU takes one. */
async function exportFileOf(path: string): Promise<string> {
  return (await stat(path)).isDirectory() ? join(path, EXPORT_FILE) : path;
}

/**
 * The objects with the fields the line matches them on in place of the
 * export's key, or why it cannot: an object the export does not write, or one
 * no key is for.
 */
function matchedByTheLine(
  match: readonly string[],
  objects: readonly SyncObjectConfig[],
): { objects: SyncObjectConfig[]; given: ReadonlySet<string> } | { refusal: string } {
  for (const value of match) {
    const name = value.slice(0, Math.max(value.indexOf('='), 0));
    const object = objects.find((o) => o.objectApiName.toLowerCase() === name.toLowerCase());
    if (name !== '' && object === undefined) {
      return {
        refusal:
          `${MATCH_FLAG} ${name}: the export writes no ${name}. It writes ` +
          `${objects.map((o) => o.objectApiName).join(', ')}.`,
      };
    }
    if (object !== undefined && !isMatched(object)) {
      return {
        refusal:
          `${MATCH_FLAG} ${object.objectApiName}: the export has the operation ${object.operation} for it, ` +
          'which looks for no record by a key. Fields to match on go with an Update or an Upsert.',
      };
    }
  }
  const read = matchKeysOfLine(
    match,
    objects.map(({ objectApiName }) => ({ objectApiName })),
    'upsert',
  );
  if ('refusal' in read) return read;
  return {
    given: new Set(read.keys.keys()),
    objects: objects.map((object) => {
      const matchKey = read.keys.get(object.objectApiName);
      return matchKey ? { ...object, externalIdField: undefined, matchKey } : object;
    }),
  };
}

/**
 * An export as a run takes it, or why it does not run as it is. Read from the
 * disk alone.
 *
 * @param line - What the line gives `--sfdmu` and `--match`.
 * @param run - Its two orgs, and the records per write call.
 */
export async function readSfdmuExport(
  line: SfdmuLine,
  run: SfdmuRunLine,
): Promise<SfdmuRun | { refusal: string }> {
  const refused = (why: string): { refusal: string } => ({
    refusal: `${SFDMU_FLAG} ${line.path}: ${why}`,
  });
  let file: string;
  let imported: { config: SyncConfig; notes: MigrationImportNote[] };
  try {
    file = await exportFileOf(line.path);
    imported = await new SfdmuImporter({
      readFile: (path) => readFile(path, 'utf8'),
    }).import(file);
  } catch (err: unknown) {
    if (err instanceof SfdmuRefusal) return refused(err.message);
    return refused(`cannot be read: ${err instanceof Error ? err.message : String(err)}`);
  }
  const { config } = imported;
  if (config.objects.length === 0) {
    const left = sfdmuNoteLines({ file, notes: worded(imported.notes, [], run) }).slice(1);
    return refused(`it leaves no object to run.\n${left.join('\n')}`);
  }
  const matched = matchedByTheLine(line.match, config.objects);
  if ('refusal' in matched) return matched;
  const notes = worded(
    imported.notes.filter(
      ({ code, object }) => !(KEY_NOTES.has(code) && matched.given.has(object ?? '')),
    ),
    matched.objects,
    run,
  );
  // Left as they are, the update would go by the source's ids and the upsert
  // by nothing: neither is what the export asks.
  const lost = new Set(
    notes.flatMap(({ code, object }) =>
      code === 'unusableKey' || code === 'parentKey' || code === 'unnamedParentKey'
        ? (object ?? [])
        : [],
    ),
  );
  const keyless = matched.objects.filter(
    (object) =>
      isMatched(object) &&
      object.externalIdField === undefined &&
      object.matchKey === undefined &&
      (object.operation === 'upsert' || lost.has(object.objectApiName)),
  );
  if (keyless.length > 0) {
    const names = keyless.map(({ objectApiName }) => objectApiName);
    const why = names.map((name) => {
      const note = notes.find(({ code, object }) => object === name && KEY_NOTES.has(code));
      const lookup =
        note?.lookup !== undefined
          ? `, through a relationship no object of the export is named after: its lookup is ${note.lookup}`
          : '';
      return `  ${name}: ${note?.detail ?? 'Id, which no upsert goes by'}${lookup}`;
    });
    return refused(
      `Sync cannot find the target's records by the key the export gives:\n${why.join('\n')}\n` +
        'Match on one to five fields of the object itself, a lookup among them if it takes ' +
        `one: ${matchToGive(names)}`,
    );
  }
  const objects = matched.objects.map((object) => ({ ...object, batchSize: run.batchSize }));
  // The checks of every configuration that runs, the panel's and the command's.
  const checked = syncExecutePayloadSchema.safeParse({
    config: {
      ...config,
      objects,
      sourceOrgId: run.source,
      targetOrgId: run.target,
    },
  });
  if (!checked.success) {
    const [issue] = checked.error.issues;
    const [, list, at] = issue.path;
    const among = list === 'matched' ? (config.matched ?? []) : objects;
    const object = typeof at === 'number' ? among[at]?.objectApiName : undefined;
    return refused(`${object === undefined ? '' : `${object}: `}${issue.message}`);
  }
  return {
    file,
    name: `SFDMU ${basename(file)}`,
    objects,
    ...(config.matched ? { matched: config.matched } : {}),
    notes,
  };
}

/** What the summary says of the export its run read: its file, and each note. Nothing of any other run. */
export function sfdmuJson(run: SfdmuRun | undefined): {
  sfdmu?: Pick<SfdmuRun, 'file' | 'notes'>;
} {
  return run === undefined ? {} : { sfdmu: { file: run.file, notes: run.notes } };
}
