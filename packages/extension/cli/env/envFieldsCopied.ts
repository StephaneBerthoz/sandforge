/**
 * The personal fields the runs of a forge resource copied as its source holds
 * them, while the resource asked to anonymize them.
 *
 * Before 1.96.0, a clone asked for everything was held to the fields its
 * template lists, and one whose template names none anonymized none. Its
 * resource is kept while its file does not change, and no plan said so: the
 * org holds real values under a resource the file says is anonymized.
 *
 * What a run copied is read from what it left beside the state: the answer it
 * printed, kept as its summary, and the template it was given.
 */

import { forgeTemplateNamesNone, personalFieldsFirst } from '@sandforge/shared';
import type { EnvResourceState, EnvState } from '@sandforge/shared';
import { z } from 'zod';
import { PIIDetector, personalFieldsByApiName } from '../../src/core/precheck/PIIDetector.js';
import { jsonKeptAt } from '../../src/core/storage/jsonKeptAt.js';
import { readKept } from '../../src/core/storage/unreadKept.js';
import { fieldsEmptyIn, type FieldsQuery } from '../../src/modules/forge/fieldsHoldingNothing.js';
import { commandOf, typedWord } from '../invocation.js';
import type { EnvFileResource } from './envFile.js';
import { runTemplatePathOf } from './envState.js';

/** Personal fields by object; none named of an object whose run did not say which. */
export type FieldsCopied = Readonly<Record<string, readonly string[]>>;

const mode = z.enum(['standard', 'everything']).default('standard');
const byObject = z.record(z.string(), z.array(z.string())).optional();

/** What a clone's summary says of what it anonymized. */
const summarySchema = z.object({
  anonymize: z.literal(true),
  anonymizationMode: mode,
  anonymizedFields: byObject,
  personalFieldsCopied: byObject,
  // From 1.96.0 on: what it copied, its mode or its author left.
  leftAsChosen: z.literal(true).optional(),
});

/** What the template a clone was given says of it. */
const templateSchema = z.object({
  config: z.object({ anonymizePII: z.literal(true), anonymizationMode: mode }),
  anonymization: z
    .object({
      fields: z
        .array(
          z.object({
            objectApiName: z.string(),
            fieldNames: z.array(z.string()),
            asRead: z.array(z.string()).optional(),
          }),
        )
        .optional(),
    })
    .optional(),
});

/** What a run's summary, or its template, says of one that anonymized. */
const anonymizesSchema = z.union([
  z.object({ anonymize: z.literal(true) }),
  z.object({ config: z.object({ anonymizePII: z.literal(true) }) }),
]);

/**
 * A file of a run that anonymized, read by `schema`; undefined when it is not
 * there, when the run anonymized nothing, and when it does not read, which is
 * said: without it, no line names what its run copied.
 */
function fileRead<T>(schema: z.ZodType<T>, file: string): T | undefined {
  const raw = jsonKeptAt(file);
  if (!anonymizesSchema.safeParse(raw).success) return undefined;
  return readKept(schema, raw, `The file ${file}`);
}

let detector: PIIDetector | undefined;

/** Those of `names` SandForge recognizes in either mode, by their names alone. */
function recognized(names: readonly string[]): string[] {
  return personalFieldsByApiName(
    (detector ??= new PIIDetector()),
    names.map((name) => ({ name, type: 'string' })),
  );
}

/**
 * What one run copied that its mode replaces: in `everything`, what its
 * summary names, or the objects of the lists it was held to where it names
 * none; in `standard`, which copies some by itself, what a template that
 * names no field SandForge recognizes left on the objects it lists.
 */
function copiedByRun(
  name: string,
  run: EnvResourceState['runs'][number],
  fileOf: (relativePath: string) => string,
): FieldsCopied {
  const summary =
    run.summary !== undefined ? fileRead(summarySchema, fileOf(run.summary)) : undefined;
  if (summary?.leftAsChosen) return {};
  const given = fileRead(templateSchema, fileOf(runTemplatePathOf(name, run.n)));
  const lists = given?.anonymization?.fields ?? [];
  const copied = summary?.personalFieldsCopied;
  if ((summary?.anonymizationMode ?? given?.config.anonymizationMode) === 'everything') {
    if (copied !== undefined) return copied;
    const held = lists.some(({ asRead }) => asRead === undefined);
    return held ? Object.fromEntries(lists.map((list) => [list.objectApiName, []])) : {};
  }
  if (copied === undefined) return {};
  const found = lists.map(({ objectApiName, fieldNames }) => ({
    objectApiName,
    fieldCount: 1,
    piiFields: recognized([...fieldNames, ...(copied[objectApiName] ?? [])]),
  }));
  // A run of 1.96.0 or later set such lists aside, and anonymized more than they hold.
  const heldToThem = lists.every(({ objectApiName, fieldNames }) =>
    (summary?.anonymizedFields?.[objectApiName] ?? []).every((field) => fieldNames.includes(field)),
  );
  if (!heldToThem || !forgeTemplateNamesNone(lists, found)) return {};
  return Object.fromEntries(
    found.flatMap(({ objectApiName, piiFields }) =>
      piiFields.length > 0 ? [[objectApiName, piiFields]] : [],
    ),
  );
}

