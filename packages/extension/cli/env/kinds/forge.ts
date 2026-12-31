/**
 * The `forge` kind of resource: records cloned by Forge from an org the file
 * names by its role — one record and what discovery reaches from it, or
 * whole tables under their conditions.
 *
 * A forge resource is converted into an exported Forge template — a
 * template entry of the project's own templates file when it names one, the
 * file's depth, caps, anonymization and contact points over it — and checked
 * by `forgeTemplateSchema`, as `sandforge-clone --template` reads it. What it
 * clones is given on the line beside it: `--record`, the query of its
 * `records` (`--query`, at most its `limit`), or each table's `--object` and
 * `--where`.
 *
 * The records a query chooses (`records`) are read at each plan, as a record
 * named by a query is, and their SHA-256 goes into the fingerprint: other
 * records are another clone. A query that chooses none blocks the resource.
 * Its dry run keeps the records it chose in a plan of roots (`--roots-plan`),
 * and its run writes those and no record the query chooses after.
 *
 * A record named by a query is read on its source at each plan, and the
 * query must answer exactly one row: a source scratch org made again gives
 * the same case another id, which a file naming it by id could not follow.
 * The source's Organization Id and the record it resolves to go into the
 * resource's fingerprint, its alias does not: an alias pointed at another
 * org is a change, an alias renamed is not.
 *
 * A forge resource of `depth: all` clones the whole org instead, from no
 * record, no table and no template (`sandforge-clone --depth all`), or the
 * sample of it that fits the target (`fit`, `--fit share`): its line names
 * its anonymization and contact points as flags, its choices go in a
 * `--config` file, and its run is given `--yes`, the question the clone asks
 * before it writes a whole org having been answered by the file and its plan.
 *
 * It runs `sandforge-clone`: a dry run, whose gate counts what a run would
 * write; a run held to that count with `--max-total`, its summary written as
 * it goes with `--summary`, beside the state; the verification of what it
 * created (`--verify`), which tells an applied resource from a partial one;
 * and the removal of the run from its summary, and the preview of that
 * removal (`--remove … --preview`).
 *
 * Held to its plan's count: a clone whose scope widened between its dry run
 * and its run — a parent added to the graph reads all its children — once
 * wrote 34 216 records where its dry run had said 37. The run is refused
 * before its first write when it would write more than its dry run counted.
 *
 * Real data. Reading a production org is allowed to every script, which
 * refuses only to write to one; and an org built for tests is often reached
 * by more people, pipelines and integrations than the source it was filled
 * from. A resource whose source types as a production org, by the live rule
 * every guard reads (`isProductionTarget`), is refused unless it anonymizes
 * what it clones (`anonymize`, each category of personal field by the method
 * it sets or by its default) or the file accepts real data (`accept: { realData: true }`),
 * reviewed with it. The clone neutralizes emails and phone numbers by default
 * either way, and the plan says so.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Connection } from 'jsforce';
import { z } from 'zod';
import {
  ANONYMIZE_EVERYTHING_FLAG,
  FORGE_MAX_TOTAL_DEFAULT,
  FORGE_STEP_REPORTS,
  forgeTemplateKeyIssues,
  forgeTemplateNamesNone,
  forgeTemplateObjectsSetAside,
  forgeTemplateSchema,
  type EnvDocumentPath,
  type EnvForgeAnonymize,
  type EnvForgeFit,
  type EnvForgeRecords,
  type EnvForgeResource,
  type EnvForgeRun,
  type EnvForgeTable,
  type ForgeTemplateInput,
  type RunAnonymizationMode,
  filterInWords,
  valuesToType,
  withoutFilterValues,
} from '@sandforge/shared';
import { createdUnreadWords, moreByTypeSaid } from '../../../src/modules/forge/partialReasons.js';
import { rootsSha256, rootsStatement } from '../../../src/modules/forge/stages/QueryRoots.js';
import { rootsDirOf } from '../../../src/modules/forge/roots/rootPlanStore.js';
import {
  isProductionTarget,
  organizationRead,
  typeTarget,
  type TypedTarget,
} from '../../../src/core/precheck/orgKindLive.js';
import { anonymizationWords } from '../../anonymizationWords.js';
import { cloneReportsSchema } from '../../clone/linksLeftEmpty.js';
import type { RunnableScript } from '../../scriptRunner.js';
import { acceptUnreadWords } from '../../../src/core/precheck/unreadClassification.js';
import { ACCEPT_SECOND_COPY, secondCopyNote } from '../../secondCopyAsk.js';
import { EVERYTHING_KEY, askedAbove, askerWords, type EverythingBy } from '../envEverything.js';
import {
  REAL_DATA_NOT_ALLOWED,
  serverRealDataRefusal,
  type EnvServerRelay,
} from '../envServerGuard.js';
import {
  codesSaidIn,
  countSchema,
  estimatedRequestsOf,
  idSchema,
  readAnswer,
  refusalAt,
  removalObjectSchema,
  removalPreviewSchema,
  sweepSwitches,
  valueOf,
  type EnvDryRunCount,
  type EnvFileRefusal,
  type EnvRunCount,
  type EnvSweepAsk,
} from './common.js';
import { forgeFieldNotes, forgeFieldsLeftOut } from './forgeFieldsLeftOut.js';
import { forgeJobsUnderwaySchema } from './forgeJobsUnderway.js';
import { forgeRelationsSchema } from './forgeRelations.js';

/** The script a `forge` resource runs. */
export const FORGE_SCRIPT = 'sandforge-clone' satisfies RunnableScript;

/** The most a clone writes when nothing says otherwise: the clone's own `--max-total` default. */
export const FORGE_DEFAULT_MAX_TOTAL = FORGE_MAX_TOTAL_DEFAULT;

/** The largest templates file read: a file of templates with every decision a graph holds stays well under it. */
const TEMPLATES_FILE_MAX_BYTES = 1_000_000;

// ─── The resource, converted ─────────────────────────────────────────────────

/** The input a template's config holds, which the line gives instead. */
const INPUT_KEYS = [
  'inputMode',
  'recordId',
  'soqlQuery',
  'queryScope',
  'maxRoots',
  'templateId',
  'aiPrompt',
  'dryRun',
];

/** The query a clone of whole tables is discovered from: the first table, under its condition. */
export function tablesQueryOf(tables: readonly EnvForgeTable[]): string {
  const [root] = tables;
  return `SELECT Id FROM ${root?.object ?? ''}${root?.where !== undefined ? ` WHERE ${root.where}` : ''}`;
}

/**
 * The entry `id` of the templates file the resource names, read from the
 * folder of the file and checked by the template schema, or why it cannot be.
 */
function templateEntryOf(
  name: string,
  ref: NonNullable<EnvForgeResource['template']>,
  folder: string,
): { entry: ForgeTemplateInput } | { refusals: EnvFileRefusal[] } {
  const at: EnvDocumentPath = ['resources', name, 'template'];
  const refused = (message: string) => ({ refusals: [refusalAt(at, message)] });
  let text: string;
  try {
    text = readFileSync(join(folder, ref.file), 'utf8');
  } catch (err: unknown) {
    return refused(
      `${ref.file} cannot be read: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  if (text.length > TEMPLATES_FILE_MAX_BYTES) {
    return refused(`${ref.file} is larger than ${TEMPLATES_FILE_MAX_BYTES} bytes`);
  }
  let entries: unknown;
  try {
    entries = JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch {
    return refused(`${ref.file} is not JSON`);
  }
  // The workspace's file holds a list; a template exported from its row is one entry.
  const list = Array.isArray(entries) ? (entries as unknown[]) : [entries];
  const found = list.find(
    (entry) =>
      entry !== null &&
      typeof entry === 'object' &&
      (entry as Record<string, unknown>)['id'] === ref.id,
  );
  if (found === undefined) {
    const ids = list
      .map((entry) =>
        entry !== null && typeof entry === 'object' ? (entry as Record<string, unknown>)['id'] : '',
      )
      .filter((id): id is string => typeof id === 'string' && id !== '');
    return refused(
      `${ref.file} holds no template "${ref.id}"` +
        (ids.length > 0 ? `: it holds ${ids.join(', ')}` : ': it holds none'),
    );
  }
  const checked = forgeTemplateSchema.safeParse(found);
  const unread = forgeTemplateKeyIssues(found);
  if (!checked.success || unread.length > 0) {
    return {
      refusals: [...unread, ...(checked.error?.issues ?? [])].map((issue) =>
        refusalAt(
          at,
          `the template "${ref.id}" of ${ref.file} is refused by Forge's template schema at ` +
            `${issue.path.map(String).join('.') || 'its top'}: ${issue.message}`,
        ),
      ),
    };
  }
  return { entry: checked.data };
}

