/**
 * The `mask` kind of resource: records the org already holds — a sandbox
 * copied from production — masked by DataOps, through `sandforge-dataops`,
 * which drives the DataOps panel's own handler.
 *
 * The rules are DataOps rules: a set of the file's `masking:`, held to the
 * schema the panel's save goes through (`anonymizationTemplateSavePayloadSchema`)
 * and given to the script as a rules file, which it saves in its store as a
 * template; or a template that ships, by its id. A resource names one object
 * and the condition its records are selected by, as the script masks one
 * object a run; or no object, and every object its rules mask, Account's
 * person accounts among them where the org has them, as the panel's Apply
 * masks them. A rule set with no rule for its object is refused before any
 * org is reached: a run would mask nothing there.
 *
 * The snapshot comes first. The script takes a snapshot of the records it
 * masks — their masked fields as they are — before its first write, writes
 * nothing unless it was read whole, and masks only the records it holds: one
 * created since is left, counted, for the next apply. A resource given
 * `slices: true` is masked in slices of `maxRecords` records, each backed up
 * just before it is masked, as `--slices` masks them: an object past what one
 * snapshot holds is masked with a way back. The state keeps the snapshot's
 * id, or the set's. Each resource's store is its own folder of the state's,
 * `dataops/<resource>`: its snapshots, the template its rules were saved as,
 * the audit trail of its runs, the key of a run in slices until its set ends.
 *
 * Its steps are the script's: a dry run (`anonymize --dry-run --json`), which
 * counts the records each object's condition selects and reads the first of
 * them masked — the plan's count, and its refresh of a masking already
 * applied: the same rules and the same records are kept —; and a run
 * (`anonymize --yes --json`), given `--verify` when the resource asks it,
 * which reads the records it masked again by Id against its snapshot once it
 * ended, as Verify does. A field the rules name that the org does not
 * show the user blocks the resource, in the script's own words: a run would
 * leave its values in every record. A replace is a run again, over what the
 * runs before it masked: nothing is taken back first, and the values the
 * records held before the first masking stay only in that run's snapshot.
 *
 * Masking is one-way. `destroy` never puts personal data back into an org: it
 * deletes the resource's store — its snapshots, the only place the original
 * values were — and marks the resource destroyed. `sandforge-dataops
 * anonymize --restore <snapshot>` stays the person's own act, before a
 * destroy. A pipeline that tore an environment down and, in doing so,
 * unmasked a sandbox copied from production would be the worst thing this
 * kind could do.
 */

import { existsSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import {
  BACKUP_MAX_RECORDS_PER_OBJECT,
  MAX_SLICES_PER_SET,
  SLICE_REFUSAL,
  isSavedTemplateMethod,
  type AnonymizationMethod,
  type EnvDocumentPath,
  type EnvMaskResource,
  type EnvMaskRun,
  type EnvMaskingRule,
  type EnvMaskingSet,
  type EnvPlanObject,
  type EnvResourceState,
  type EnvRun,
  type EnvState,
  type EnvStepVerification,
  type MaskedInPart,
  type MaskingVerification,
  type MaskingVerifiedReads,
  type MaskingWaiting,
} from '@sandforge/shared';
import { anonymizationTemplateSavePayloadSchema } from '../../../src/bridge/validatePayload.js';
import { COUNT_FAILED, SNAPSHOT_NOT_TAKEN } from '../../../src/bridge/handlers/DataOpsHandler.js';
import { PIPELINE_MASKING_REFUSAL } from '../../../src/bridge/handlers/anonymizePipeline.js';
import { ANONYMIZATION_TEMPLATES } from '../../../src/bridge/templates/anonymizationTemplates.js';
import { assertSoqlIdentifier, assertSoqlWhere } from '../../../src/core/common/soqlValidator.js';
import { CRUD_FLS_DENIED } from '../../../src/core/metadata/CrudFlsGuard.js';
import { valuesAheadLines } from '../../../src/modules/dataops/maskedValueWords.js';
import { idLists } from '../../../src/modules/dataops/RecordRemoval.js';
import { fileConfigStore } from '../../fileConfigStore.js';
import {
  historyLines,
  historyRefusedLine,
  historyToDelete,
  PURGE_COMMENTED_POSTS,
} from '../../maskingHistoryWords.js';
import { masksObject, missingFieldLine, notWritableLine } from '../../sandforge-dataops.js';
import { apartWords } from '../../../src/modules/dataops/invitedCopies.js';
import { HISTORY_NOT_DELETABLE } from '../../../src/modules/dataops/maskingHistory.js';
import { attestationJson, attestationOf } from '../../../src/modules/dataops/maskingAttestation.js';
import {
  lateNotCountedWords,
  notReachedWords,
  type SetShort,
} from '../../../src/modules/dataops/slices/setReach.js';
import { bytesWords, diskNeeded } from '../../../src/modules/dataops/slices/slicePlan.js';
import { slicesReachedWords } from '../../../src/modules/dataops/slices/slicesReached.js';
import {
  neverChangedLine,
  neverChangedWays,
} from '../../../src/modules/dataops/neverChangedWords.js';
import { tiedSentence } from '../../../src/modules/dataops/tiedWords.js';
import { VERIFY_MAX_REQUESTS } from '../../../src/modules/dataops/maskingVerification.js';
import { verificationShort } from '../../maskingRequests.js';
import { withoutRecordIds } from '../../relayedLines.js';
import type { RunnableScript } from '../../scriptRunner.js';
import { isMaskingWaiting, maskingsLeftNotes } from './maskingsLeft.js';
import { isMaskingVerification } from '../../verificationWords.js';
import { OF_AN_ENVIRONMENT } from '../../dataopsOfAnEnvironment.js';
import { commandOf, typedWord } from '../../invocation.js';
import { DONE_EXIT } from '../../exitCodes.js';
import { STOP_SIGNALS, stopExitCode } from '../../stopSignals.js';
import {
  canonicalJson,
  codesSaidIn,
  readAnswer,
  refusalAt,
  valueOf,
  type EnvDryRunCount,
  type EnvFileRefusal,
} from './common.js';

/** The script a `mask` resource runs. */
export const DATAOPS_SCRIPT = 'sandforge-dataops' satisfies RunnableScript;

/** The file of a DataOps store its snapshots are listed in, as the script keeps it. */
const SNAPSHOTS_FILE = 'snapshots.json';

// ─── The masking sets ────────────────────────────────────────────────────────

/** A set's rules, named as the store saves them: what a run of a mask resource is given. */
export type EnvMaskRules = EnvMaskRun['rules'];

/**
 * The masking sets of the file, each held to the schema the DataOps panel's
 * save goes through, under its name: a setting a method does not take, a
 * Constant with no value, a field given two rules are refused where the
 * file wrote them.
 */
export function maskingSetsOf(
  masking: Readonly<Record<string, EnvMaskingSet>>,
): { sets: Record<string, EnvMaskRules> } | { refusals: EnvFileRefusal[] } {
  const sets: Record<string, EnvMaskRules> = {};
  const refusals: EnvFileRefusal[] = [];
  for (const [name, set] of Object.entries(masking)) {
    const checked = anonymizationTemplateSavePayloadSchema.safeParse({ name, rules: set.rules });
    if (!checked.success) {
      refusals.push(
        ...checked.error.issues.map((issue) =>
          refusalAt(
            ['masking', name, ...(issue.path as EnvDocumentPath)],
            `refused by the rules the DataOps panel saves: ${issue.message}`,
          ),
        ),
      );
      continue;
    }
    sets[name] = { name, rules: set.rules };
  }
  return refusals.length > 0 ? { refusals } : { sets };
}

/** A template that ships, by its id, its rules as a set's: what a run masks with. */
function shippedRules(id: string): EnvMaskRules | undefined {
  const template = ANONYMIZATION_TEMPLATES.find((each) => each.id === id);
  if (template === undefined) return undefined;
  const rules: EnvMaskingRule[] = template.rules.flatMap((rule) => {
    if (!isSavedTemplateMethod(rule.ruleType)) return [];
    const config = 'config' in rule ? rule.config : undefined;
    return [
      {
        fieldPattern: rule.fieldPattern,
        ruleType: rule.ruleType,
        ...(config !== undefined ? { config: { ...config } } : {}),
      },
    ];
  });
  return { name: template.name, rules };
}

// ─── The resource, converted ─────────────────────────────────────────────────

/**
 * What a mask resource runs, checked: the rules of the set it names, or of
 * the template that ships; and, when it names one, the object they mask,
 * which a rule of theirs must name — on Account, a Contact rule masks its
 * person accounts — or a run would mask nothing.
 */
export function maskRunOfResource(
  name: string,
  resource: EnvMaskResource,
  sets: Readonly<Record<string, EnvMaskRules>>,
): { run: EnvMaskRun; warnings: EnvFileRefusal[] } | { refusals: EnvFileRefusal[] } {
  const at: EnvDocumentPath = ['resources', name, 'rules'];
  let rules: EnvMaskRules | undefined;
  let source: EnvMaskRun['source'];
  if (typeof resource.rules === 'string') {
    rules = sets[resource.rules];
    source = { set: resource.rules };
    if (rules === undefined) {
      return {
        refusals: [refusalAt(at, `the rule set ${resource.rules} is refused: see masking`)],
      };
    }
  } else {
    const id = resource.rules.template;
    rules = shippedRules(id);
    source = { template: id };
    if (rules === undefined) {
      return {
        refusals: [
          refusalAt(
            [...at, 'template'],
            `there is no DataOps template "${id}" that ships: there is ` +
              ANONYMIZATION_TEMPLATES.map((each) => each.id).join(', '),
          ),
        ],
      };
    }
  }
  const object = resource.object;
  if (
    object !== undefined &&
    !masksObject({ id: rules.name, name: rules.name, rules: rules.rules }, object)
  ) {
    return {
      refusals: [
        refusalAt(
          ['resources', name, 'object'],
          `${'set' in source ? `the rule set ${source.set}` : `the template ${source.template}`} ` +
            `has no rule for ${object}: a run would mask nothing. Name an object its rules ` +
            'mask, or give it a rule for this one',
        ),
      ],
    };
  }
  const warnings: EnvFileRefusal[] = [];
  // A masking writes nothing into an empty field, and fills a filled one but
  // with nullify: asking whether a field is empty selects the same records after.
  const prefix = `${(object ?? '').toLowerCase()}.`;
  const written = new Map(
    rules.rules
      .filter((rule) => object !== undefined && rule.fieldPattern.toLowerCase().startsWith(prefix))
      .map((rule) => [(rule.fieldPattern.split('.')[1] ?? '').toLowerCase(), rule.ruleType]),
  );
  const overwritten = fieldsOfCondition(resource.where)
    .filter(({ field, empty }) => {
      const method = written.get(field.toLowerCase());
      return method !== undefined && (!empty || method === 'nullify');
    })
    .map(({ field }) => field);
  if (overwritten.length > 0) {
    warnings.push(
      refusalAt(
        ['resources', name, 'where'],
        `its condition reads ${overwritten.join(', ')}, which its rules write over: once masked, ` +
          'its records may no longer be those it selects, and a plan after reads them as gone. ' +
          'Select them by a field its rules leave as it is',
      ),
    );
  }
  return {
    run: {
      source,
      rules,
      ...(object !== undefined ? { object } : {}),
      ...(resource.where !== undefined ? { where: resource.where } : {}),
      // What the org runs as the records are written over refuses the
      // masking unless the file accepts it, as it does a seed's and a clone's.
      ...(resource.accept?.automation === true ? { acceptAutomation: true } : {}),
      // How the run reads and bounds what it masks, not what it writes:
      // none of them is in what the masking's fingerprint is of.
      ...(resource.slices === true ? { slices: true } : {}),
      ...(resource.maxRecords !== undefined ? { maxRecords: resource.maxRecords } : {}),
      ...(resource.maxRequests !== undefined ? { maxRequests: resource.maxRequests } : {}),
      // What it deletes beside the records it writes, and nothing it writes:
      // out of the fingerprint as the slices are.
      ...(resource.purgeHistory === true ? { purgeHistory: true } : {}),
      ...(resource.purgeCommentedPosts === true ? { purgeCommentedPosts: true } : {}),
      // What it reads once it ended, and nothing it writes: out of it too.
      ...(resource.verify === true ? { verify: true } : {}),
    },
    warnings,
  };
}

/**
 * The fields a SOQL condition compares, each once, and whether it only asks
 * whether one is empty: the name before each of its operators. Its text
 * values are left out first, so a field named in a value is none.
 */
function fieldsOfCondition(where: string | undefined): Array<{ field: string; empty: boolean }> {
  if (where === undefined) return [];
  const bare = where.replace(/'(?:[^'\\]|\\.)*'/g, "''");
  const found = new Map<string, boolean>();
  for (const match of bare.matchAll(
    /\b([A-Za-z][A-Za-z0-9_]*)\s*(=|!=|<>|<=|>=|<|>|\s(?:NOT\s+)?(?:LIKE|IN|INCLUDES|EXCLUDES)\b)\s*(null\b)?/gi,
  )) {
    const field = match[1] ?? '';
    if (/^(?:AND|OR|NOT)$/i.test(field)) continue;
    const empty = /^(?:=|!=|<>)$/.test(match[2] ?? '') && match[3] !== undefined;
    found.set(field, (found.get(field) ?? true) && empty);
  }
  return [...found].map(([field, empty]) => ({ field, empty }));
}