/** The fields the template of a resource says its author left as they are, by object. */
function leftOnPurpose(resource: EnvFileResource): Map<string, readonly string[]> {
  const fields = resource.kind === 'forge' ? resource.run.template?.anonymization?.fields : [];
  return new Map((fields ?? []).map(({ objectApiName, asRead = [] }) => [objectApiName, asRead]));
}

/**
 * By resource of the file, the personal fields its runs still in the org
 * copied as the source holds them, but for those its template leaves on
 * purpose. Absent of a resource that has none.
 *
 * @param fileOf - Where a file of the state's folder is, by the path the state names it with.
 */
export function fieldsCopiedByRuns(
  resources: readonly EnvFileResource[],
  state: EnvState | undefined,
  fileOf: (relativePath: string) => string,
): Record<string, FieldsCopied> {
  const all: Record<string, FieldsCopied> = {};
  for (const resource of resources) {
    const kept = state?.resources[resource.name];
    if (resource.kind !== 'forge' || kept?.kind !== 'forge') continue;
    const left = leftOnPurpose(resource);
    const fields = new Map<string, Set<string>>();
    for (const run of kept.runs.filter((each) => each.takenBack !== true)) {
      for (const [object, names] of Object.entries(copiedByRun(resource.name, run, fileOf))) {
        const more = names.filter((name) => left.get(object)?.includes(name) !== true);
        // Every one of them left on purpose, the object has nothing to say.
        if (names.length > 0 && more.length === 0) continue;
        fields.set(object, new Set([...(fields.get(object) ?? []), ...more]));
      }
    }
    if (fields.size === 0) continue;
    all[resource.name] = Object.fromEntries(
      [...fields]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([object, names]) => [object, personalFieldsFirst([...names].sort())]),
    );
  }
  return all;
}

/** The most objects a note names, and the most fields of each: `--json` names them all. */
const OBJECTS_NAMED = 5;
const FIELDS_NAMED = 4;

/** What looking in the org for the fields that hold nothing reads. */
export interface FieldsEmptyReads {
  /** The records a run created, by object, as `output` reads them back; or why they cannot be told. */
  createdBy(
    run: EnvResourceState['runs'][number],
  ): Promise<{ created: ReadonlyMap<string, readonly string[]> } | { refusal: string }>;
  /** One query of the org. */
  query: FieldsQuery;
}

/**
 * Of {@link fieldsCopiedByRuns} for one resource, by object, the fields the
 * org holds nothing in, on the first records the resource created there: the
 * note names the others before them. One request for each object the note
 * names a part of the fields of, and none for one it names whole. An object
 * whose records are not known, or that the org refused, is left out.
 */
export async function fieldsEmptyOf(
  copied: FieldsCopied,
  resource: Pick<EnvResourceState, 'runs'>,
  reads: FieldsEmptyReads,
): Promise<FieldsCopied> {
  const cut = Object.entries(copied)
    .slice(0, OBJECTS_NAMED)
    .filter(([, fields]) => fields.length > FIELDS_NAMED);
  if (cut.length === 0) return {};
  const ids = new Map<string, string[]>();
  for (const run of resource.runs.filter((each) => each.takenBack !== true)) {
    // A run whose files do not read is one whose records are not known.
    const read = await reads.createdBy(run).catch(() => undefined);
    if (read === undefined || 'refusal' in read) continue;
    for (const [object, created] of read.created) {
      ids.set(object, [...(ids.get(object) ?? []), ...created]);
    }
  }
  const empty: Record<string, string[]> = {};
  for (const [object, fields] of cut) {
    const nothingIn = await fieldsEmptyIn(reads.query, object, fields, ids.get(object) ?? []);
    if (nothingIn !== undefined && nothingIn.length > 0) empty[object] = nothingIn;
  }
  return empty;
}

/**
 * What the plan says of {@link fieldsCopiedByRuns} for a resource it keeps,
 * with the way out: the names, the emails and the phone numbers first, then
 * the fields that hold something.
 *
 * @param empty - {@link fieldsEmptyOf}: nothing where the org was not read.
 */
export function fieldsCopiedNote(
  copied: FieldsCopied,
  resource: string,
  org: string,
  empty: FieldsCopied = {},
): string {
  const objects = Object.entries(copied);
  const named = objects.slice(0, OBJECTS_NAMED).map(([object, fields]) => {
    if (fields.length === 0) return `${object}: fields its template does not list`;
    const more = fields.length - FIELDS_NAMED;
    const said = personalFieldsFirst(fields, empty[object]).slice(0, FIELDS_NAMED).join(', ');
    return `${object}: ${said}${more > 0 ? ` and ${more} more` : ''}`;
  });
  const others = objects.length - OBJECTS_NAMED;
  return (
    'personal data: applied by a version before 1.96.0, which held this clone to the fields of ' +
    `its template and copied these as the source holds them: ${named.join('; ')}` +
    `${others > 0 ? `; and ${others} more objects` : ''}. ${commandOf('env')} apply --org ` +
    `${typedWord(org)} --replace ${typedWord(resource)} deletes its records and clones them ` +
    'again, those fields anonymized'
  );
}