/**
 * What a forge resource runs, checked: an exported template — the entry the
 * resource names, the file's depth, caps, anonymization and contact points
 * over it — held to Forge's own template schema, and what it clones, which
 * the line gives beside it.
 *
 * @param folder - The folder of the file: a templates file is named from it.
 */
export function forgeRunOfResource(
  env: string,
  name: string,
  resource: EnvForgeResource,
  folder: string,
  now: Date,
): { run: EnvForgeRunOfFile; warnings: EnvFileRefusal[] } | { refusals: EnvFileRefusal[] } {
  const base: EnvDocumentPath = ['resources', name];
  const warnings: EnvFileRefusal[] = [];
  // The whole org takes no template (refused by the file's schema): its
  // anonymization and contact points are flags of its line.
  if (resource.depth === 'all') {
    return {
      run: {
        source: resource.source,
        wholeOrg: {
          anonymize: resource.anonymize !== undefined,
          ...(resource.anonymize?.everything === true ? { everything: true as const } : {}),
          keepContactPoints: resource.keepContactPoints === true,
          // Every key of the fit goes on to the line, its flag of the same
          // name: one dropped here would be a draw the file says and the clone
          // never makes, and a fingerprint that missed it.
          ...(resource.fit !== undefined
            ? { fit: resource.fit === 'share' ? {} : structuredClone(resource.fit) }
            : {}),
          ...(resource.owners !== undefined ? { owners: resource.owners } : {}),
        },
        ...(resource.maxTotal !== undefined ? { maxTotal: resource.maxTotal } : {}),
        acceptAutomation: resource.accept?.automation === true,
        acceptRealData: resource.accept?.realData === true,
        ...unreadClassificationOf(resource),
      },
      warnings,
    };
  }
  let entry: ForgeTemplateInput | undefined;
  if (resource.template !== undefined) {
    const read = templateEntryOf(name, resource.template, folder);
    if ('refusals' in read) return read;
    entry = read.entry;
  }
  const fromEntry: Record<string, unknown> = { ...entry?.config };
  for (const key of INPUT_KEYS) delete fromEntry[key];
  if (resource.tables !== undefined && fromEntry['expandOrphanParents'] === true) {
    return {
      refusals: [
        refusalAt(
          [...base, 'template'],
          'the template brings orphan parents (expandOrphanParents), which go with a clone of ' +
            'one record: a clone of tables reads the parents its tables point at, named with them',
        ),
      ],
    };
  }
  if (entry?.files !== undefined) {
    warnings.push(
      refusalAt(
        [...base, 'template'],
        'the template copies the files of the cloned records: an environment copies none, and ' +
          'the clone writes the records alone',
      ),
    );
  }
  const depth = resource.depth ?? (fromEntry['depth'] as ForgeTemplateInput['config']['depth']);
  const customDepth =
    (depth ?? 'custom') === 'custom'
      ? (resource.customDepth ?? (fromEntry['customDepth'] as number | undefined))
      : undefined;
  delete fromEntry['customDepth'];
  const at = now.toISOString();
  const template = {
    id: `env-${env}-${name}`,
    name: `${env}/${name}`,
    description: `The ${name} resource of the ${env} environment`,
    config: {
      anonymizePII: false,
      skipEmpty: true,
      batchSize: 'auto',
      ...fromEntry,
      ...(resource.tables !== undefined
        ? { inputMode: 'soql', soqlQuery: tablesQueryOf(resource.tables) }
        : {
            inputMode: 'record',
            ...(resource.record?.id !== undefined ? { recordId: resource.record.id } : {}),
          }),
      depth: depth ?? 'custom',
      ...(customDepth !== undefined ? { customDepth } : {}),
      ...(resource.maxNodes !== undefined ? { maxNodes: resource.maxNodes } : {}),
      ...(resource.keepContactPoints !== undefined
        ? { keepContactPoints: resource.keepContactPoints }
        : {}),
      // Over the template's own, as every key of the file is.
      ...(resource.owners !== undefined ? { owners: resource.owners } : {}),
      ...(resource.anonymize !== undefined ? { anonymizePII: true } : {}),
      ...(resource.anonymize?.everything === true ? { anonymizationMode: 'everything' } : {}),
    },
    ...(resource.anonymize !== undefined
      ? { anonymization: anonymizationOf(resource.anonymize) }
      : entry?.anonymization !== undefined
        ? { anonymization: structuredClone(entry.anonymization) }
        : {}),
    objectCount: 0,
    recordCount: 0,
    createdAt: at,
    lastUsedAt: at,
  };
  const checked = forgeTemplateSchema.safeParse(template);
  if (!checked.success) {
    return {
      refusals: checked.error.issues.map((issue) =>
        refusalAt(
          base,
          `the template it converts into is refused by Forge's template schema at ` +
            `${issue.path.map(String).join('.') || 'its top'}: ${issue.message}`,
        ),
      ),
    };
  }
  return {
    run: {
      source: resource.source,
      template: checked.data,
      // Said by a refusal of its fields: the resource's own anonymize
      // replaces it, which the file then says.
      ...(resource.anonymize === undefined &&
      entry?.anonymization !== undefined &&
      resource.template !== undefined
        ? {
            anonymizationOfTemplate: { file: resource.template.file, id: resource.template.id },
          }
        : {}),
      ...(resource.record !== undefined ? { record: { ...resource.record } } : {}),
      ...(resource.records !== undefined ? { records: { ...resource.records } } : {}),
      ...(resource.tables !== undefined
        ? { tables: resource.tables.map((table) => ({ ...table })) }
        : {}),
      ...(resource.maxTotal !== undefined ? { maxTotal: resource.maxTotal } : {}),
      acceptAutomation: resource.accept?.automation === true,
      acceptRealData: resource.accept?.realData === true,
      ...unreadClassificationOf(resource),
    },
    warnings,
  };
}

/** The objects a resource accepts without the source's classification of their fields. */
function unreadClassificationOf({
  accept,
}: EnvForgeResource): Pick<EnvForgeRun, 'acceptUnreadClassification'> {
  const objects = accept?.unreadClassification;
  return objects === undefined ? {} : { acceptUnreadClassification: [...objects] };
}

/** A resource's anonymize as a template holds it: its mode is the config's, and no rule is the default ones. */
function anonymizationOf({
  everything: _mode,
  ...own
}: EnvForgeAnonymize): NonNullable<ForgeTemplateInput['anonymization']> {
  return structuredClone({ ...own, rules: own.rules ?? {} });
}

/** The objects a forge resource names, counted by its dry run alone: what `validate` lists. */
export function forgeObjectsOf(run: EnvForgeRun): Array<{ object: string }> {
  if (run.tables !== undefined) return run.tables.map((table) => ({ object: table.object }));
  if (run.records !== undefined) return [{ object: run.records.object }];
  return run.record?.object !== undefined ? [{ object: run.record.object }] : [];
}