/**
 * What a masking writes, and nothing else: the fingerprint of a resource is
 * of this. Its rules by their content — a template that ships, as a set
 * holding the same rules — in any order, and what they mask; never the name
 * the store saves them under.
 */
export function maskWritten(run: EnvMaskRun): Record<string, unknown> {
  return {
    kind: 'mask',
    kindVersion: 1,
    rules: [...run.rules.rules]
      .map((rule) => ({ ...rule, fieldPattern: rule.fieldPattern.toLowerCase() }))
      .sort((a, b) => canonicalJson(a).localeCompare(canonicalJson(b))),
    object: run.object ?? null,
    where: run.where ?? null,
  };
}

/** The objects a masking writes over: its object, or every one its rules name. */
export function maskObjectsOf(run: EnvMaskRun): Array<{ object: string }> {
  if (run.object !== undefined) return [{ object: run.object }];
  const objects: string[] = [];
  for (const rule of run.rules.rules) {
    const object = rule.fieldPattern.split('.')[0] ?? '';
    if (!objects.includes(object)) objects.push(object);
  }
  return objects.map((object) => ({ object }));
}

/** The rules file a run is given, as `sandforge-dataops --rules` reads it: `{name, rules}`. */
export function maskRulesFileOf(run: EnvMaskRun): EnvMaskRules {
  return { name: run.rules.name, rules: run.rules.rules };
}

/** A resource's DataOps store, from the state's folder: `dataops/<resource>`. */
export function maskStoreOf(resource: string): string {
  return `dataops/${resource}`;
}

// ─── The lines ───────────────────────────────────────────────────────────────

/** What every line of a mask resource is given. */
export interface MaskLine {
  /** sf CLI alias of the org the environment is applied to. */
  target: string;
  run: EnvMaskRun;
  /** The rules file, written: given with --rules for a set's rules. */
  rulesFile: string;
  /** The DataOps store the script keeps its snapshots and its template in. */
  store: string;
}

/** The switches every line of a mask resource starts with. */
function maskSwitches(input: MaskLine): string[] {
  const { run } = input;
  return [
    'anonymize',
    '--org',
    valueOf('--org', input.target),
    ...(run.object !== undefined ? ['--object', valueOf('--object', run.object)] : []),
    ...(run.where !== undefined ? ['--where', valueOf('--where', run.where)] : []),
    ...('template' in run.source
      ? ['--template', valueOf('--template', run.source.template)]
      : ['--rules', valueOf('--rules', input.rulesFile)]),
    '--store',
    valueOf('--store', input.store),
    ...(run.acceptAutomation === true ? ['--accept-automation'] : []),
    ...(run.slices === true ? ['--slices'] : []),
    ...(run.maxRecords !== undefined ? ['--max-records', String(run.maxRecords)] : []),
    ...(run.maxRequests !== undefined ? ['--max-requests', String(run.maxRequests)] : []),
    ...(run.purgeHistory === true ? ['--purge-history'] : []),
    ...(run.purgeCommentedPosts === true ? [PURGE_COMMENTED_POSTS] : []),
  ];
}

/** What the line of a mask resource's dry run is given: see {@link maskDryRunLine}. */
export interface MaskDryRunLine extends MaskLine {
  /** The environment's file, which its lines name in place of the rules file of the plan. */
  environment?: string;
  /** The store the resource's runs keep, which they name in place of the plan's own. */
  runStore?: string;
}

/**
 * The line of a mask resource's dry run: what a run would mask, nothing
 * written. The rules file and the store a plan gives it are gone once the
 * plan ends: what it says to its reader names the environment's own.
 */
export function maskDryRunLine(input: MaskDryRunLine): string[] {
  const { environment, runStore } = input;
  return [
    ...maskSwitches(input),
    ...(environment !== undefined
      ? [OF_AN_ENVIRONMENT.file, valueOf(OF_AN_ENVIRONMENT.file, environment)]
      : []),
    ...(runStore !== undefined
      ? [OF_AN_ENVIRONMENT.store, valueOf(OF_AN_ENVIRONMENT.store, runStore)]
      : []),
    '--dry-run',
    '--json',
  ];
}

/**
 * The line of a mask resource's run: a snapshot, then the masking, unasked;
 * then, asked, its verification. The script refuses `--verify` with
 * `--dry-run`, which masks nothing to verify: it is on this line alone.
 */
export function maskApplyLine(input: MaskLine): string[] {
  return [
    ...maskSwitches(input),
    ...(input.run.verify === true ? ['--verify'] : []),
    '--yes',
    '--json',
  ];
}

// ─── The answers ─────────────────────────────────────────────────────────────

/** A message the handler posted, as the script prints it with --json. */
const postedSchema = z
  .object({ type: z.string().min(1), payload: z.record(z.string(), z.unknown()).optional() })
  .loose();

const countSchema = z.number().int().nonnegative();