// ─── The source, read at each plan ───────────────────────────────────────────

/**
 * What the plan read of a forge resource's source before fingerprinting it:
 * the org its role's alias reaches, whether it is a production org, and the
 * record a query names on it; or why it could not be read or may not be
 * cloned, which blocks the resource.
 */
export type EnvSourceRead =
  | {
      organizationId: string;
      recordId?: string;
      /** The records the query of `records` chooses: how many, and their SHA-256. */
      roots?: { count: number; sha256: string };
      production?: true;
    }
  | {
      refusal: string;
      /** The code of what refuses it, where it has one: the MCP server's guard of real data. */
      code?: string;
    };

/**
 * The query the records of a forge resource are chosen by, as `--query`
 * takes it and the run reads them: their object, its condition, its order —
 * `Id` unless the file says otherwise — and its limit.
 */
export function forgeRecordsQueryOf(records: EnvForgeRecords): string {
  return rootsStatement(
    records.object,
    {
      ...(records.where !== undefined ? { where: records.where } : {}),
      ...(records.orderBy !== undefined ? { orderBy: records.orderBy } : {}),
      limit: records.limit,
    },
    undefined,
    records.limit,
  );
}

/**
 * Where the plan of the records a forge resource's dry run chose is kept, for
 * its run to write those (`--roots-plan`): the folder the clone keeps the
 * plans of roots in under the journal directory, one file per org,
 * environment and resource. They are a production's ids: the apply removes
 * the file once its run is over, and the plan sweeps those a day old.
 */
export function forgeRootsPlanFileOf(
  journalDir: string,
  organizationId: string,
  env: string,
  resource: string,
): string {
  const part = (text: string): string => text.replace(/[^A-Za-z0-9_-]/g, '-');
  return join(
    rootsDirOf(journalDir),
    `env-${part(organizationId.slice(0, 15))}-${part(env)}-${part(resource)}.json`,
  );
}

/**
 * Whether what a forge resource clones is anonymized: its template
 * anonymizes, each category of personal field by the method its anonymize
 * sets, or by the category's default, and names no field it keeps the
 * anonymization of an object to. The clone reads the switch, not the
 * methods: its line says `--anonymize` ({@link forgeAnonymizeOf}), and an
 * anonymize that sets no method, `{ rules: {} }`, anonymizes every personal
 * field by its category's default method, as the whole org's does. Taken for
 * none, it was refused at the plan, the way out the refusal named being this
 * very key, and said "written as read" once the file accepted real data,
 * where the clone anonymized it. One whose `fields` names an object
 * anonymizes there only the fields it lists (`withTemplateFields`): any other
 * personal field of that object is written as read
 * ({@link objectsOfItsFields}). A template the panel exported from a run that
 * anonymized names them so for every object it wrote.
 */
export function forgeAnonymizes(run: Pick<EnvForgeRun, 'template' | 'wholeOrg'>): boolean {
  if (run.wholeOrg) return run.wholeOrg.anonymize;
  return run.template?.config.anonymizePII === true && objectsOfItsFields(run).length === 0;
}

/**
 * The objects a forge resource's anonymize keeps to the fields it names
 * (`fields`): the clone may write another personal field of each as read. An
 * object it does not name has every personal field the clone finds
 * anonymized, and so do all of them when the clone sets the lists aside
 * (`forgeTemplateObjectsSetAside`), or when they say, in the mode everything,
 * that nothing was left as read.
 */
function objectsOfItsFields({ template }: Pick<EnvForgeRun, 'template'>): string[] {
  if (!template) return [];
  const mode = template.config.anonymizationMode ?? 'standard';
  if (forgeTemplateObjectsSetAside(template, mode).length > 0) return [];
  const held = (template.anonymization?.fields ?? []).filter(
    ({ asRead }) => mode !== 'everything' || asRead?.length !== 0,
  );
  return [...new Set(held.map((entry) => entry.objectApiName))];
}

/**
 * A forge resource's run, as converted from the file: where its
 * anonymization came from when the resource gives none of its own, the entry
 * of a templates file — a template the panel exported from a run that
 * anonymized names the fields of each object (`fields`).
 */
export type EnvForgeRunOfFile = EnvForgeRun & {
  anonymizationOfTemplate?: { file: string; id: string };
};

/** The most objects of `fields` a refusal or a note names: the file may list 2 000. */
const OBJECTS_NAMED = 5;

/** The objects of `fields`, as a refusal or a note names them: the first few, then how many more. */
function objectsWords(objects: readonly string[]): string {
  if (objects.length <= OBJECTS_NAMED) return objects.join(', ');
  return `${objects.slice(0, OBJECTS_NAMED).join(', ')} and ${objects.length - OBJECTS_NAMED} more`;
}

/**
 * What the words of {@link objectsOfItsFields} add where the lists name no
 * field a name tells to be personal: which ones SandForge recognizes is known
 * once the clone has described the objects, and it sets aside lists that hold
 * none of them.
 */
function unlessItRecognizesNone({ template }: Pick<EnvForgeRun, 'template'>): string {
  return forgeTemplateNamesNone(template?.anonymization?.fields, [])
    ? ', unless SandForge recognizes none of those fields as personal: the clone then sets them ' +
        'aside, and says so'
    : '';
}

/** The anonymization of a run, as its words name it: its own, or the template's it took. */
function whoseAnonymization(run: Pick<EnvForgeRunOfFile, 'anonymizationOfTemplate'>): string {
  const from = run.anonymizationOfTemplate;
  return from === undefined ? 'its anonymize' : `the template ${from.id} of ${from.file}`;
}

/** What a production org's Organization record said, as a refusal quotes it. */
function productionEvidence(typed: TypedTarget): string {
  return typed.edition
    ? `its Organization record says IsSandbox false, edition ${typed.edition}`
    : 'its Organization record says IsSandbox false, and no edition';
}

/**
 * Why a forge resource may not clone its source, a production org, or
 * nothing when it may: it anonymizes what it clones, or the file accepts real
 * data. The refusal names both ways out.
 */
export function realDataRefusal(
  run: Pick<
    EnvForgeRunOfFile,
    'template' | 'wholeOrg' | 'acceptRealData' | 'anonymizationOfTemplate'
  >,
  what: string,
  typed: TypedTarget,
): string | undefined {
  if (run.acceptRealData || forgeAnonymizes(run)) return undefined;
  const kept = objectsOfItsFields(run);
  if (run.template?.config.anonymizePII === true && kept.length > 0) {
    // It anonymizes, the fields it names alone on those objects: which of
    // their personal fields it names none of is not known here.
    const head =
      `its source, ${what}, is a production org (${productionEvidence(typed)}): what it ` +
      `clones is real people’s data, and ${whoseAnonymization(run)} names the fields it ` +
      `anonymizes on ${objectsWords(kept)} (fields): any other personal field of ` +
      `${kept.length === 1 ? 'it' : 'them'} would be written as read into an org built for ` +
      `tests${unlessItRecognizesNone(run)}.`;
    const wayOut =
      run.anonymizationOfTemplate === undefined
        ? 'Leave out fields, which anonymizes each personal field the clone finds,'
        : 'Give the resource its own anonymize, which takes the place of the template’s — ' +
          'anonymize: { rules: {} } anonymizes each personal field the clone finds —';
    return (
      `${head} ${wayOut} or, reviewed in the file, accept: { realData: true }. Emails and phone ` +
      'numbers are neutralized either way, unless keepContactPoints: true'
    );
  }
  return (
    `its source, ${what}, is a production org (${productionEvidence(typed)}): what it clones ` +
    'is real people’s data, and the resource says neither to anonymize it nor that it may be ' +
    'written as read into an org built for tests. Give the resource anonymize — Forge’s ' +
    'anonymization, a method for each category of personal field — or ' +
    `${EVERYTHING_KEY}, which replaces most of the rest too; or, reviewed in the file, ` +
    'accept: { realData: true }, which writes it as read. Emails and phone numbers are ' +
    'neutralized either way, unless keepContactPoints: true'
  );
}

/** The mode a resource that anonymizes does it in: its file's, or that of the template it takes. */
function modeOf(run: Pick<EnvForgeRun, 'template' | 'wholeOrg'>): RunAnonymizationMode {
  const everything = run.wholeOrg
    ? run.wholeOrg.everything === true
    : run.template?.config.anonymizationMode === 'everything';
  return everything ? 'everything' : 'standard';
}

/**
 * What the plan says of the mode of a forge resource, in a file or under a
 * variable that asks for everything, whatever org it clones: who asks it and
 * what stays; what the file wrote that the mode goes past; or that nothing
 * asks it of this one. Of any other file, what a resource that anonymizes a
 * production org replaces and leaves, as it did.
 *
 * @param written - The run as the file writes it, where the file or the
 *   variable has it go in the mode everything.
 */
function personalDataNote(
  run: Pick<EnvForgeRunOfFile, 'template' | 'wholeOrg' | 'anonymizationOfTemplate'>,
  by: EverythingBy | undefined,
  written: ForgeRealData | undefined,
): string {
  const mode = modeOf(run);
  const words = anonymizationWords(mode, EVERYTHING_KEY);
  if (by === undefined) return `personal data: ${words}`;
  if (by !== 'none') {
    const past =
      !askedAbove(by) || written === undefined || forgeAnonymizes(written)
        ? ''
        : objectsOfItsFields(written).length > 0 && written.template?.config.anonymizePII === true
          ? ` The fields ${whoseAnonymization(written)} names are no longer the only ones replaced.`
          : written.acceptRealData
            ? ' Its accept: { realData: true } has nothing copied as read.'
            : '';
    return (
      `personal data: in the mode everything, as ${askerWords(by, EVERYTHING_KEY)}.${past} ` + words
    );
  }
  const kept = objectsOfItsFields(run);
  if (!run.wholeOrg?.anonymize && run.template?.config.anonymizePII !== true) {
    return (
      'personal data: copied as the source holds it, as this resource does not anonymize; ' +
      `${EVERYTHING_KEY} replaces most of it`
    );
  }
  return (
    `personal data: in the mode ${mode}` +
    (kept.length > 0
      ? `; on ${objectsWords(kept)}, only the fields named under fields are replaced` +
        unlessItRecognizesNone(run)
      : '') +
    `. ${words}`
  );
}

/** What of a run says how its real data is written. */
type ForgeRealData = Pick<
  EnvForgeRunOfFile,
  'template' | 'wholeOrg' | 'acceptRealData' | 'anonymizationOfTemplate'
>;

/**
 * What the plan says of a forge resource whose source is a production org:
 * that its data is real, what is done to it, what of it is copied as it is,
 * and what the clone does to emails and phone numbers — neutralized unless
 * the resource keeps them. In a file that asks for the mode everything, or
 * under the variable, the mode of each, whatever org its source is.
 */
export function realDataNotes(
  run: ForgeRealData,
  source: { role: string; alias: string; read?: EnvSourceRead },
  everything?: EverythingBy,
  written?: ForgeRealData,
): string[] {
  const read = source.read;
  const mode = everything === undefined ? [] : [personalDataNote(run, everything, written)];
  if (read === undefined || 'refusal' in read || read.production !== true) return mode;
  const rules = Object.entries(run.template?.anonymization?.rules ?? {})
    .filter(([, method]) => method !== undefined)
    .map(([category, method]) => `${category} ${String(method)}`);
  const kept = objectsOfItsFields(run);
  const byDefault = 'anonymized, each category by its default method';
  const asItSays =
    rules.length === 0
      ? byDefault
      : `anonymized as ${whoseAnonymization(run)} says (${rules.join(', ')})`;
  // An anonymize that sets no method anonymizes as the whole org's does;
  // one that names fields, those alone on the objects it names them of.
  const data = run.wholeOrg?.anonymize
    ? byDefault
    : run.template?.config.anonymizePII !== true || run.wholeOrg
      ? 'written as read, as the file accepts (accept: { realData: true })'
      : kept.length > 0
        ? `${asItSays}, on ${objectsWords(kept)} only the fields named under fields: any ` +
          `other personal field of ${kept.length === 1 ? 'it' : 'them'} is written as read, as ` +
          `the file accepts (accept: { realData: true })${unlessItRecognizesNone(run)}`
        : asItSays;
  const keeps = run.wholeOrg
    ? run.wholeOrg.keepContactPoints
    : run.template?.config.keepContactPoints === true;
  return [
    `real data: its source, the ${source.role} org (${source.alias}), is a production org; ` +
      `what it clones is ${data}`,
    ...(everything === undefined && forgeAnonymizes(run)
      ? [personalDataNote(run, undefined, undefined)]
      : mode),
    keeps
      ? 'contact points: written as read (keepContactPoints: true)'
      : 'contact points: neutralized before writing (emails under .invalid, phone numbers in a ' +
        'fictional range), as the clone does unless keepContactPoints',
  ];
}

/**
 * The source of a forge resource, read: its Organization Id, from its own
 * Organization record, and, for a record named by a query, the one row the
 * query answers. No row, or more than one, refuses it with the count: a
 * clone of the first of two would be a clone nobody chose.
 */
export async function readForgeSource(
  conn: Pick<Connection, 'query'>,
  run: EnvForgeRun,
  role: string,
  alias: string,
  relay?: EnvServerRelay,
): Promise<EnvSourceRead> {
  const what = `the ${role} org (${alias})`;
  let typed: TypedTarget;
  try {
    typed = await organizationRead(alias, () => typeTarget(conn));
  } catch (err: unknown) {
    return { refusal: `${what} could not be read: ${messageOf(err)}` };
  }
  const organizationId = typed.id;
  // Refused before a record of it is read: a query of a production org for
  // a clone that may not be made is a read of real data for nothing.
  const production = isProductionTarget(typed);
  if (production) {
    const refused = realDataRefusal(run, what, typed);
    if (refused !== undefined) return { refusal: refused };
    // Relayed by the MCP server, what the file accepts is no person's review.
    const keepsContactPoints = run.wholeOrg
      ? run.wholeOrg.keepContactPoints
      : run.template?.config.keepContactPoints === true;
    const server =
      relay !== undefined
        ? serverRealDataRefusal(
            {
              acceptRealData: run.acceptRealData,
              keepsContactPoints,
              anonymizes: forgeAnonymizes(run),
            },
            what,
            relay,
          )
        : undefined;
    if (server !== undefined) return { refusal: server, code: REAL_DATA_NOT_ALLOWED };
  }
  const read = { organizationId, ...(production ? { production: true as const } : {}) };
  // The records a query chooses, read as the run reads them: the same
  // statement, the same order, the same limit. None is a clone of nothing.
  if (run.records !== undefined) {
    const { records } = run;
    try {
      const rows = (await conn.query<{ Id?: string }>(forgeRecordsQueryOf(records))).records;
      const ids = rows.flatMap((row) => (typeof row.Id === 'string' ? [row.Id] : []));
      if (ids.length === 0) {
        const where = records.where !== undefined ? ` WHERE ${filterInWords(records.where)}` : '';
        return {
          refusal:
            `its records query chooses no ${records.object} in ${what}` +
            `${where !== '' ? ` (${where.trim()})` : ''}: there is nothing to clone. Count what ` +
            `it chooses there with sf data query -o ${alias} -q "SELECT COUNT() FROM ` +
            `${records.object}${where}"${valuesToType(records.where ?? '')}, and check its where`,
        };
      }
      return { ...read, roots: { count: ids.length, sha256: rootsSha256(ids) } };
    } catch (err: unknown) {
      return { refusal: `its records query could not be read in ${what}: ${messageOf(err)}` };
    }
  }
  const record = run.record;
  if (record?.object === undefined || record.where === undefined) return read;
  const where = `${record.object} WHERE ${record.where}`;
  const said = filterInWords(record.where);
  try {
    const rows = (await conn.query<{ Id?: string }>(`SELECT Id FROM ${where} LIMIT 2`)).records;
    if (rows.length === 1 && typeof rows[0]?.Id === 'string') {
      return { ...read, recordId: rows[0].Id };
    }
    if (rows.length === 0) {
      return {
        refusal:
          `its record query finds no ${record.object} in ${what} (WHERE ${said}): a ` +
          'record named by a query is one its source answers with exactly one row',
      };
    }
    const counted = (await conn.query(`SELECT COUNT() FROM ${where}`)).totalSize;
    return {
      refusal:
        `its record query finds ${counted} ${record.object} records in ${what} (WHERE ${said}), ` +
        'not one: narrow the where to one row, or name the record by its id',
    };
  } catch (err: unknown) {
    return { refusal: `its record query could not be read in ${what}: ${messageOf(err)}` };
  }
}