/** What every `--json` answer of the script carries: the messages the panel would have received. */
const answerBase = {
  tool: z.literal(DATAOPS_SCRIPT),
  org: z.string().min(1),
  posted: z.array(postedSchema),
};

/**
 * What `sandforge-dataops anonymize --dry-run --json` prints: `slices` when
 * the line asked for them, which a plan reads the coverage's counts against.
 */
export const maskDryRunAnswerSchema = z.object({
  ...answerBase,
  command: z.literal('dry-run'),
  slices: z.literal(true).optional(),
  // Asked with --purge-history: a history the user may not delete refuses the run.
  purgeHistory: z.literal(true).optional(),
  // And with --purge-commented-posts: what its notes say of those posts.
  purgeCommentedPosts: z.literal(true).optional(),
  // What the script says a run would be refused for: read here for its bound of requests alone.
  wouldBeRefusedCodes: z.array(z.string()).optional(),
});

/**
 * What `sandforge-dataops anonymize --yes --json` prints of a run, and of its
 * verification, kept as it came: the SHA-256 of its attestation is of the
 * JSON its keys make in their order, as `--out` writes it.
 */
export const maskRunAnswerSchema = z.object({
  ...answerBase,
  command: z.literal('run'),
  verification: z
    .custom<MaskingVerification>(isMaskingVerification, {
      error: 'not a verification of the masking',
    })
    .optional(),
});

export type MaskDryRunAnswer = z.infer<typeof maskDryRunAnswerSchema>;
export type MaskRunAnswer = z.infer<typeof maskRunAnswerSchema>;

/** What a mask resource's dry run printed, read: see {@link maskDryRunAnswerSchema}. */
export function readMaskDryRun(stdout: string): MaskDryRunAnswer {
  return readAnswer(DATAOPS_SCRIPT, 'the answer of a dry run', maskDryRunAnswerSchema, stdout);
}

/** What a mask resource's run printed, read: see {@link maskRunAnswerSchema}. */
export function readMaskRun(stdout: string): MaskRunAnswer {
  return readAnswer(DATAOPS_SCRIPT, 'the answer of a masking', maskRunAnswerSchema, stdout);
}

/** The payload of the last message of `type` the handler posted. */
function postedOf(
  posted: ReadonlyArray<z.infer<typeof postedSchema>>,
  type: string,
): Record<string, unknown> | undefined {
  return posted.filter((message) => message.type === type).at(-1)?.payload;
}

/** What the handler refused, in its words, or undefined. */
function postedError(posted: ReadonlyArray<z.infer<typeof postedSchema>>): string | undefined {
  const error = postedOf(posted, 'dataops:error');
  if (error === undefined) return undefined;
  return typeof error['message'] === 'string' ? error['message'] : 'refused';
}

/** A code as an answer of the environment carries one. */
const REFUSAL_CODE = /^[A-Z][A-Z_]{1,40}$/;

/** The code the handler refused under; none when it gave none of its own (`UNKNOWN`). */
function postedErrorCode(posted: ReadonlyArray<z.infer<typeof postedSchema>>): string {
  const code = postedOf(posted, 'dataops:error')?.['code'];
  return typeof code === 'string' && code !== 'UNKNOWN' && REFUSAL_CODE.test(code) ? code : '';
}

/** A masking method, as the script writes it. */
const methodSchema = z.custom<AnonymizationMethod>((value) => typeof value === 'string');

/** The records of other objects tied to those masked, counted: they keep what they hold. */
const tiedSchema = z.array(
  z.object({
    objectApiName: z.string().min(1),
    records: countSchema.nullable(),
    atLeast: z.literal(true).optional(),
    unread: z.string().optional(),
    neverChanged: z.literal(true).optional(),
  }),
);

const coverageSchema = z.object({
  objects: z.array(
    z
      .object({
        objectApiName: z.string().min(1),
        count: countSchema.nullable(),
        // Of a task or an event, those of the count the org archived.
        archived: countSchema.nullable().optional(),
        // Of the emails, those sent or received, which no one may change: not in the count.
        neverChanged: countSchema.optional(),
        // How a run in slices cuts it: planned when asked, or when it holds
        // more than a snapshot does.
        slicePlan: z
          .object({
            size: z.number().int().positive(),
            slices: z.number().int().positive(),
            // Set when planned on the org's own figure of the records.
            approximate: z.boolean().optional(),
          })
          .loose()
          .optional(),
        // The fields whose rule the org does not take on every record.
        otherValues: z
          .array(
            z.object({
              field: z.string(),
              method: methodSchema,
              by: z.enum(['repeats', 'too-long', 'required']),
              methods: z.array(methodSchema),
            }),
          )
          .optional(),
      })
      .loose(),
  ),
  // Of a run in slices: the disk its snapshots take, against what the store's disk has free.
  // And the requests its first slice is reached with, which a bound below refuses the run for,
  // those it sends in all, and those its verification sends more.
  plan: z
    .object({
      diskBytes: countSchema,
      diskFree: countSchema.optional(),
      firstSlice: countSchema.optional(),
      requests: countSchema.optional(),
      verify: countSchema.optional(),
    })
    .loose()
    .optional(),
  // Of a run of whole objects, the requests it sends in all, and those its verification sends more.
  wholeRun: z
    .object({ requests: countSchema, verify: countSchema.optional() })
    .loose()
    .optional()
    .catch(undefined),
  // A set of slices of its rules left open in its store, which a new run is refused for.
  sliceSet: z
    .object({
      setId: z.string().min(1),
      done: countSchema,
      total: countSchema,
      savedAt: z.string(),
      state: z.string(),
    })
    .loose()
    .optional(),
  // Where the last run of these objects and this filter stopped, which a run starts over.
  checkpoint: z.object({ id: z.string() }).loose().optional(),
  resumeRefusedRun: z.string().optional(),
  // The maskings its store keeps stopped before their end, that one among them.
  waiting: z.array(z.custom<MaskingWaiting>(isMaskingWaiting)).optional(),
  // The encrypted fields its run is refused over: no snapshot can keep their values.
  encryptedNotKept: z.object({ message: z.string() }).loose().optional(),
  // Why its run is refused whose every record is one no one may change.
  nothingToChange: z.object({ code: z.string(), message: z.string() }).loose().optional(),
  tied: tiedSchema.optional(),
  // What field history, and the feed, keep of the fields a run writes.
  history: z
    .array(
      z
        .object({
          objectApiName: z.string().min(1),
          historyObject: z.string(),
          trackedFields: z.array(z.string()),
          withoutValue: z.array(z.string()).optional(),
          // Of its feed, counted in posts.
          feed: z.literal(true).optional(),
          rows: countSchema.optional(),
          atLeast: z.literal(true).optional(),
          commented: countSchema.optional(),
          withOtherFields: countSchema.optional(),
          deletable: z.boolean(),
          unread: z.string().optional(),
        })
        .loose(),
    )
    .optional(),
});

const previewSchema = z.object({
  objects: z.array(
    z
      .object({
        objectApiName: z.string().min(1),
        fields: z.array(z.string()),
        error: z.string().optional(),
        notCovered: z.literal(true).optional(),
        writeDenied: z.object({ deniedFields: z.array(z.string()) }).optional(),
      })
      .loose(),
  ),
  fieldsNotFound: z.array(z.object({ objectApiName: z.string(), fieldApiName: z.string() })),
});

/** What a dry run counted per object, and what it says a run would be refused for. */
export interface MaskDryRead {
  objects: Array<{ object: string; count: number | null }>;
  refusals: string[];
  /** The code of each of `refusals`, the one its run is refused with, in their order; empty for those with none. */
  refusalCodes: string[];
  /** The emails a run makes the org send as it writes the records over, per daily limit. */
  emails: Array<{ limit: 'SingleEmail' | 'DailyWorkflowEmails'; emails: number }>;
  /** What field history keeps of the fields a run writes, in the script's words. */
  notes: string[];
}

/**
 * What a dry run read of what the org runs as a run writes the records over:
 * its emails per daily limit, and why a real run would be refused for it —
 * what fires not accepted, past the day's emails, emails the org delivers
 * not accepted.
 */
const automationSchema = z
  .object({
    emails: z.array(
      z
        .object({ limit: z.enum(['SingleEmail', 'DailyWorkflowEmails']), emails: countSchema })
        .loose(),
    ),
    refusals: z.array(z.object({ code: z.string(), message: z.string() }).loose()),
  })
  .loose();

/**
 * What a dry run says: per object, the records its condition selects; and
 * what refuses a run now, in the script's words and under the code the run
 * itself is refused with — the handler's refusal, an object the org would not
 * count or read, one past what a snapshot or a set of slices holds, a disk
 * short of the slices, a field the rules name that the org does not show the
 * user, an object of which they mask no field, what the user may not edit.
 */
export function maskDryRead(answer: MaskDryRunAnswer): MaskDryRead {
  const refusals: string[] = [];
  const refusalCodes: string[] = [];
  const refuse = (code: string, message: string): void => {
    refusals.push(message);
    refusalCodes.push(code);
  };
  const error = postedError(answer.posted);
  if (error !== undefined) refuse(postedErrorCode(answer.posted), error);
  const coverage = coverageSchema.safeParse(
    postedOf(answer.posted, 'dataops:anonymize:coverage:response'),
  );
  const preview = previewSchema.safeParse(
    postedOf(answer.posted, 'dataops:anonymize:preview:response'),
  );
  if (!coverage.success || !preview.success) {
    if (error === undefined) {
      refuse(
        '',
        'the masking never came to say what it would mask, and a run nobody counted is masked ' +
          'blind',
      );
    }
    return { objects: [], refusals, refusalCodes, emails: [], notes: [] };
  }
  const automation = automationSchema.safeParse(
    postedOf(answer.posted, 'dataops:automation:response'),
  );
  const objects = coverage.data.objects.map((object) => ({
    object: object.objectApiName,
    count: object.count,
  }));
  for (const object of coverage.data.objects) {
    const plan = object.slicePlan;
    // Planned in slices on the org's own figure, a run counts no more.
    if (object.count === null && !(answer.slices === true && plan !== undefined)) {
      refuse(
        COUNT_FAILED,
        `${object.objectApiName}: the org did not count the records it would mask`,
      );
    }
    // Refused before its first write, in the script's run: the plan said it would go.
    if (answer.slices !== true && plan !== undefined && (object.count ?? 0) > plan.size) {
      refuse(
        SNAPSHOT_NOT_TAKEN,
        `${object.objectApiName} holds ${object.count ?? 0} record(s), more than the ` +
          `${plan.size} a snapshot holds of one object: a run is refused and masks nothing ` +
          `(slices: true masks it in ${plan.slices} slices, each backed up just before it is ` +
          `masked, or maxRecords takes up to ${BACKUP_MAX_RECORDS_PER_OBJECT})`,
      );
    }
    if (answer.slices === true && plan !== undefined && plan.slices > MAX_SLICES_PER_SET) {
      refuse(
        SLICE_REFUSAL.tooMany,
        `${object.objectApiName} would take ${plan.slices} slices of ${plan.size} record(s), more ` +
          `than the ${MAX_SLICES_PER_SET} a set holds: a run is refused and masks nothing ` +
          `(maxRecords takes up to ${BACKUP_MAX_RECORDS_PER_OBJECT} a slice, and object with ` +
          'where masks fewer)',
      );
    }
  }
  const disk = coverage.data.plan;
  if (
    answer.slices === true &&
    disk?.diskFree !== undefined &&
    diskNeeded(disk.diskBytes) > disk.diskFree
  ) {
    refuse(
      SLICE_REFUSAL.diskShort,
      `the slices' snapshots take about ${bytesWords(diskNeeded(disk.diskBytes))}, and the disk of ` +
        `the resource's store has ${bytesWords(disk.diskFree)} free: a run is refused and masks ` +
        'nothing (free some of it, or mask fewer records with object and where)',
    );
  }
  if (answer.wouldBeRefusedCodes?.includes(SLICE_REFUSAL.requestsTooLow)) {
    const needed = disk?.firstSlice;
    refuse(
      SLICE_REFUSAL.requestsTooLow,
      'maxRequests does not reach the end of its first slice' +
        (needed !== undefined ? `, which takes ${needed} requests, its reads among them` : '') +
        ': a run is refused and masks nothing (' +
        (needed !== undefined ? `maxRequests: ${needed} or more` : 'give it more') +
        ' masks it, or part of it, the set left open for --resume)',
    );
  }
  const open = coverage.data.sliceSet;
  if (open !== undefined && open.state === 'open') {
    refuse(
      SLICE_REFUSAL.runOpen,
      `a masking in slices of its rules stopped part way and is still open in its store (set ` +
        `${open.setId}, ${slicesReachedWords(open)}, last moved ` +
        `${open.savedAt}): a run is refused until it is resumed or given up, with ` +
        `${commandOf('dataops')} anonymize and the resource's store, --resume or --abandon`,
    );
  }
  for (const object of preview.data.objects) {
    if (object.error !== undefined) {
      // Counted and not read: no snapshot of it can be taken.
      refuse(SNAPSHOT_NOT_TAKEN, `${object.objectApiName}: not read: ${object.error}`);
    } else if (object.notCovered === true) {
      // As the preview marks it: an object with records whose rules mask no
      // field. One with no record holds nothing to mask, and its run refuses
      // nothing: read from its empty list of fields, it blocked the plan.
      refuse(
        PIPELINE_MASKING_REFUSAL.masksNothing,
        `${object.objectApiName}: its rules mask no field the org shows this user: a run would ` +
          'mask nothing there',
      );
    }
    const denied = object.writeDenied?.deniedFields;
    if (denied?.length === 0) refuse(CRUD_FLS_DENIED, notWritableLine(object.objectApiName));
    for (const field of denied ?? []) {
      refuse(CRUD_FLS_DENIED, notWritableLine(object.objectApiName, field));
    }
  }
  for (const missing of preview.data.fieldsNotFound) {
    refuse(
      PIPELINE_MASKING_REFUSAL.fieldsUnseen,
      missingFieldLine(missing.objectApiName, missing.fieldApiName),
    );
  }
  const nothingToChange = coverage.data.nothingToChange;
  if (nothingToChange !== undefined) refuse(nothingToChange.code, nothingToChange.message);
  const encrypted = coverage.data.encryptedNotKept?.message;
  if (encrypted !== undefined) refuse(SNAPSHOT_NOT_TAKEN, encrypted);
  // A run asked to delete the field history of what it masks, where the user
  // may not: refused before it writes, under the masking's own code.
  const historyRefused = historyRefusedLine(coverage.data.history, answer.purgeHistory === true);
  if (historyRefused !== undefined) refuse(HISTORY_NOT_DELETABLE, historyRefused);
  for (const refusal of automation.success ? automation.data.refusals : []) {
    refuse(refusal.code, refusal.message);
  }
  const emails = automation.success
    ? automation.data.emails.map(({ limit, emails: n }) => ({ limit, emails: n }))
    : [];
  return {
    objects,
    refusals,
    refusalCodes,
    emails,
    notes: [
      // In how many slices a run goes, which the plan gave as one count.
      ...coverage.data.objects.flatMap(({ objectApiName, slicePlan: plan }) =>
        answer.slices === true && plan !== undefined && plan.slices <= MAX_SLICES_PER_SET
          ? [
              `${objectApiName}: in ${plan.approximate ? 'about ' : ''}${plan.slices} ` +
                `slice${plan.slices === 1 ? '' : 's'} of up to ${plan.size} records, each backed up just before it is masked`,
            ]
          : [],
      ),
      ...coverage.data.objects.flatMap((object) => {
        const apart = apartWords(object);
        return apart ? [`${object.objectApiName}: ${apart}`] : [];
      }),
      // The refusal of a run with nothing else to mask says them, and what can be done.
      ...(nothingToChange === undefined
        ? neverChangedNotes(coverage.data.objects, answer.org)
        : []),
      // What its rules do not name, and which names the people they mask.
      ...(objects.some(({ count }) => count !== 0)
        ? tiedNotes(coverage.data.tied, { alias: answer.org })
        : []),
      // A fixed value in a field the org holds unique goes on one record alone.
      ...coverage.data.objects.flatMap((object) =>
        valuesAheadLines(object.objectApiName, object.otherValues),
      ),
      ...historyLines(coverage.data.history, answer).map((line) => line.trim()),
      ...maskingsLeftNotes(coverage.data),
    ],
  };
}

/** What a plan says of the records no one may change, by object, then what can be done of them. */
function neverChangedNotes(
  objects: ReadonlyArray<{ objectApiName: string; neverChanged?: number | undefined }>,
  alias: string,
): string[] {
  const never = objects.flatMap(({ objectApiName, neverChanged: records = 0 }) =>
    records > 0 ? [{ objectApiName, records }] : [],
  );
  return [
    ...never.map((o) => `${o.objectApiName}: ${neverChangedLine(o.records)}`),
    ...neverChangedWays(never, { onPage: false, alias }),
  ];
}

/** What a plan, or a run that ended, says of the records tied to those masked: one note, or none. */
function tiedNotes(
  tied: z.infer<typeof tiedSchema> | undefined,
  { alias, kept }: { alias: string; kept?: boolean },
): string[] {
  const said = tiedSentence(tied, { onPage: false, alias, ...(kept ? { kept } : {}) }).trim();
  return said === '' ? [] : [said];
}

/**
 * What a plan says of a resource asked to verify itself in slices whose
 * `maxRequests` may not hold its verification too, which its dry run counts:
 * applied, it masked every record and ended partial, unverified, each time.
 * Undefined when it holds both, and where the dry run did not say what they take.
 */
export function maskBoundNote(
  run: Pick<EnvMaskRun, 'verify' | 'slices' | 'maxRequests'>,
  answer: MaskDryRunAnswer,
): string | undefined {
  if (run.verify !== true || run.slices !== true) return undefined;
  const coverage = coverageSchema.safeParse(
    postedOf(answer.posted, 'dataops:anonymize:coverage:response'),
  );
  const { requests, verify } = (coverage.success ? coverage.data.plan : undefined) ?? {};
  if (requests === undefined || verify === undefined) return undefined;
  const short = verificationShort(run.maxRequests, { requests, verify });
  if (!short) return undefined;
  return (
    `the masking takes about ${requests} requests and its verification about ${verify} more, ` +
    (run.maxRequests !== undefined
      ? `which maxRequests: ${run.maxRequests} may not hold`
      : `and without maxRequests it stops at ${VERIFY_MAX_REQUESTS}`) +
    `: maxRequests: ${short.both} or more holds both, and short of it the resource ends partial, ` +
    'not verified'
  );
}