/**
 * What a forge run writes, and nothing else: the fingerprint of a resource is
 * of this. Its source by the Organization Id its alias reaches, never the
 * alias; its record by the id its query resolved to; its tables under their
 * conditions; its template's config and anonymization — not the template's
 * name, dates and counts, nor the most it may write, which changes no record.
 */
export function forgeWritten(
  run: EnvForgeRun,
  read: EnvSourceRead | undefined,
): Record<string, unknown> {
  const source = read !== undefined && 'organizationId' in read ? read : undefined;
  return {
    kind: 'forge',
    kindVersion: 1,
    source: source?.organizationId.slice(0, 15) ?? null,
    record:
      run.record === undefined
        ? null
        : ((run.record.id ?? source?.recordId)?.slice(0, 15) ?? { unread: run.record }),
    tables: run.tables ?? null,
    config: run.template?.config ?? null,
    anonymization: run.template?.anonymization ?? null,
    // Only of a clone of the whole org: a resource of a record or of tables
    // keeps the fingerprint it was applied from.
    ...(run.wholeOrg ? { wholeOrg: run.wholeOrg } : {}),
    // Only of a clone from records: its query, and the SHA-256 of the records
    // it chose at this plan. Other records are another clone.
    ...(run.records
      ? { records: { ...run.records, roots: source?.roots?.sha256 ?? { unread: true } } }
      : {}),
  };
}

// ─── The lines ───────────────────────────────────────────────────────────────

/** What a forge resource's run, or its dry run, is given. */
export interface ForgeRunLine {
  /** sf CLI alias of the org it clones from. */
  source: string;
  /** sf CLI alias of the org the environment is applied to. */
  target: string;
  /**
   * The exported template the resource converts into, written to a file; of
   * a clone of the whole org, its choices as `--config` reads them.
   */
  templateFile: string;
  /** The record it clones; the records a query chooses, or the tables, when absent. */
  recordId?: string;
  records?: EnvForgeRecords;
  /** Of `records`, the plan of the roots its dry run keeps and its run takes (`--roots-plan`). */
  rootsPlanFile?: string;
  tables?: readonly EnvForgeTable[];
  /** A clone of the whole org, in place of a record or tables: see `EnvForgeRun.wholeOrg`. */
  wholeOrg?: EnvForgeRun['wholeOrg'];
  /** The most records it may write: a run's, its dry run's count. */
  maxTotal: number;
  /** Write although the target runs automation as the records go in: the file's acceptance. */
  acceptAutomation: boolean;
  /** The objects written without the source's classification of their fields: the file's acceptance. */
  acceptUnreadClassification?: readonly string[];
  /**
   * Of a record, a query or tables, the anonymization the line says, as
   * {@link forgeAnonymizeOf} gives it: `--anonymize`, `--no-anonymize`, or
   * neither, the clone then anonymizing a production source.
   */
  anonymize?: boolean;
}

/**
 * What the line of a resource of a record, a query or tables says of its
 * anonymization: `--anonymize` when its template anonymizes, as the clone
 * reads the template; `--no-anonymize` when it does not and the file accepts
 * real data (`accept: { realData: true }`); neither otherwise. The clone
 * anonymizes a production source unless told, at every depth: without the
 * flag, a file that accepts a production's data as it is, reviewed where the
 * repository is, would have it anonymized all the same, under a plan that
 * says "written as read". A production source the file does not accept is
 * refused at the plan (`realDataRefusal`) before any line runs.
 */
export function forgeAnonymizeOf(run: Pick<EnvForgeRun, 'template' | 'acceptRealData'>): {
  anonymize?: boolean;
} {
  if (run.template?.config.anonymizePII === true) return { anonymize: true };
  return run.acceptRealData ? { anonymize: false } : {};
}

/**
 * What a run and its dry run are given alike: the same records, planned then
 * written. Both accept a second copy: a replace is dry-run while its own
 * records are still there, and the plan notes those of another clone.
 */
function forgeRunSwitches(input: ForgeRunLine): string[] {
  if (input.wholeOrg) return wholeOrgSwitches(input, input.wholeOrg);
  if (
    input.recordId === undefined &&
    input.records === undefined &&
    (input.tables ?? []).length === 0
  ) {
    throw new Error(
      'A forge resource clones a record, the records a query chooses or tables: its line names none.',
    );
  }
  return [
    '--source',
    valueOf('--source', input.source),
    '--target',
    valueOf('--target', input.target),
    ...(input.recordId !== undefined
      ? ['--record', valueOf('--record', input.recordId)]
      : input.records !== undefined
        ? [
            '--query',
            valueOf('--query', forgeRecordsQueryOf(input.records)),
            '--max-roots',
            String(input.records.limit),
            ...(input.rootsPlanFile !== undefined
              ? ['--roots-plan', valueOf('--roots-plan', input.rootsPlanFile)]
              : []),
          ]
        : (input.tables ?? []).flatMap((table) => [
            '--object',
            valueOf('--object', table.object),
            ...(table.where !== undefined ? ['--where', valueOf('--where', table.where)] : []),
          ])),
    '--template',
    valueOf('--template', input.templateFile),
    '--max-total',
    String(input.maxTotal),
    // The environment reads the clone's own gates; the row counts of the
    // target it prints first are thirty reads it does not need.
    '--skip-preflight',
    ...(input.anonymize === true
      ? ['--anonymize']
      : input.anonymize === false
        ? ['--no-anonymize']
        : []),
    ...(input.acceptAutomation ? ['--accept-automation'] : []),
    ...(input.acceptUnreadClassification !== undefined
      ? acceptUnreadWords(input.acceptUnreadClassification)
      : []),
    ACCEPT_SECOND_COPY,
  ];
}

/**
 * What a clone of the whole org and its dry run are given alike: the orgs,
 * `--depth all`, the choices file `--config` reads, the bound, the
 * anonymization asked or refused as the file says it — the clone anonymizes a
 * production source unless told, and the file's `accept: { realData: true }`
 * is that telling —, the contact points, and the sample asked.
 */
function wholeOrgSwitches(
  input: ForgeRunLine,
  wholeOrg: NonNullable<ForgeRunLine['wholeOrg']>,
): string[] {
  return [
    '--source',
    valueOf('--source', input.source),
    '--target',
    valueOf('--target', input.target),
    '--depth',
    'all',
    '--config',
    valueOf('--config', input.templateFile),
    '--max-total',
    String(input.maxTotal),
    '--skip-preflight',
    wholeOrg.everything === true
      ? ANONYMIZE_EVERYTHING_FLAG
      : wholeOrg.anonymize
        ? '--anonymize'
        : '--no-anonymize',
    ...(wholeOrg.keepContactPoints ? ['--keep-contact-points'] : []),
    ...(wholeOrg.owners !== undefined ? ['--owners', wholeOrg.owners] : []),
    ...(wholeOrg.fit !== undefined ? ['--fit', 'share', ...fitSwitches(wholeOrg.fit)] : []),
    ...(input.acceptAutomation ? ['--accept-automation'] : []),
    ...(input.acceptUnreadClassification !== undefined
      ? acceptUnreadWords(input.acceptUnreadClassification)
      : []),
    ACCEPT_SECOND_COPY,
  ];
}

/**
 * The `--fit-*` flags of a sample's keys, each the flag of its name: the MB,
 * the seed, the draw, the window as `--fit-window` writes one —
 * `created:2025-01-01..2025-06-30`, an end left out empty, or `created:30d` —,
 * a `--fit-where Object=WHERE` per object and a `--fit-strata` per field.
 */
function fitSwitches(fit: EnvForgeFit): string[] {
  const window = fit.window;
  return [
    ...(fit.withinMB !== undefined ? ['--fit-within', String(fit.withinMB)] : []),
    ...(fit.seed !== undefined ? ['--fit-seed', String(fit.seed)] : []),
    ...(fit.draw !== undefined ? ['--fit-draw', fit.draw] : []),
    ...(window !== undefined
      ? [
          '--fit-window',
          window.lastDays !== undefined
            ? `${window.field}:${window.lastDays}d`
            : `${window.field}:${window.from ?? ''}..${window.to ?? ''}`,
        ]
      : []),
    ...Object.entries(fit.where ?? {}).flatMap(([object, where]) => [
      '--fit-where',
      valueOf('--fit-where', `${object}=${where}`),
    ]),
    ...(fit.strata ?? []).flatMap((stratum) => ['--fit-strata', valueOf('--fit-strata', stratum)]),
  ];
}

/** The line of a forge resource's dry run: what its gate counts, nothing written. */
export function forgeDryRunLine(input: ForgeRunLine): string[] {
  return [...forgeRunSwitches(input), '--dry-run', '--json'];
}

/**
 * The line of a forge resource's run: its summary written as it goes, alone
 * on stdout too. A clone of the whole org is given `--yes`: it asks before it
 * writes, whatever its volume, and nobody is there to answer — the file asked
 * it, and its plan said the records it would write, which `--max-total`
 * holds it to.
 */
export function forgeApplyLine(input: ForgeRunLine & { summary: string }): string[] {
  return [
    ...forgeRunSwitches(input),
    ...(input.wholeOrg ? ['--yes'] : []),
    '--summary',
    valueOf('--summary', input.summary),
    '--json',
  ];
}

/** What the removal of a forge resource's run, or its preview, is given. */
export interface ForgeRemovalLine {
  /** sf CLI alias of the org the run wrote to. */
  target: string;
  /** The summary the run wrote with `--summary`, beside the state. */
  summary: string;
  includeChanged?: boolean;
  acceptAutomation?: boolean;
}

function forgeRemovalSwitches(input: ForgeRemovalLine): string[] {
  return [
    '--remove',
    valueOf('--remove', input.summary),
    '--target',
    valueOf('--target', input.target),
    ...(input.includeChanged === true ? ['--include-changed'] : []),
    ...(input.acceptAutomation === true ? ['--accept-automation'] : []),
  ];
}

/** The line of the removal of a forge resource's run, its outcome alone on stdout. */
export function forgeRemoveLine(input: ForgeRemovalLine & EnvSweepAsk): string[] {
  return [...forgeRemovalSwitches(input), ...sweepSwitches(input), '--json'];
}

/**
 * The line of the preview of that removal: what it would do, nothing
 * written; with its sweep, what that would take and what fires on it.
 */
export function forgePreviewLine(input: ForgeRemovalLine & EnvSweepAsk): string[] {
  return [...forgeRemovalSwitches(input), '--preview', ...sweepSwitches(input), '--json'];
}

/** The line of the verification of what a forge resource's run created. */
export function forgeVerifyLine(input: {
  summary: string;
  target: string;
  source: string;
}): string[] {
  return [
    '--verify',
    valueOf('--verify', input.summary),
    '--target',
    valueOf('--target', input.target),
    '--source',
    valueOf('--source', input.source),
    '--json',
  ];
}

// ─── The answers ─────────────────────────────────────────────────────────────

const emailLimitSchema = z.enum(['SingleEmail', 'DailyWorkflowEmails']);

/** What one earlier clone left of the records of a resource: `earlierCopies` of its dry run. */
const earlierRunCopiesShape = {
  startedAt: z.string().min(1),
  objects: z.array(z.object({ objectApiName: z.string().min(1), count: countSchema })),
  mayHold: z.array(z.object({ objectApiName: z.string().min(1), count: countSchema })).optional(),
};

/**
 * What `sandforge-clone --dry-run --json` prints, as an environment reads it:
 * what its gate counted as the write would have begun (`writePlan`) — per
 * object the records, their storage and the emails they send, in all the
 * records a run is held to — and what a real run would be refused for
 * (`wouldBeRefused`). A dry run that never reached its gate gives no plan.
 */
export const forgeDryRunAnswerSchema = z.object({
  tool: z.literal(FORGE_SCRIPT),
  version: z.literal(1),
  dryRun: z.literal(true),
  result: z.object({
    wouldInsertCount: countSchema,
    failedCount: countSchema,
    errors: cloneReportsSchema.optional(),
    ...forgeFieldsLeftOut,
  }),
  writePlan: z
    .object({
      totalRows: countSchema,
      storageBytes: countSchema,
      objects: z.array(
        z.object({
          objectApiName: z.string().min(1),
          rows: countSchema,
          storageBytes: countSchema,
          mayAdd: countSchema.optional(),
        }),
      ),
      emails: z.array(z.object({ limit: emailLimitSchema, emails: countSchema })).optional(),
    })
    .optional(),
  wouldBeRefused: z.array(z.string()).optional(),
  /** The code of each of `wouldBeRefused`, in their order. */
  wouldBeRefusedCodes: z.array(z.string()).optional(),
  /** What its gate counted of each org: of the org to fill, the requests of a run. */
  apiRequests: z.object({ target: z.unknown() }).loose().optional().catch(undefined),
  /** What earlier clones between the two orgs left of these records; one that does not read is left unsaid. */
  earlierCopies: z
    .object({
      ...earlierRunCopiesShape,
      olderRuns: z.array(z.object(earlierRunCopiesShape)).optional(),
    })
    .loose()
    .optional()
    .catch(undefined),
  /** What the org to fill holds against the rows, read from its metadata: see {@link forgeTargetRefusal}. */
  targetGaps: z
    .object({
      gaps: z.array(
        z
          .object({
            kind: z.string().min(1),
            severity: z.string().min(1),
            objectApiName: z.string().min(1),
            field: z.string().min(1).optional(),
            detail: z
              .object({ personAccountsOnly: z.boolean().optional() })
              .loose()
              .optional()
              .catch(undefined),
          })
          .loose(),
      ),
    })
    .loose()
    .optional(),
});

/**
 * The summary a run writes with `--summary` and prints with `--json`, as an
 * environment reads it back: what it created per object, what the org
 * refused, and whether it ended, was stopped part way or failed.
 */