/**
 * The API requests an apply of a mask resource sends, about: its run's, as its
 * dry run said them, and its verification's where it asks one, within
 * `maxRequests`, which holds both. Nothing where the dry run said none, as an
 * object the org did not count, whose run is refused.
 */
export function maskRequestsOf(
  run: Pick<EnvMaskRun, 'verify' | 'maxRequests'>,
  answer: MaskDryRunAnswer,
): Pick<EnvDryRunCount, 'apiRequests'> {
  const coverage = coverageSchema.safeParse(
    postedOf(answer.posted, 'dataops:anonymize:coverage:response'),
  );
  const { plan, wholeRun } = coverage.success ? coverage.data : {};
  const { requests, verify = 0 } = plan ?? wholeRun ?? {};
  if (requests === undefined) return {};
  const sent = requests + (run.verify === true ? verify : 0);
  return { apiRequests: Math.min(sent, run.maxRequests ?? sent) };
}

/**
 * What a mask dry run counted, read as every kind's is: per object the
 * records a run would write over, and in all, and the emails the org sends
 * as they are written over, which the day's email gate sums with the other
 * resources'. A masking creates no record: what a whole run creates is none,
 * and it takes no data storage. The requests are the resource's to say, whose
 * verification no dry run asks: {@link maskRequestsOf}.
 */
export function maskDryRunCount(answer: MaskDryRunAnswer): EnvDryRunCount {
  const read = maskDryRead(answer);
  const objects = read.objects.map((object) => ({
    object: object.object,
    wouldCreate: object.count ?? 0,
  }));
  const refusal = read.refusals.length > 0 ? read.refusals.join(' ') : undefined;
  const codes = refusal !== undefined ? codesSaidIn(refusal, read.refusals, read.refusalCodes) : [];
  return {
    objects,
    total: objects.reduce((sum, object) => sum + object.wouldCreate, 0),
    created: 0,
    storageBytes: 0,
    emails: read.emails,
    ...(refusal !== undefined ? { refusal } : {}),
    ...(codes.length > 0 ? { refusalCodes: codes } : {}),
    ...(read.notes.length > 0 ? { notes: read.notes } : {}),
  };
}

const resultSchema = z
  .object({
    status: z.string().optional(),
    objects: z
      .array(
        z
          .object({
            objectApiName: z.string().min(1),
            total: countSchema,
            processed: countSchema,
            failed: countSchema,
            notMasked: countSchema,
            // Among those processed, the ones that held nothing to mask.
            nothingToMask: countSchema.optional(),
            // Among those not masked, the ones its snapshot holds no copy of.
            notInSnapshot: countSchema.optional(),
            // Among those, the ones the user the run writes as created.
            createdByRunUser: countSchema.optional(),
            // Among those not masked, those no one may change.
            neverChanged: countSchema.optional(),
            // Among those failed, the ones left as someone changed them: the org refused none.
            changedMeanwhile: countSchema.optional(),
            // Among those refused, the ones the org refused any change of.
            notAllowed: z
              .object({ records: countSchema, codes: z.array(z.string().max(255)) })
              .optional(),
          })
          .loose(),
      )
      .optional(),
    fieldsNotFound: z
      .array(z.object({ objectApiName: z.string(), fieldApiName: z.string() }))
      .optional(),
    // Among those not masked, the ones masked in part, with the fields they keep.
    maskedInPart: z
      .array(
        z.object({
          objectApiName: z.string(),
          records: countSchema,
          fields: z.array(z.object({ field: z.string(), records: countSchema })),
        }),
      )
      .optional(),
    snapshot: z
      .object({ operationId: z.string().min(1).max(200) })
      .loose()
      .optional(),
    // Of a run in slices, its set, which --restore takes in place of a snapshot.
    slices: z
      .object({
        setId: z.string().min(1).max(200),
        // What came while the run went, not counted: it ended partial for it.
        lateNotCounted: z.array(z.string().max(255)).optional(),
      })
      .loose()
      .optional(),
    // What it left could not be kept with its snapshot: it ended partial for it.
    leftNotKept: z.literal(true).optional(),
    // Of a run of whole objects, those whose records created while it went could not be looked for.
    lateNotCounted: z.array(z.string().max(255)).optional(),
    // Those the org refused to say whom the texts are about in: their names may stay there.
    namesNotRead: z.array(z.string().max(255)).optional(),
    tied: tiedSchema.optional(),
    // The org refused every record: nothing was masked.
    wroteNothing: z.literal(true).optional(),
    // What it did with the field history and the posts it was asked to delete.
    history: z
      .object({
        objects: z.array(
          z
            .object({
              deleted: countSchema.optional(),
              notReached: countSchema.optional(),
              notRead: countSchema.optional(),
            })
            .loose(),
        ),
      })
      .loose()
      .optional(),
    message: z.string().optional(),
    errors: z.array(z.object({ objectApiName: z.string(), message: z.string() })).optional(),
  })
  .loose();

/** What a masking run did, per object, and the snapshot it took first. */
export interface MaskRunCount {
  objects: Array<{
    object: string;
    masked: number;
    /** Those that held nothing to mask, when there are any: nothing was written on them. */
    nothingToMask?: number;
    refused: number;
    notMasked: number;
    /** Among `notMasked`, those left because the snapshot holds no copy of them. */
    notInSnapshot?: number;
    /** Among those, the ones the user the run writes as created. */
    createdByRunUser?: number;
    /** Among `notMasked`, those no one may change: no run after masks them. */
    neverChanged?: number;
    /** Among `notMasked`, those left as someone changed them while their update waited. */
    changedMeanwhile?: number;
    /** Among `refused`, those the org refused any change of, under its codes. */
    notAllowed?: { records: number; codes: string[] };
  }>;
  /** Among `notMasked`, those masked in part, by object, with the fields they keep. */
  inPart?: MaskedInPart[];
  /**
   * The snapshot of their values before, taken before the first write; of a
   * run in slices, its set, whose slices were each taken before their own.
   */
  snapshotId?: string;
  /** What it left could not be kept with that snapshot, whose verification says incomplete. */
  leftNotKept?: true;
  /** Of a run in slices, the objects whose records created while it went were not counted. */
  lateNotCounted?: string[];
  /** The same of a run of whole objects, which leaves no set open: a new run looks for them. */
  createdUntold?: string[];
  /** The objects the org refused to say whom the texts are about in, whose names may stay there. */
  namesNotRead?: string[];
  /** What it says beside how it ended: the records tied to those it masked, which keep what they hold. */
  notes?: string[];
  /**
   * Set when it left some of the field history or the posts it was asked to
   * delete: a stop came first, or the org would not read them. `set` when
   * the run was in slices, whose set stays open for it.
   */
  historyToDelete?: 'run' | 'set';
  /** What refused or stopped it, in the handler's words. */
  refusal?: string;
  /**
   * Why a run that ended 0 still left values as they were: fields the org
   * lacks, in the answer a journal kept of a run from before such a run was
   * refused.
   */
  short?: string;
  /** What its verification found, when it was asked one and said it: its attestation. */
  verification?: MaskVerified;
  /**
   * The masking itself answered: past its gates, it went through its records.
   * A run that found none to mask, or that a gate refused after printing its
   * answer — the automation the org runs, a field history the user may not
   * delete —, posts no result of a masking: it has nothing to verify.
   */
  wentThrough?: true;
}

/** A verification that said what it found, as a step carries it. */
export type MaskVerified = Extract<EnvStepVerification, { verdict: string }>;

/**
 * A verification as its attestation says it: its verdict, the attestation —
 * counts and names, never a value nor a record Id — and the SHA-256 of its
 * JSON, as the file `--out` writes holds it.
 */
export function maskVerificationOf(verification: MaskingVerification): MaskVerified {
  const { sha256 } = attestationJson(verification);
  return {
    verdict: verification.verdict,
    sha256,
    attestation: attestationOf(verification) as unknown as Record<string, unknown>,
  };
}

/**
 * A run's answer as an apply shows it: its verification as its attestation,
 * which names no record, and the records it left or the org refused counted.
 * The page and the command line list the Ids of the records a value is left
 * on, to open or mask them again; an apply's answer reaches a pipeline's logs
 * and an agent.
 */
export function shownMaskAnswer(answer: MaskRunAnswer): MaskRunAnswer {
  return {
    ...answer,
    posted: answer.posted.map((message) => ({
      ...message,
      ...(message.payload !== undefined ? { payload: withoutLeftIds(message.payload) } : {}),
    })),
    ...(answer.verification !== undefined
      ? { verification: attestationOf(answer.verification) as unknown as MaskingVerification }
      : {}),
  };
}

/** The keys of an answer that hold a sentence: the run's, or the org's as it refused a record. */
const SENTENCES: ReadonlySet<string> = new Set(['message', 'example', 'said']);

/**
 * What a message holds without a record's Id: the lists of those the run left
 * or was refused go, `failedIds` as `ids`, and a sentence that names some says
 * how many.
 */
function withoutLeftIds<T>(held: T): T;
function withoutLeftIds(held: unknown): unknown {
  if (Array.isArray(held)) return held.map((one: unknown) => withoutLeftIds(one));
  if (typeof held !== 'object' || held === null) return held;
  return Object.fromEntries(
    Object.entries(held)
      .filter(([key]) => !/^ids$|Ids$/.test(key))
      .map(([key, value]: [string, unknown]) => [
        key,
        typeof value === 'string' && SENTENCES.has(key)
          ? withoutRecordIds(value)
          : withoutLeftIds(value),
      ]),
  );
}

/**
 * What a masking run did, from its answer: per object the records it masked,
 * those that held nothing to mask, refused, and left with their values; the
 * snapshot it took first, which a failure names too. A run that found nothing
 * to mask posts no result, and masked nothing.
 */
export function maskRunCount(answer: MaskRunAnswer): MaskRunCount {
  const masked = postedOf(answer.posted, 'dataops:anonymize:response');
  const result = resultSchema.safeParse(masked ?? postedOf(answer.posted, 'dataops:error') ?? {});
  const data = result.success ? result.data : {};
  const objects = (data.objects ?? []).map((object) => ({
    object: object.objectApiName,
    masked: Math.max(0, object.processed - (object.nothingToMask ?? 0)),
    ...(object.nothingToMask ? { nothingToMask: object.nothingToMask } : {}),
    refused: object.failed - (object.changedMeanwhile ?? 0),
    notMasked: object.notMasked,
    ...(object.notInSnapshot ? { notInSnapshot: object.notInSnapshot } : {}),
    ...(object.createdByRunUser ? { createdByRunUser: object.createdByRunUser } : {}),
    ...(object.neverChanged ? { neverChanged: object.neverChanged } : {}),
    ...(object.changedMeanwhile ? { changedMeanwhile: object.changedMeanwhile } : {}),
    ...(object.notAllowed ? { notAllowed: object.notAllowed } : {}),
  }));
  const error = postedError(answer.posted);
  const missing = (data.fieldsNotFound ?? []).map((m) =>
    missingFieldLine(m.objectApiName, m.fieldApiName),
  );
  const snapshotId = data.snapshot?.operationId ?? data.slices?.setId;
  const verification =
    answer.verification !== undefined ? maskVerificationOf(answer.verification) : undefined;
  // Its values are kept by the snapshot it took first, or its slices.
  const kept = data.wroteNothing !== true;
  const notes = tiedNotes(data.tied, { alias: answer.org, kept });
  return {
    objects,
    ...(data.maskedInPart?.length ? { inPart: data.maskedInPart } : {}),
    ...(snapshotId !== undefined ? { snapshotId } : {}),
    ...(data.leftNotKept ? { leftNotKept: true as const } : {}),
    ...(data.slices?.lateNotCounted?.length ? { lateNotCounted: data.slices.lateNotCounted } : {}),
    ...(data.lateNotCounted?.length ? { createdUntold: data.lateNotCounted } : {}),
    ...(data.namesNotRead?.length ? { namesNotRead: data.namesNotRead } : {}),
    ...(notes.length > 0 ? { notes } : {}),
    ...(historyToDelete(data.history)
      ? { historyToDelete: data.slices !== undefined ? ('set' as const) : ('run' as const) }
      : {}),
    ...(error !== undefined ? { refusal: error } : {}),
    ...(missing.length > 0 ? { short: missing.join('; ') } : {}),
    ...(verification !== undefined ? { verification } : {}),
    ...(masked !== undefined ? { wentThrough: true as const } : {}),
  };
}

/** The counts of a verification's attestation a short says. */
type AttestedTotals = Partial<
  Record<
    'valuesLeft' | 'foundElsewhere' | 'historyLeft' | 'feedLeft' | 'notRead' | 'notKept',
    number
  >
>;

/**
 * Why a masking asked to verify itself is not applied whole, from what its
 * verification found: values left in its fields, elsewhere in its records, in
 * their field history or in their feed; records it could not read, its bound of requests
 * named when it stopped there; or a verification that said nothing. Undefined
 * for one that found nothing left and read every record.
 */
export function maskVerifiedShort(
  verification: EnvStepVerification | undefined,
): string | undefined {
  if (verification === undefined) return 'not verified: its verification said nothing';
  if ('unread' in verification) return `not verified: ${verification.unread}`;
  if (verification.verdict === 'clean') return undefined;
  const totals = (verification.attestation['totals'] ?? {}) as AttestedTotals;
  const notRead = totals.notRead ?? 0;
  const notKept = totals.notKept ?? 0;
  const slices = verification.attestation['slices'] as SetShort | undefined;
  const reads = (verification.attestation['reads'] ?? {}) as Partial<MaskingVerifiedReads>;
  const notReached = notReachedWords(slices);
  const notCounted = lateNotCountedWords(slices);
  const unsaid = verification.attestation['leftUnsaid'] === true || notCounted.length > 0;
  const found = [
    `${totals.valuesLeft ?? 0} value(s) left in the fields it masked`,
    `${totals.foundElsewhere ?? 0} found elsewhere in its records`,
    ...((totals.historyLeft ?? 0) > 0
      ? [`${totals.historyLeft ?? 0} line(s) of field history still holding one`]
      : []),
    ...((totals.feedLeft ?? 0) > 0
      ? [`${totals.feedLeft ?? 0} post(s) of the feed still holding one`]
      : []),
    ...(notRead > 0 ? [`${notRead} record(s) not read`] : []),
    ...(notKept > 0 ? [`${notKept} record(s) no copy was kept of`] : []),
    ...(verification.attestation['leftUnsaid'] === true
      ? ['a run that did not say every record it left as it was']
      : []),
    ...notReached,
    ...notCounted,
  ];
  return (
    `its verification found ${found.join(', ')}: ` +
    (verification.verdict === 'left'
      ? 'personal data is still in the org'
      : notKept > 0 || notReached.length > 0
        ? 'not every record was masked and read again'
        : unsaid
          ? 'not every record is known to be masked'
          : 'not every record it masked was read again') +
    (reads.stoppedAtBound === true
      ? `; it stopped at the ${reads.maxRequests} request(s) it had, maxRequests holding the ` +
        'masking and its verification together'
      : '')
  );
}

// ─── What the org holds of a masking applied ─────────────────────────────────

/**
 * What the resources applied after a masking in the same environment created
 * since its last run, per object, read in their own runs: those its
 * condition selects, and those it may select or not.
 */
export interface MaskCreatedAfter {
  /**
   * Records its condition selects, which are theirs and no drift: a masking
   * with no condition selects every record of its object, theirs among them;
   * one with a condition, those its runs name that it selects, counted in
   * the org by their ids.
   */
  theirs: Map<string, number>;
  /**
   * Records a masking with a condition may select or not: those of runs
   * whose ids are not known, or were not counted under its condition. Its
   * dry run counts what its condition selects, and names no record, so a
   * count does not tell them apart from records copied in since.
   */
  unsure: Map<string, number>;
}

/** A run of a resource applied after a masking, which created records since its last run. */
interface RunAfterMasking {
  run: EnvRun;
  /**
   * Whether its records can be read by their ids: a frozen or a replay
   * resource keeps them in a mapping that names its last run's alone, so a
   * run before it, which a purge left in place, is read by none.
   */
  named: boolean;
}

/** The kinds whose runs name their records in a mapping that keeps the last run's alone. */
const MAPPED_KINDS: ReadonlySet<string> = new Set(['frozen', 'replay']);

/**
 * The runs of the resources applied after a masking that created since its
 * last run: of each, the runs not taken back that started once the
 * masking's last run had — a frozen resource's last alone, whose reload took
 * the loads before it —; none of a resource destroyed, nor of one applied
 * before it, whose records were there to mask.
 */
function runsAfterMasking(
  name: string,
  state: Pick<EnvState, 'resources'> | undefined,
  order: readonly string[],
): RunAfterMasking[] {
  const since = state?.resources[name]?.runs.at(-1)?.startedAt;
  const at = order.indexOf(name);
  if (state === undefined || since === undefined || at < 0) return [];
  const runs: RunAfterMasking[] = [];
  for (const following of order.slice(at + 1)) {
    const resource = state.resources[following];
    if (resource === undefined || resource.status === 'destroyed') continue;
    const live = resource.runs.filter((run) => run.takenBack !== true);
    for (const run of resource.kind === 'frozen' ? live.slice(-1) : live) {
      if (Date.parse(run.startedAt) < Date.parse(since)) continue;
      runs.push({ run, named: !MAPPED_KINDS.has(resource.kind) || run === live.at(-1) });
    }
  }
  return runs;
}

/** Add `n` to an object's count. */
function addTo(counts: Map<string, number>, object: string, n: number): void {
  counts.set(object, (counts.get(object) ?? 0) + n);
}