export const forgeRunAnswerSchema = z.object({
  tool: z.literal(FORGE_SCRIPT),
  version: z.literal(1),
  dryRun: z.literal(false),
  targetOrgId: idSchema.optional(),
  result: z.object({
    successCount: countSchema,
    failedCount: countSchema,
    createdByObject: z.array(
      z.object({ objectApiName: z.string().min(1), sourceIds: z.array(idSchema) }),
    ),
    // Past the ids a summary keeps, they are in the run's journal, and the
    // summary counts per object what the run created: a clone of the whole
    // org passes the bound, and was read as having created nothing.
    remapInJournal: z.literal(true).optional(),
    createdCountByObject: z
      .array(z.object({ objectApiName: z.string().min(1), created: countSchema }))
      .optional(),
    errors: z.array(
      z.object({
        objectApiName: z.string().min(1),
        failedCount: countSchema,
        samples: z.array(z.unknown()).optional(),
        /** What a report of a step of the run is called, `objectApiName` being its key. */
        name: z.string().min(1).optional(),
        leftDraft: z.literal(true).optional(),
        /** Of a `leftDraft` report, those that may have their status: the org did not say. */
        perhapsDraft: countSchema.optional(),
        /** Of the failed, the records no call carried to the org. */
        notSent: countSchema.optional(),
      }),
    ),
    ...forgeFieldsLeftOut,
  }),
  running: z.literal(true).optional(),
  interrupted: z.literal(true).optional(),
  error: z.string().optional(),
});

/** What `sandforge-clone --remove … --json` prints once a removal ran. */
export const forgeRemovalAnswerSchema = z.object({
  tool: z.literal(FORGE_SCRIPT),
  version: z.literal(1),
  action: z.literal('remove'),
  summary: z.string().min(1),
  target: z.string().min(1),
  includeChanged: z.boolean(),
  result: z.object({
    status: z.enum(['success', 'partial', 'failure', 'cancelled']),
    planned: countSchema,
    objects: z.array(removalObjectSchema),
    sweep: z.object({ status: z.string() }).loose().optional(),
    // What the removal emptied again of relations of contacts the org held; one that does not read is left unsaid.
    relations: forgeRelationsSchema.optional().catch(undefined),
    // The jobs of the run the org was still writing; the same of one that does not read.
    underway: forgeJobsUnderwaySchema.optional().catch(undefined),
  }),
  elapsedMs: countSchema,
});

/** What `sandforge-clone --remove … --preview --json` prints: what a removal would do, nothing written. */
export const forgePreviewAnswerSchema = z.object({
  tool: z.literal(FORGE_SCRIPT),
  version: z.literal(1),
  action: z.literal('remove-preview'),
  summary: z.string().min(1),
  target: z.string().min(1),
  includeChanged: z.boolean(),
  preview: removalPreviewSchema.extend({
    relations: forgeRelationsSchema.optional().catch(undefined),
  }),
  refusals: z.array(z.string()),
  /** The code of each refusal, in their order. */
  refusalCodes: z.array(z.string()).optional(),
  notes: z.array(z.string()),
  elapsedMs: countSchema,
});

/** What `sandforge-clone --verify … --json` prints: what of the run's records the target holds as written. */
export const forgeVerifyAnswerSchema = z.object({
  tool: z.literal(FORGE_SCRIPT),
  version: z.literal(1),
  action: z.literal('verify'),
  result: z.object({
    verdict: z.enum(['verified', 'partial', 'unstable']),
    attempts: countSchema,
    objects: z.array(
      z.object({
        objectApiName: z.string().min(1),
        expected: countSchema,
        present: countSchema,
        deleted: countSchema,
        notVisible: countSchema,
        changed: countSchema,
        linksChecked: countSchema,
        linksBroken: countSchema,
        emptyPerhapsByTheRun: z.array(z.string()).optional(),
        error: z.string().optional(),
        linksUnchecked: z.string().optional(),
        moreInTheWindow: countSchema.optional(),
        createdUnread: z.string().optional(),
        moreInTheWindowByType: z.record(z.string(), countSchema).optional(),
      }),
    ),
    linksUnchecked: z.string().optional(),
    createdUnread: z.string().optional(),
  }),
});

export type ForgeDryRunAnswer = z.infer<typeof forgeDryRunAnswerSchema>;
export type ForgeRunAnswer = z.infer<typeof forgeRunAnswerSchema>;
export type ForgeRemovalAnswer = z.infer<typeof forgeRemovalAnswerSchema>;
export type ForgePreviewAnswer = z.infer<typeof forgePreviewAnswerSchema>;
export type ForgeVerifyAnswer = z.infer<typeof forgeVerifyAnswerSchema>;

/**
 * What the org to fill would refuse every row of a forge resource for, read
 * from its dry run: the gaps the clone calls blocking — a field only that org
 * requires and the clone does not write, an object its user may not create,
 * more requests than it has left today. They do not stop the clone, whose
 * rows then go in refused, one by one: live, the plan said "Account 2 to
 * write" of a run whose every account the org would refuse. A field the
 * template gives a value (`defaultValues`) is written, which the clone's own
 * reading of the org does not know. Undefined when nothing refuses them.
 */
export function forgeTargetRefusal(
  answer: ForgeDryRunAnswer,
  template: ForgeTemplateInput | undefined,
): string | undefined {
  const given = new Set(
    (template?.config.defaultValues ?? []).map((value) =>
      `${value.object}.${value.field}`.toLowerCase(),
    ),
  );
  const said = (answer.targetGaps?.gaps ?? [])
    .filter((gap) => gap.severity === 'blocking')
    .flatMap((gap): string[] => {
      const name =
        gap.field !== undefined ? `${gap.objectApiName}.${gap.field}` : gap.objectApiName;
      switch (gap.kind) {
        case 'required_field_missing':
          return given.has(name.toLowerCase())
            ? []
            : [
                `${name}, which the org requires` +
                  (gap.detail?.personAccountsOnly === true ? ' of a person account' : '') +
                  ' and the clone does not write',
              ];
        case 'object_not_createable':
        case 'object_through_parent':
          return [`${name}, which the user it writes as may not create`];
        case 'object_feature_off':
          return [`${name}, which a feature or licence the org has not turned on keeps closed`];
        case 'api_budget':
          return ['more API requests than the org has left today'];
        default:
          return [`${name} (${gap.kind})`];
      }
    });
  if (said.length === 0) return undefined;
  return (
    `the org to fill would refuse its rows: ${said.join('; ')}. Give a field the org requires ` +
    "a value in the template's defaultValues (template: { file, id }), leave out an object its " +
    'user may not create, or run it once the org has requests left'
  );
}

/** What a forge resource's dry run printed, read: see {@link forgeDryRunAnswerSchema}. */
export function readForgeDryRun(stdout: string): ForgeDryRunAnswer {
  return readAnswer(FORGE_SCRIPT, 'the summary of a dry run', forgeDryRunAnswerSchema, stdout);
}

/** A forge run's summary, from its file or its stdout, read: see {@link forgeRunAnswerSchema}. */
export function readForgeRun(text: string): ForgeRunAnswer {
  return readAnswer(FORGE_SCRIPT, 'the summary of a run', forgeRunAnswerSchema, text);
}

/** What the removal of a forge run printed, read: see {@link forgeRemovalAnswerSchema}. */
export function readForgeRemoval(stdout: string): ForgeRemovalAnswer {
  return readAnswer(FORGE_SCRIPT, 'the outcome of a removal', forgeRemovalAnswerSchema, stdout);
}

/** What the preview of a forge run's removal printed, read: see {@link forgePreviewAnswerSchema}. */
export function readForgePreview(stdout: string): ForgePreviewAnswer {
  return readAnswer(FORGE_SCRIPT, 'the preview of a removal', forgePreviewAnswerSchema, stdout);
}