/**
 * What the resources applied after a masking created since its last run,
 * per object, read in their own runs (see {@link runsAfterMasking}). Theirs
 * where the masking has no condition; otherwise ones it may select or not,
 * until {@link createdAfterMaskingCounted} counts them under it by their ids.
 *
 * @param order - The resources of the file in the order apply runs them.
 * @param condition - The masking's own condition (`where`), if it has one.
 */
export function createdAfterMasking(
  name: string,
  state: Pick<EnvState, 'resources'> | undefined,
  order: readonly string[],
  condition: string | undefined,
): MaskCreatedAfter {
  const created = new Map<string, number>();
  for (const { run } of runsAfterMasking(name, state, order)) {
    for (const object of run.objects) {
      if (object.created > 0) addTo(created, object.objectApiName, object.created);
    }
  }
  return condition === undefined
    ? { theirs: created, unsure: new Map() }
    : { theirs: new Map(), unsure: created };
}

/** What counting the records created after a masking reads, beside the state. */
export interface MaskCreatedAfterReads {
  /**
   * The records a run created, per object, as `output` reads them back from
   * what the run keeps (`createdByRun`); or why they cannot be told.
   */
  createdBy(
    run: EnvRun,
  ): Promise<{ created: ReadonlyMap<string, readonly string[]> } | { refusal: string }>;
  /** The count a `SELECT COUNT()` of the org gives. */
  count(soql: string): Promise<number>;
}

/** A record by its first fifteen characters: the same record, whichever length its id was written in. */
function recordKey(id: string): string {
  return id.slice(0, 15);
}

/**
 * What the resources applied after a masking with a condition created since
 * its last run, told apart by their ids: of the records of its object their
 * runs name, those its condition selects in the org now, counted there by
 * id under it — theirs, and no drift —; and those of the runs whose records
 * cannot be read, or whose count the org refused, which it may select or
 * not. Records of another object are never under its condition: they stay
 * as {@link createdAfterMasking} says them. Without a condition, every
 * record they created is theirs, read in their runs, and nothing is asked.
 *
 * A count under the condition alone does not tell what a replay after the
 * masking created from a contact copied in since: the masking was said
 * drifted at every plan, and `--replace-drifted` masked again for nothing.
 * Counted by their ids, the records its runs name are told from the others.
 */
export async function createdAfterMaskingCounted(
  name: string,
  state: Pick<EnvState, 'resources'> | undefined,
  order: readonly string[],
  masking: { object: string; where: string } | undefined,
  reads: MaskCreatedAfterReads,
): Promise<MaskCreatedAfter> {
  if (masking === undefined) return createdAfterMasking(name, state, order, undefined);
  const own = (object: string) => object.toLowerCase() === masking.object.toLowerCase();
  const unsure = new Map<string, number>();
  const ids = new Map<string, string>();
  for (const { run, named } of runsAfterMasking(name, state, order)) {
    // A run whose files do not read is one whose records are not known.
    const read = named ? await reads.createdBy(run).catch(() => undefined) : undefined;
    const created = read !== undefined && 'created' in read ? read.created : undefined;
    for (const object of run.objects) {
      if (object.created <= 0 || (created !== undefined && own(object.objectApiName))) continue;
      addTo(unsure, object.objectApiName, object.created);
    }
    for (const [object, list] of created ?? []) {
      if (!own(object)) continue;
      for (const id of list) ids.set(recordKey(id), id);
    }
  }
  const theirs = new Map<string, number>();
  if (ids.size === 0) return { theirs, unsure };
  try {
    const object = assertSoqlIdentifier(masking.object);
    const where = assertSoqlWhere(masking.where);
    let selected = 0;
    for (const list of idLists([...ids.values()])) {
      selected += await reads.count(
        `SELECT COUNT() FROM ${object} WHERE (${where}) AND Id IN (${list})`,
      );
    }
    theirs.set(masking.object, selected);
  } catch {
    // Not counted: those records are among those it may select or not.
    addTo(unsure, masking.object, ids.size);
  }
  return { theirs, unsure };
}

/**
 * What the org holds of a masking applied, read by its dry run now: per
 * object, the records its condition selects against those its last run went
 * through. The same count is the same masking, kept; another is drift —
 * records copied in since, which hold their original values, or records
 * gone. A dry run that does not say leaves it unread.
 *
 * Of the records more than it masked, as many as the resources applied
 * after it in the same environment created since and its condition selects
 * (`createdAfter.theirs`, from {@link createdAfterMasking}, or counted by
 * their ids by {@link createdAfterMaskingCounted}) are theirs, and
 * no drift: a replay after a masking would otherwise put the masking in
 * drift at every plan, and `--replace-drifted` mask again for nothing. Those
 * a condition may select or not are never taken for theirs, which would
 * keep a masking over a record copied in since: the drift says them.
 */
export function maskHeldOf(
  kept: Pick<EnvResourceState, 'runs'>,
  answer: MaskDryRunAnswer,
  createdAfter: MaskCreatedAfter = { theirs: new Map(), unsure: new Map() },
): {
  objects: EnvPlanObject[];
  masked: number;
  nothingToMask?: number;
  theirs?: number;
  drift?: string;
  unread?: string;
} {
  const read = maskDryRead(answer);
  const last = kept.runs.at(-1);
  const done = new Map(
    (last?.objects ?? []).map((object) => [
      object.objectApiName,
      { masked: object.masked ?? 0, nothing: object.nothingToMask ?? 0 },
    ]),
  );
  if (read.refusals.length > 0) {
    return { objects: [], masked: 0, unread: read.refusals.join(' ') };
  }
  const drift: string[] = [];
  const objects: EnvPlanObject[] = [];
  let theirs = 0;
  for (const { object, count } of read.objects) {
    const now = count ?? 0;
    const { masked, nothing } = done.get(object) ?? { masked: 0, nothing: 0 };
    // A condition selects those that held nothing to mask as the others.
    const before = masked + nothing;
    const was = `${masked} masked${nothing > 0 ? ` and ${nothing} with nothing to mask` : ''}`;
    const created = Math.min(Math.max(0, now - before), createdAfter.theirs.get(object) ?? 0);
    theirs += created;
    // Held masked: those of its records still under its condition.
    objects.push({
      object,
      present: Math.min(now, masked),
      ...(now < before ? { gone: before - now } : {}),
    });
    if (now - created > before) {
      const since =
        created > 0 ? `, ${created} created since by the resources applied after it` : '';
      const unsure = createdAfter.unsure.get(object) ?? 0;
      const maybe =
        unsure > 0
          ? `, unless they are among the ${unsure} the resources applied after it created ` +
            'since, whose ids could not be counted under its condition'
          : '';
      drift.push(
        `${object} ${now} under its condition, ${was}${since}: ` +
          `${now - created - before} more, which hold their original values${maybe}`,
      );
    } else if (now < before) {
      drift.push(`${object} ${now} under its condition, ${was}: ${before - now} gone`);
    }
  }
  const nothingToMask = [...done.values()].reduce((sum, { nothing }) => sum + nothing, 0);
  return {
    objects,
    masked: [...done.values()].reduce((sum, { masked }) => sum + masked, 0),
    ...(nothingToMask > 0 ? { nothingToMask } : {}),
    ...(theirs > 0 ? { theirs } : {}),
    ...(drift.length > 0 ? { drift: drift.join('; ') } : {}),
  };
}

// ─── What the plan and the destroy say ───────────────────────────────────────

/** Where a plan says a mask resource's store is, and the org a restore would name. */
export interface MaskPlace {
  /** sf CLI alias of the org the environment is applied to. */
  alias: string;
  /** The resource's store, from the root; its place beside the state when not given. */
  store?: string;
}

/** The line that puts a snapshot's values back, as the script prints it. */
function restoreLine(place: MaskPlace, snapshot: string): string {
  return (
    `${commandOf('dataops')} anonymize --org ${place.alias} --restore ${snapshot} ` +
    `--store ${place.store !== undefined ? typedWord(place.store) : '<its store>'}`
  );
}

/** Where a resource's store is, as a plan names it. */
function storeWords(resource: string, place: MaskPlace): string {
  return place.store ?? `${maskStoreOf(resource)} beside the state`;
}

/**
 * What a plan says of a mask resource it runs, beside why: masking is
 * one-way; and, given its run, whether each run is verified once it ended.
 */
export function maskNotes(
  resource: string,
  place: MaskPlace,
  run?: Pick<EnvMaskRun, 'verify'>,
): string[] {
  const verified =
    run === undefined
      ? []
      : run.verify === true
        ? [
            'each run is verified once it ended: the records it masked are read again by Id ' +
              'against its snapshot, as Verify does, and a value left, or a record not read, ' +
              'makes it partial (exit 3); the apply answers its attestation, which holds no ' +
              'value and no record Id',
          ]
        : [
            'its runs are not verified: verify: true reads the records each run masked again ' +
              'by Id against its snapshot once it ended, and makes the run partial on a value ' +
              'left',
          ];
  return [
    'masking is one-way: each run first takes a snapshot of the values it writes over, kept ' +
      `on this machine in ${storeWords(resource, place)}, and destroy never puts them back: it ` +
      'deletes the snapshots. Putting them back is your own act, before a destroy: ' +
      restoreLine(place, '<the snapshot its run names>'),
    ...verified,
  ];
}