/** What the verification of a forge run printed, read: see {@link forgeVerifyAnswerSchema}. */
export function readForgeVerify(stdout: string): ForgeVerifyAnswer {
  return readAnswer(FORGE_SCRIPT, 'a verification', forgeVerifyAnswerSchema, stdout);
}

// ─── The answers, as the plan and the apply read every kind's ────────────────

/**
 * What a forge dry run counted, as its gate counts it: per object the records
 * a run would write, in all what `--max-total` holds the run to. The gate
 * counts the rows read to write; a row the target already holds is linked,
 * not written, so where the dry run would insert fewer, each object's count
 * is the most it writes. A dry run that never reached its gate, or that
 * counts nothing to write, is refused: a run held to no count is held to
 * nothing, and `--max-total` takes no nought.
 */
export function forgeDryRunCount(answer: ForgeDryRunAnswer): EnvDryRunCount {
  const plan = answer.writePlan;
  const said = (answer.wouldBeRefused ?? []).join(' ');
  // The clone's own codes, for what it said: the plan's words are its own.
  const codes = codesSaidIn(said, answer.wouldBeRefused, answer.wouldBeRefusedCodes);
  const coded = codes.length > 0 ? { refusalCodes: codes } : {};
  const requests = estimatedRequestsOf(answer.apiRequests?.target);
  if (plan === undefined) {
    return {
      objects: [],
      total: 0,
      created: 0,
      ...requests,
      storageBytes: 0,
      emails: [],
      refusal:
        said !== ''
          ? said
          : 'the clone never came to count what it would write, and a run held to no count is ' +
            'held to nothing',
      ...coded,
    };
  }
  const exact = answer.result.wouldInsertCount === plan.totalRows;
  const refusal =
    said !== ''
      ? said
      : plan.totalRows === 0
        ? 'it would write nothing: the clone reads no record to write; look at its record or ' +
          'the conditions of its tables'
        : undefined;
  const notes = forgeFieldNotes(answer.result);
  return {
    objects: plan.objects.map((object) => ({
      object: object.objectApiName,
      wouldCreate: object.rows,
      ...(exact ? {} : { atMost: true as const }),
    })),
    total: plan.totalRows,
    created: answer.result.wouldInsertCount,
    ...requests,
    storageBytes: plan.storageBytes,
    emails: plan.emails ?? [],
    ...(refusal !== undefined ? { refusal, ...coded } : {}),
    ...(notes.length > 0 ? { notes } : {}),
    ...(answer.earlierCopies ? { createNotes: [secondCopyNote(answer.earlierCopies)] } : {}),
  };
}

/**
 * What a report of records left drafts says of them: those the org said are
 * still drafts, apart from those it never said of, which may have their status.
 */
function draftsSaid({
  failedCount,
  perhapsDraft = 0,
}: ForgeRunAnswer['result']['errors'][number]): string[] {
  const still = failedCount - perhapsDraft;
  return [
    ...(still > 0 ? [`${still} written, and left as drafts: their status was not given back`] : []),
    ...(perhapsDraft > 0
      ? [
          `${perhapsDraft} written, and may have their status, or still be drafts: the org did ` +
            'not say',
        ]
      : []),
  ];
}

/** The records of a report the org refused, and those it never had. */
function refusedOrNotSent({
  failedCount,
  notSent = 0,
}: ForgeRunAnswer['result']['errors'][number]): string[] {
  const refused = failedCount - notSent;
  return [
    ...(refused > 0 ? [`${refused} refused by the org`] : []),
    ...(notSent > 0 ? [`${notSent} not sent: no call carried them to the org`] : []),
  ];
}

/** What a forge run wrote, per object, from its summary: the records it created, and the refused. */
export function forgeRunCount(answer: ForgeRunAnswer): EnvRunCount {
  // Past the bound, the ids are in the journal and the summary counts them.
  const counted =
    answer.result.remapInJournal === true ? answer.result.createdCountByObject : undefined;
  const objects = (
    counted ??
    answer.result.createdByObject.map((object) => ({
      objectApiName: object.objectApiName,
      created: object.sourceIds.length,
    }))
  ).map((object) => ({
    object: object.objectApiName,
    created: object.created,
    refused: 0,
    errors: [] as string[],
  }));
  for (const error of answer.result.errors) {
    // A link left empty, a row left aside: said under the step, no failure
    // of it (`forgeFieldLines`).
    if (error.failedCount === 0) continue;
    const named = error.name ?? error.objectApiName;
    const at = objects.find((object) => object.object === named);
    const said =
      error.leftDraft === true
        ? draftsSaid(error)
        : error.objectApiName === FORGE_STEP_REPORTS.secondPass
          ? [`${error.failedCount} left empty`]
          : refusedOrNotSent(error);
    if (at !== undefined) {
      at.refused += error.failedCount;
      at.errors.push(...said);
    } else {
      objects.push({
        object: named,
        created: 0,
        refused: error.failedCount,
        errors: said,
      });
    }
  }
  return { objects, created: answer.result.successCount };
}

/** What a verification found the run's records short of, in words; nothing when it holds them. */
export function verificationShortOf(answer: Pick<ForgeVerifyAnswer, 'result'>): string | undefined {
  const { result } = answer;
  if (result.verdict === 'unstable') {
    return (
      `no two of ${result.attempts} readings agreed: something still writes to the run's ` +
      'records; verify again once it is done'
    );
  }
  const parts = result.objects.flatMap((object) => {
    if (object.error !== undefined) return [`${object.objectApiName} not read (${object.error})`];
    const missing = object.deleted + object.notVisible;
    return [
      ...(missing > 0
        ? [`${object.objectApiName} ${missing} of ${object.expected} not there`]
        : []),
      ...(object.linksBroken > 0
        ? [
            `${object.objectApiName} ${object.linksBroken} lookup(s) that do not hold` +
              (object.emptyPerhapsByTheRun
                ? ` (${object.emptyPerhapsByTheRun.join(', ')} found empty, perhaps left out by ` +
                  'choice: what is kept of the run does not say)'
                : ''),
          ]
        : []),
    ];
  });
  return parts.length > 0 ? parts.join('; ') : undefined;
}

/**
 * What else left a verification partial, in words: lookups it could not
 * check, and more records created during the run by the user it wrote as than
 * it wrote, or that the org did not count. None says a record of the run is gone or wrong; nothing for a
 * run whose readings never agreed, which `verificationShortOf` says.
 */
export function verificationBesidesOf(
  answer: Pick<ForgeVerifyAnswer, 'result'>,
): string | undefined {
  const { result } = answer;
  if (result.verdict === 'unstable') return undefined;
  const parts = [
    ...result.objects.flatMap((object) => [
      ...(object.error === undefined && object.linksUnchecked !== undefined
        ? [`${object.objectApiName} lookups not checked (${object.linksUnchecked})`]
        : []),
      ...((object.moreInTheWindow ?? 0) > 0
        ? [
            `${object.objectApiName} ${object.moreInTheWindow} more record(s)` +
              `${moreByTypeSaid(object)} created during ` +
              "the run by the run's user than the run wrote",
          ]
        : []),
      ...(object.createdUnread !== undefined
        ? [`${object.objectApiName}: ${createdUnreadWords(object.createdUnread)}`]
        : []),
    ]),
    ...(result.linksUnchecked !== undefined
      ? [`lookups not checked (${result.linksUnchecked})`]
      : []),
    ...(result.createdUnread !== undefined ? [createdUnreadWords(result.createdUnread)] : []),
  ];
  return parts.length > 0 ? parts.join('; ') : undefined;
}

function messageOf(err: unknown): string {
  return withoutFilterValues(err instanceof Error ? err.message : String(err));
}