/**
 * Whether a run took no snapshot, as the state says it. The script's answer
 * names the snapshot a run took, its failure's too: a run that answered,
 * ended, and named none took none, and wrote nothing — refused before its
 * first write, or with no record to mask. One that never answered, or that a
 * stop ended, may have left one in its store.
 */
function tookNoSnapshot(run: EnvRun): boolean {
  return (
    run.snapshotId === undefined &&
    run.summary !== undefined &&
    run.exitCode !== undefined &&
    !STOP_SIGNALS.some((signal) => stopExitCode(signal) === run.exitCode)
  );
}

/**
 * The first run of a resource not taken back that took a snapshot, or may
 * have: the one whose snapshot holds the values before any masking. A run
 * refused before its first write took none, and is never it.
 */
function firstRunOf(
  kept: Pick<EnvResourceState, 'runs'>,
): EnvResourceState['runs'][number] | undefined {
  return kept.runs.find((run) => run.takenBack !== true && !tookNoSnapshot(run));
}

/**
 * Of a resource none of whose runs took a snapshot, what its last came to:
 * the plan after a masking refused before its first write named "the
 * snapshot run 1 took", which nobody took.
 */
function noSnapshotWords(kept: Pick<EnvResourceState, 'runs'>): string | undefined {
  const runs = kept.runs.filter((run) => run.takenBack !== true);
  const last = runs.at(-1);
  if (last === undefined || !runs.every(tookNoSnapshot)) return undefined;
  return (
    `run ${last.n} ` +
    (last.exitCode === DONE_EXIT
      ? 'found no record to mask'
      : 'was refused before its first write') +
    ', and took no snapshot'
  );
}

/** The snapshot the first run of a resource took, as a plan names it. */
function firstSnapshotOf(kept: Pick<EnvResourceState, 'runs'>): string {
  const first = firstRunOf(kept);
  return first?.snapshotId !== undefined
    ? `snapshot ${first.snapshotId}, run ${first.n}'s`
    : first !== undefined
      ? `the snapshot run ${first.n} took`
      : 'the snapshot its first run took';
}

/**
 * What a replace of a mask resource keeps, said after why: it masks again,
 * over what it masked, and takes nothing back first. One none of whose runs
 * masked a record masks for the first time, and no snapshot is named.
 */
export function maskReplaceWords(kept: Pick<EnvResourceState, 'runs'>): string {
  const none = noSnapshotWords(kept);
  if (none !== undefined) {
    return `it masks what its condition selects, which no run of it masked: ${none}`;
  }
  return (
    'it masks again what its condition selects, the records it masked before a second time, ' +
    'and gives nothing back first: the values they held before any masking stay only in ' +
    `${firstSnapshotOf(kept)}, which destroy deletes`
  );
}

/** Why a mask resource is replaced, from its last run's status: what each leaves. */
export const MASK_STATUS_WHY: Readonly<Partial<Record<EnvResourceState['status'], string>>> = {
  applying: 'its last masking was stopped part way',
  partial:
    'its last masking left values as they were: records the org refused, fields it does not ' +
    'show this user, or values its verification found left',
  failed: 'its last masking failed',
  destroying: 'a deletion of its snapshots was stopped part way',
};

/**
 * Why a mask resource kept as applied is: the same rules, the same records,
 * beside those the resources applied after it created since.
 */
export function maskKeptWhy(masked: number, theirs = 0, nothingToMask = 0): string {
  return (
    `applied, and its condition selects the ${masked} record(s) it masked` +
    `${nothingToMask > 0 ? ` and the ${nothingToMask} with nothing to mask` : ''}, with the same ` +
    `rules${theirs > 0 ? `, beside ${theirs} the resources applied after it created since` : ''}: ` +
    'masked again they would only be masked twice'
  );
}

/** Why a mask resource whose records moved since is drifted, and how to mask them again. */
export function maskDriftWhy(resource: string, drift: string): string {
  return (
    `its condition selects other records than it masked: ${drift}. Left as they are: ` +
    `--replace ${resource} or --replace-drifted masks them all again`
  );
}

/**
 * Why a mask resource that leaves the file, or the org's environment, is
 * deleted, and what of it stays: its records, masked. The line that puts
 * back the values they held before any masking, the person's own act, is
 * given while the snapshot that holds them is still there. `lead` says why
 * in place of the verb's words: a kind the file now gives it.
 */
export function maskDeleteWhy(
  verb: 'apply' | 'destroy',
  resource: string,
  kept: Pick<EnvResourceState, 'runs'>,
  place: MaskPlace,
  lead?: string,
): string {
  const first = firstRunOf(kept)?.snapshotId;
  const none = noSnapshotWords(kept);
  if (none !== undefined) {
    return (
      `${lead ?? (verb === 'destroy' ? 'deleted by destroy' : 'in the state, gone from the file')}: ` +
      `no run of it masked a record (${none}), and its store, ${storeWords(resource, place)}, ` +
      'is deleted from this machine'
    );
  }
  return (
    `${lead ?? (verb === 'destroy' ? 'deleted by destroy, which never unmasks' : 'in the state, gone from the file')}: ` +
    `its records stay masked, and its store, ${storeWords(resource, place)}, is deleted from ` +
    'this machine with its snapshots, the only copy of the values they held. ' +
    (first !== undefined
      ? `To put back those they held before any masking, before this ${verb}, as your own ` +
        `act: ${restoreLine(place, first)}`
      : `Its snapshots are listed in its store: ${restoreLine(place, '<snapshot>')} puts one ` +
        `back, before this ${verb}, as your own act`)
  );
}

// ─── Its store, deleted ──────────────────────────────────────────────────────

/** What deleting a mask resource's store came to. */
export interface MaskStoreForgotten {
  /** The snapshots it held, deleted with it. */
  snapshots: string[];
}

/**
 * Delete a mask resource's DataOps store whole: its snapshots, the only
 * place the values it masked were kept, the template its rules were saved
 * as, the audit trail of its runs. Whole, not snapshot by snapshot: a run
 * stopped as it read its snapshot leaves record files no listing names,
 * holding values in clear. Gone already, it was deleted before.
 *
 * @throws When the folder is still there once deleted.
 */
export async function forgetMaskStore(dir: string): Promise<MaskStoreForgotten> {
  if (!existsSync(dir)) return { snapshots: [] };
  // Its metadata keys, `backup:<id>`; a key of an object's records is
  // `backup:<id>:<object>`.
  const snapshots = existsSync(join(dir, SNAPSHOTS_FILE))
    ? fileConfigStore(join(dir, SNAPSHOTS_FILE))
        .getKeysByPrefix('backup:')
        .map((key) => key.slice('backup:'.length))
        .filter((id) => !id.includes(':'))
    : [];
  await rm(dir, { recursive: true, force: true });
  if (existsSync(dir)) {
    throw new Error(`${dir} is still there: delete it, it holds the values a masking wrote over`);
  }
  return { snapshots: [...new Set(snapshots)].sort() };
}

/** The snapshots a deleted store held, as a line names them, or nothing when it held none. */
function snapshotsWords(forgotten: MaskStoreForgotten): string | undefined {
  const { snapshots } = forgotten;
  return snapshots.length > 0
    ? `snapshot${snapshots.length === 1 ? '' : 's'} ${snapshots.join(', ')}`
    : undefined;
}

/**
 * What a destroy says once a mask resource's store is gone, the restore line
 * no longer one. Of a resource none of whose runs masked a record, it says
 * so, as its plan did (`maskDeleteWhy`): "its records stay masked … and no
 * snapshot, the only copy of the values they held" was said of a resource
 * whose one run found nothing to mask. A store that held no snapshot any
 * more, under runs that masked, is said as such.
 *
 * @param kept - The resource as the state kept it before its store went: its
 *   runs say whether any masked. Without it, the store's snapshots alone say.
 */
export function maskForgottenLine(
  resource: string,
  forgotten: MaskStoreForgotten,
  kept?: Pick<EnvResourceState, 'runs'>,
): string {
  const none = kept !== undefined ? noSnapshotWords(kept) : undefined;
  if (none !== undefined) {
    return (
      `${resource}: no run of it masked a record (${none}), and its store is deleted from ` +
      'this machine'
    );
  }
  const held = snapshotsWords(forgotten);
  if (held === undefined && kept !== undefined) {
    return (
      `${resource}: its records stay masked — destroy never unmasks —, and its store, which ` +
      'held no snapshot any more, deleted from this machine'
    );
  }
  return (
    `${resource}: its records stay masked — destroy never unmasks —, and ${held === undefined ? 'no snapshot' : `its ${held}`}, ` +
    'the only copy of the values they held, deleted from this machine with its store'
  );
}

/**
 * Why a destroy's step of a mask resource ended as it did, said of the
 * resource: whether its records stay masked, and what of its store went.
 */
export function maskForgottenReason(
  forgotten: MaskStoreForgotten,
  kept: Pick<EnvResourceState, 'runs'>,
): string {
  if (noSnapshotWords(kept) !== undefined) return 'no run of it masked a record: its store deleted';
  return `left masked, as destroy leaves a masking; ${snapshotsWords(forgotten) ?? 'its store'} deleted`;
}
