import type {
  ForgeExecutionResult,
  ForgeGap,
  ForgeRehearsal,
  ForgeRehearsalNotJudgedReason,
  ForgeRehearsalProgress,
} from '@sandforge/shared';
import type { RecordTypeAvailability } from '../../../core/metadata/recordTypeAvailability.js';
import {
  partsOfRecordTypeName,
  type RecordTypeNameParts,
} from '../../../core/metadata/recordTypeNames.js';
import type { SoqlQuery } from '../../../core/common/platformRecords.js';
import { StandardAmounts } from '../../../core/common/standardPriceAmounts.js';
import { VALIDATION_RULE_REFUSAL } from '../../../core/common/refusedFields.js';
import {
  contactPointFieldInfos,
  unreachableFieldsOf,
  type DescribedContactPoint,
} from '../stages/ContactPointNeutralizer.js';
import { holdsSomethingUnreachable, requiredFieldsOf } from '../stages/contactPointForms.js';
import type { RefusalReads } from '../stages/refusalReads.js';
import { RefusingRules } from '../stages/refusingRules.js';
import { RequiredLists } from '../stages/requiredLists.js';
import { recordTypesNamed, withSameDeveloperName } from '../stages/SimulationGaps.js';
import {
  NO_KEY_PREFIX,
  RehearsalWriter,
  type RehearsedRow,
  type RehearsedUpdate,
} from './RehearsalWriter.js';
import {
  ancestorsOf,
  familyOf,
  familyWithLinks,
  sampleOf,
  sampleOfUpdates,
  withTheirParents,
  type LinkedTo,
  type RowFamily,
} from './rehearsalSample.js';
import {
  COLLECTIONS_PER_CALL,
  compositeBody,
  contactReadsOf,
  contactsNamedIn,
  planCalls,
  readCompositeAnswer,
  updateVerdictsOf,
  updatesRoomOf,
  verdictsOf,
  type CollectionAnswer,
  type CompositeRequestBody,
  type PlannedCall,
  type PlannedUpdate,
  type RowVerdict,
} from './compositeCalls.js';
import {
  foundByTheirKey,
  leaveTheListPriceOfLinkedPrices,
  takeTheStandardPrices,
} from './heldByAKey.js';
import { leftToThePlatform } from './leftToThePlatform.js';
import {
  RESTRICTED_PICKLIST_REFUSAL,
  contactPointsOf,
  linkOfRefused,
  rehearsalGaps,
  rulesOfRefusal,
  type ContactPointsOfTheRun,
  type RefusedRow,
  type TargetPicklist,
  type TargetPicklists,
  type TargetValidationRule,
} from './rehearsalGaps.js';

/** What a rehearsal is about to cost, put to the user before its first call. */
export interface RehearsalPlan {
  /** Rows the run would create. */
  rows: number;
  /**
   * Rows the rehearsal sends: the sample, the records its rows name, and the
   * records the updates it sends are of, or name.
   */
  sampled: number;
  /**
   * Per object, the updates the rehearsal sends of those the run makes after
   * its inserts, the most first: the target's automation runs on them too.
   */
  updates: Array<{ objectApiName: string; updates: number }>;
  /** Composite calls planned. */
  calls: number;
  /**
   * The most it sends: a call that stops at a refused row leaves the rows of
   * its later requests for another call.
   */
  maxCalls: number;
  /** Per object, the rows sent, the most first. */
  objects: Array<{ objectApiName: string; rows: number }>;
}

/** What a rehearsal needs: how to prepare the rows, ask the user, and reach the target. */
export interface RehearsalDeps {
  /**
   * Run the clone as the real run would, with `writer` in place of the
   * target's writers: every row it would create ends up in `writer.rows`, and
   * nothing reaches the target. Resolves with what the run says of the rows it
   * leaves to the platform, and what it links each row to, when it says it.
   */
  prepare: (
    writer: RehearsalWriter,
  ) => Promise<Pick<ForgeExecutionResult, 'writtenByThePlatform' | 'idRemapTable'> | undefined>;
  /** The target's key prefix of an object, from the describe the run holds. */
  keyPrefixOf: (objectApiName: string) => Promise<string | null>;
  /**
   * The id of the user the run writes to the target as: the owner the
   * platform gives an opportunity sent without one, whose member and splits
   * it writes with the opportunity (`RehearsalWriter.guardQueries`).
   * Optional: without it, the team of an opportunity the run creates under
   * that user is held back, as when the target does not say.
   */
  runningUser?: () => Promise<string | undefined>;
  /**
   * Whether the target follows the records of an object in a feed, where it
   * adds posts of its own that the run links and does not send. Optional:
   * without it, or when the target does not say, it is taken to.
   */
  followsFeed?: (objectApiName: string) => Promise<boolean | undefined>;
  /** Send one composite request to the target, and resolve with its answer. */
  composite: (body: CompositeRequestBody) => Promise<unknown>;
  /** The target's REST API path, `/services/data/vXX.X`. */
  apiPath: string;
  /** The headers of a Forge write, sent with every Collections request. */
  writeHeaders: Readonly<Record<string, string>>;
  /** The target's record types, by the first 15 characters of their id, to their DeveloperName. */
  recordTypeNames?: ReadonlyMap<string, string>;
  /**
   * The target's record types of an object, from the describe the run holds:
   * what a refusal of a package's record type says of the target's others
   * that carry its DeveloperName (`withSameDeveloperName`). Asked only of an
   * object such a refusal names. Optional: without it, the gap says none.
   */
  targetRecordTypes?: (
    objectApiName: string,
  ) => Promise<readonly RecordTypeAvailability[] | undefined>;
  /**
   * The target's fields of an object, from the describe the run holds: what
   * says why a restricted picklist refused a value — the field does not hold
   * it, or the record type does not select it —, whether the field is one the
   * target requires, and whether a record a rule refused for an address goes
   * in without it. Optional: without it, the refusal says none of these.
   */
  targetFields?: (
    objectApiName: string,
  ) => Promise<
    ReadonlyArray<DescribedContactPoint & { picklistValues?: string[]; controllerName?: string }>
  >;
  /**
   * What a record type of the target takes of an object's lists: the value the
   * run writes in a field the target requires, in place of one it refused.
   * Optional: without it, the first of the field's own list.
   */
  recordTypePicklists?: RefusalReads['recordTypePicklists'];
  /**
   * Ask the target: the price it holds of a product in a price book, or the
   * selling model of the same terms, which it refuses another of without
   * naming it, and which the run links to; and whether it holds an address or
   * a number a refusal is on, which the run then sends no more. Optional:
   * without it, the first is said refused, the second sent again.
   */
  queryTarget?: SoqlQuery;
  /**
   * The target's active validation rules of the objects named: what tells the
   * rule a validation refusal is of, so that a rule the run's mute lifts is
   * said lifted — a rehearsal takes no mute, and the run under one writes the
   * row whole. Asked only of the objects a rule refused. Optional: without
   * it, the refusal names no rule.
   */
  validationRules?: (objectApiNames: readonly string[]) => Promise<readonly TargetValidationRule[]>;
  /**
   * Whether the run writes values of its own (`writesValuesOfItsOwn`): a
   * duplicate rule's refusal that names a record is then linked only if the
   * rule matched the row on values written as read, which its gap says.
   * Absent, the run writes every value as read.
   */
  writesItsOwn?: boolean;
  /**
   * Whether the run writes emails and phone numbers as read
   * (`ForgeConfig.keepContactPoints`): refused, one goes in no other form,
   * and the row goes without the field at once. Absent, the run writes them
   * unreachable.
   */
  keepsContactPoints?: boolean;
  /**
   * Put the plan to the user before the first call. What it throws stops the
   * rehearsal there, with nothing sent to the target.
   */
  confirm: (plan: RehearsalPlan) => Promise<void>;
  /** Told how far the rehearsal has got. */
  onProgress?: (progress: ForgeRehearsalProgress) => void;
  /**
   * Stops the rehearsal before its next call once aborted: each call is
   * rolled back whole, so stopping between two leaves nothing in the target.
   */
  signal?: AbortSignal;
}

/**
 * `gaps`, each of a package's record type saying the target's other record
 * types that carry its DeveloperName (`withSameDeveloperName`), as a
 * simulation's gaps say them: each object such a gap names described once.
 * A bare name names one of those, as the run reads it, and a decision kept
 * under it before namespaces is not the gap's. Said by none, a rehearsal's
 * gap of a package's Retail, the target's own Retail refusing nothing, read
 * a decision on the bare name as its own, which the run applies to the
 * org's own rows alone. An object the target will not describe says none.
 */
async function withTheirRecordTypesNamed(
  gaps: ForgeGap[],
  deps: Pick<RehearsalDeps, 'targetRecordTypes'>,
): Promise<ForgeGap[]> {
  const read = deps.targetRecordTypes;
  if (!read) return gaps;
  const objects = new Set(
    gaps.flatMap((gap) =>
      gap.recordType !== undefined && partsOfRecordTypeName(gap.recordType).namespacePrefix
        ? [gap.objectApiName]
        : [],
    ),
  );
  if (objects.size === 0) return gaps;
  const typesOf = new Map<string, readonly RecordTypeNameParts[] | undefined>();
  for (const object of objects) {
    const types = await read(object).catch(() => undefined);
    typesOf.set(object, types ? recordTypesNamed(types) : undefined);
  }
  return gaps.map((gap) => withSameDeveloperName(gap, typesOf.get(gap.objectApiName)));
}

/**
 * The target's active validation rules of the objects whose rows a rule
 * refused, asked once; none when nothing a rule refused, or the target would
 * not say.
 */
async function rulesRefusing(
  refused: readonly RefusedRow[],
  deps: Pick<RehearsalDeps, 'validationRules'>,
): Promise<readonly TargetValidationRule[]> {
  const objects = [
    ...new Set(
      refused
        .filter(({ errors }) => errors.some((e) => e.statusCode === VALIDATION_RULE_REFUSAL))
        .map(({ row }) => row.objectApiName),
    ),
  ];
  if (objects.length === 0 || !deps.validationRules) return [];
  try {
    return await deps.validationRules(objects);
  } catch {
    return [];
  }
}

/**
 * The target's restricted picklists the rows refused for one name, as its
 * describe says them, each object described once. An object it will not
 * describe is left out: its refusals say no reason.
 */
async function picklistsRefused(
  refused: readonly RefusedRow[],
  deps: Pick<RehearsalDeps, 'targetFields' | 'recordTypePicklists'>,
): Promise<TargetPicklists> {
  const named = new Map<string, Set<string>>();
  const rowsOf = new Map<string, Array<Readonly<Record<string, unknown>>>>();
  const lists = new RequiredLists(deps);
  for (const { row, errors, onUpdate } of refused) {
    if (onUpdate) continue;
    for (const error of errors) {
      const field = error.fields[0];
      if (error.statusCode !== RESTRICTED_PICKLIST_REFUSAL || field === undefined) continue;
      named.set(row.objectApiName, (named.get(row.objectApiName) ?? new Set()).add(field));
      rowsOf.set(row.objectApiName, [...(rowsOf.get(row.objectApiName) ?? []), row.fields]);
    }
  }
  const picklists = new Map<string, Map<string, TargetPicklist>>();
  const describe = deps.targetFields;
  if (!describe) return picklists;
  for (const [objectApiName, fields] of named) {
    let described: Awaited<ReturnType<typeof describe>>;
    try {
      described = await describe(objectApiName);
    } catch {
      continue;
    }
    const ofObject = new Map<string, TargetPicklist>();
    const required = requiredFieldsOf(described);
    if ([...fields].some((name) => required.has(name.toLowerCase()))) {
      await lists.readFor(objectApiName, rowsOf.get(objectApiName) ?? [], described);
    }
    for (const field of described) {
      const { name } = field;
      if (!fields.has(name) || !field.picklistValues) continue;
      ofObject.set(name, {
        values: field.picklistValues,
        ...(field.controllerName ? { controllerName: field.controllerName } : {}),
        ...(required.has(name.toLowerCase())
          ? { insteadIn: (row) => lists.firstFor(objectApiName, row, name, row[name])?.value }
          : {}),
      });
    }
    picklists.set(objectApiName, ofObject);
  }
  return picklists;
}

/**
 * The fields for an address or a number of the objects whose rows one of
 * `rules` refused, or a rule refused on a field that holds one no one is
 * reached at, as the target's describe says them, each object described once.
 * One it will not describe is left out. Null, and none described, for a run
 * that keeps them as read.
 */
async function contactPointsRefused(
  refused: readonly RefusedRow[],
  rules: readonly TargetValidationRule[],
  deps: Pick<RehearsalDeps, 'targetFields' | 'keepsContactPoints'>,
): Promise<ContactPointsOfTheRun> {
  if (deps.keepsContactPoints) return null;
  const describe = deps.targetFields;
  const ruled = new Set(
    rules
      .filter(({ reads }) => reads !== undefined)
      .map((rule) => rule.objectApiName.toLowerCase()),
  );
  for (const { row, errors, onUpdate } of refused) {
    if (onUpdate) continue;
    const onOne = errors.some(
      ({ statusCode, fields }) =>
        statusCode === VALIDATION_RULE_REFUSAL &&
        fields.some((field) => holdsSomethingUnreachable(row.fields[field])),
    );
    if (onOne) ruled.add(row.objectApiName.toLowerCase());
  }
  const objects = new Set(refused.map(({ row }) => row.objectApiName));
  const points = new Map<string, ReturnType<typeof unreachableFieldsOf>>();
  if (!describe) return points;
  for (const objectApiName of objects) {
    if (!ruled.has(objectApiName.toLowerCase())) continue;
    const described = await describe(objectApiName).catch(() => undefined);
    if (!described) continue;
    points.set(objectApiName, unreachableFieldsOf(contactPointFieldInfos(described), {}, true));
  }
  return points;
}

/**
 * `refused`, each row told of its refusals on an address or a number the
 * target already holds, in the words of none of `rules`: a duplicate check's
 * may be worded so, and the run, which asks the same, then sends the row no
 * more (`RefusingRules.heldFor`). A run that keeps its addresses and numbers
 * as read asks nothing, and goes without the field.
 */
async function onWhatTheTargetHolds(
  refused: readonly RefusedRow[],
  rules: readonly TargetValidationRule[],
  contactPoints: ContactPointsOfTheRun,
  deps: Pick<RehearsalDeps, 'queryTarget' | 'targetFields'>,
): Promise<readonly RefusedRow[]> {
  const { queryTarget: records, targetFields: describe } = deps;
  if (contactPoints === null || !records) return refused;
  const target = new RefusingRules({ records, ...(describe ? { describe } : {}) });
  const rows = refused.map(({ row, errors, onUpdate }) => ({
    objectApiName: row.objectApiName,
    payload: row.fields,
    fieldOf: contactPointsOf(row, contactPoints),
    details: errors.filter(
      (error) =>
        !onUpdate &&
        error.fields.length > 0 &&
        rulesOfRefusal(row.objectApiName, error, rules).length === 0,
    ),
  }));
  await target.load(rows);
  return refused.map((entry, i) => {
    const onHeld = rows[i].details.filter(
      (detail) => typeof target.heldFor(rows[i], detail) === 'object',
    );
    return onHeld.length > 0 ? { ...entry, onHeld } : entry;
  });
}

/**
 * A call the target committed: the update that ends each call to roll it back
 * did not fail. The records the call created stay in the target, and the
 * rehearsal stops there.
 */
export class RehearsalNotRolledBackError extends Error {
  /**
   * @param ids - The records the call created, as its answer named them.
   * @param objects - How many of them each object holds, by the key prefix
   *   of their ids, for a trail that keeps counts and never an id.
   */
  constructor(
    readonly ids: readonly string[],
    readonly objects: ReadonlyArray<{ objectApiName: string; created: number }> = [],
  ) {
    super(
      `A rehearsal call was not rolled back: the ${ids.length} record(s) it created stay in the ` +
        `target (${ids.join(', ')}). The rehearsal stopped there; delete them from the target.`,
    );
    this.name = 'RehearsalNotRolledBackError';
  }
}

/** A rehearsal stopped by its signal before a call: each call it sent was rolled back whole. */
export class RehearsalCancelledError extends Error {
  /** @param calls - The calls sent before it stopped. */
  constructor(readonly calls: number) {
    super(
      calls > 0
        ? `The rehearsal was cancelled after ${calls} call(s), each rolled back whole: nothing ` +
            'stays in the target.'
        : 'The rehearsal was cancelled before its first call. Nothing was sent to the target.',
    );
    this.name = 'RehearsalCancelledError';
  }
}

/** Per object, how many of `ids` it holds, by the key prefix each row of `rows` gives its object. */
function objectsOfIds(
  ids: readonly string[],
  rows: Iterable<RehearsedRow>,
): Array<{ objectApiName: string; created: number }> {
  const objectOf = new Map<string, string>();
  for (const row of rows) objectOf.set(row.placeholderId.slice(0, 3), row.objectApiName);
  const counts = new Map<string, number>();
  for (const id of ids) {
    const object = objectOf.get(id.slice(0, 3)) ?? id.slice(0, 3);
    counts.set(object, (counts.get(object) ?? 0) + 1);
  }
  return [...counts].map(([objectApiName, created]) => ({ objectApiName, created }));
}

/** Per object, how many of `items` it holds, the most first. */
function countsPerObject(
  items: ReadonlyArray<{ objectApiName: string }>,
): Array<{ objectApiName: string; count: number }> {
  const counts = new Map<string, number>();
  for (const { objectApiName } of items) {
    counts.set(objectApiName, (counts.get(objectApiName) ?? 0) + 1);
  }
  return [...counts]
    .map(([objectApiName, count]) => ({ objectApiName, count }))
    .sort((a, b) => b.count - a.count || a.objectApiName.localeCompare(b.objectApiName));
}

/**
 * What a row linked to `id` stands for: the record the target holds — or,
 * when `id` is a record the same call created before it, and rolled back,
 * the row that created it, whose value it collided with. Two rows of the run
 * holding one unique value meet so: the real run writes the first and links
 * the second to it.
 */
function linkOf(id: string, call: PlannedCall, answer: readonly CollectionAnswer[]): LinkedTo {
  const named = id.slice(0, 15);
  for (const [index, collection] of call.collections.entries()) {
    const own = answer[index];
    if (own?.kind !== 'rows') continue;
    for (const [position, outcome] of own.outcomes.entries()) {
      const seq = collection.seqs[position];
      if (outcome.success && outcome.id.slice(0, 15) === named && seq !== undefined) {
        return { seq };
      }
    }
  }
  return { id };
}

/** Whether a value names a record the platform writes itself with those of the run. */
function namesThePlatforms(
  fields: Readonly<Record<string, unknown>>,
  writer: Pick<RehearsalWriter, 'platformRecordOf'>,
): boolean {
  return Object.values(fields).some((value) => writer.platformRecordOf(value) !== undefined);
}

/**
 * The rows, by `seq`, that name a record the platform writes itself with one
 * of the run — a note of the copy of a quote line, a record that names the
 * task of an email —, and those that hang from them. No call knows the id of
 * that record: sent with its placeholder, the row would be refused for an id
 * no run sends.
 */
function namingThePlatforms(
  rows: readonly RehearsedRow[],
  family: Pick<RowFamily, 'parents'>,
  writer: Pick<RehearsalWriter, 'platformRecordOf'>,
): ReadonlySet<number> {
  const naming = new Set<number>();
  // A row names only rows created before it.
  for (const { seq, fields } of rows) {
    if (
      namesThePlatforms(fields, writer) ||
      family.parents.get(seq)?.some((parent) => naming.has(parent))
    ) {
      naming.add(seq);
    }
  }
  return naming;
}

/** An update a rehearsal can send, with the rows its call must create for it. */
interface SendableUpdate extends PlannedUpdate {
  /** The row of its record and every row its values name, by `seq`. */
  needs: number[];
}

/**
 * The update as a call sends it, with the rows it needs; undefined for one of
 * a record the target already held, which a rehearsal never writes: it
 * creates what it judges, and keeps none of it.
 */
function sendableOf(
  update: RehearsedUpdate,
  rowOf: (value: unknown) => RehearsedRow | undefined,
  contactOf: (value: unknown) => RehearsedRow | undefined,
): SendableUpdate | undefined {
  const row = rowOf(update.recordId);
  if (!row) return undefined;
  const needs = new Set([row.seq]);
  const contacts = new Set<number>();
  for (const value of Object.values(update.fields)) {
    const named = rowOf(value);
    if (named) needs.add(named.seq);
    // The contact the platform writes with a person account is there once
    // the account is.
    const account = named ? undefined : contactOf(value);
    if (account) {
      needs.add(account.seq);
      contacts.add(account.seq);
    }
  }
  return {
    seq: update.seq,
    objectApiName: update.objectApiName,
    rowSeq: row.seq,
    fields: update.fields,
    needs: [...needs],
    ...(contacts.size > 0 ? { contacts: [...contacts] } : {}),
  };
}

/**
 * The updates of `pending` a call can carry: those whose rows it creates, in
 * order, as many as its subrequests leave room for beside the reads of the
 * contacts of person accounts its rows and those updates name.
 */
function updatesFor(
  call: PlannedCall,
  pending: readonly SendableUpdate[],
  family: Pick<RowFamily, 'personContactsNamed'>,
): SendableUpdate[] {
  const inCall = new Set(call.collections.flatMap((collection) => collection.seqs));
  const reads = new Set(contactsNamedIn(inCall, family));
  const carried: SendableUpdate[] = [];
  for (const update of pending) {
    if (!update.needs.every((seq) => inCall.has(seq))) continue;
    const more = (update.contacts ?? []).filter((account) => !reads.has(account));
    if (carried.length + 1 > updatesRoomOf(call.collections.length, reads.size + more.length)) {
      break;
    }
    for (const account of more) reads.add(account);
    carried.push(update);
  }
  return carried;
}

/**
 * A call for updates no call of the rows carried — their rows went in
 * different calls, or a call stopped before them: the rows the first of
 * `pending` needs, with the records they name, then the rows of the next
 * while one call holds them all. The updates whose rows no call can hold are
 * given back apart.
 */
function updateCallOf(
  pending: readonly SendableUpdate[],
  family: RowFamily,
): { call?: PlannedCall; beyond: SendableUpdate[] } {
  const oneCall = (updates: readonly SendableUpdate[]): PlannedCall | undefined => {
    const rows = withTheirParents(
      updates.flatMap((update) =>
        update.needs.flatMap((seq) => {
          const row = family.bySeq.get(seq);
          return row ? [row] : [];
        }),
      ),
      family,
    );
    const plan = planCalls(rows, family);
    const [call] = plan.calls;
    return plan.calls.length === 1 &&
      plan.beyond.length === 0 &&
      call &&
      updatesFor(call, updates, family).length === updates.length
      ? call
      : undefined;
  };
  const beyond: SendableUpdate[] = [];
  for (const [index, first] of pending.entries()) {
    let carried = [first];
    let call = oneCall(carried);
    if (!call) {
      beyond.push(first);
      continue;
    }
    for (const next of pending.slice(index + 1)) {
      const wider = oneCall([...carried, next]);
      if (!wider) continue;
      carried = [...carried, next];
      call = wider;
    }
    return { call, beyond };
  }
  return { beyond };
}

/**
 * The calls a rehearsal plans, every row and update passing: those of the
 * rows, each carrying the updates whose rows it creates, then those the
 * updates left over take.
 */
function plannedCallsOf(
  rowCalls: readonly PlannedCall[],
  updates: readonly SendableUpdate[],
  family: RowFamily,
): number {
  let pending = [...updates];
  /** Takes off `pending` the updates `call` carries; how many it did. */
  const carry = (call: PlannedCall): number => {
    const carried = new Set(updatesFor(call, pending, family));
    pending = pending.filter((update) => !carried.has(update));
    return carried.size;
  };
  for (const call of rowCalls) carry(call);
  let more = 0;
  while (pending.length > 0) {
    const { call, beyond } = updateCallOf(pending, family);
    const out = new Set(beyond);
    pending = pending.filter((update) => !out.has(update));
    if (!call || carry(call) === 0) break;
    more++;
  }
  return rowCalls.length + more;
}

/**
 * Rehearse a run: prepare its rows as the run would, pick a sample, put the
 * cost to the user, then create the sample in the target call by call, each
 * call rolled back whole, and read the platform's verdict on every row.
 *
 * A call stops at the first request that refuses a row; the rows of the
 * requests after it are sent again in the next call, with the records they
 * name — created again, rolled back again. A row whose parent was refused is
 * not judged: the refusal of its parent says nothing of its own.
 *
 * A row refused because the target holds it, by a refusal that names the
 * record (`DUPLICATE_VALUE … id: …`, in the running user's language), is
 * linked, as the run's writer links it: its children go in the next call
 * with that record as their parent, and are judged. Run on a Developer
 * Edition pair whose target held the root account's external id, the
 * rehearsal read that account as refused and judged none of the 38 records
 * under it, which the real run linked to the account and wrote.
 *
 * The updates the run makes after its inserts — a lookup a second pass fills
 * in, a status given back — go in the call that creates their record and the
 * records they name, after its inserts and before the step that rolls it
 * back, as the run makes them after its own; one whose rows no call of the
 * rows held together gets a call of its own. Counted and never sent, they
 * were the one write of a run no rehearsal judged: a rule that refuses an
 * order its activation, a flow that fails as a status comes back, met the
 * run alone.
 */
export async function rehearse(deps: RehearsalDeps): Promise<ForgeRehearsal> {
  const { followsFeed } = deps;
  const writer = new RehearsalWriter(
    deps.keyPrefixOf,
    deps.runningUser,
    followsFeed ? { followsFeed } : {},
  );
  const { writtenByThePlatform: counted = [], idRemapTable = {} } =
    (await deps.prepare(writer)) ?? {};
  const rows = writer.rows;
  const rowOf = (value: unknown): RehearsedRow | undefined => writer.rowOf(value);
  // The contact the platform writes with a person account the run creates:
  // never sent, what names it judged against the one its call reads back.
  const contactOf = (value: unknown): RehearsedRow | undefined => writer.personContactOf(value);
  const family = familyOf(rows, rowOf, contactOf);
  const rowOfSeq = (seq: number): RehearsedRow | undefined => family.bySeq.get(seq);
  const unnamed = namingThePlatforms(rows, family, writer);
  const sample = sampleOf(rows, unnamed);
  const updateSample = sampleOfUpdates(
    writer.updated.flatMap((update) => {
      const sendable = sendableOf(update, rowOf, contactOf);
      return sendable &&
        !sendable.needs.some((seq) => unnamed.has(seq)) &&
        !namesThePlatforms(update.fields, writer)
        ? [sendable]
        : [];
    }),
  );
  let updates = updateSample.updates;
  // The rows the updates sent are of, or name, are created to be updated.
  const toJudge = withTheirParents(
    [
      ...sample.rows,
      ...updates.flatMap((update) =>
        update.needs.flatMap((seq) => {
          const row = family.bySeq.get(seq);
          return row ? [row] : [];
        }),
      ),
    ],
    family,
  );
  const standsFor = (seq: number): number => sample.standsFor.get(seq) ?? 1;
  /** The target's key prefix of a row's object, as its placeholder carries it. */
  const keyPrefixOfSeq = (seq: number): string | null => {
    const prefix = family.bySeq.get(seq)?.placeholderId.slice(0, 3);
    return prefix === undefined || prefix === NO_KEY_PREFIX ? null : prefix;
  };

  const verdicts = new Map<number, RowVerdict>();
  const notJudged = new Map<number, ForgeRehearsalNotJudgedReason>();
  const updateVerdicts = new Map<number, RowVerdict>();
  // An update of a record the target held is never made: the run's writer
  // writes nothing to a record it links to.
  const updatesNotJudged = new Map<number, ForgeRehearsalNotJudgedReason>();
  /** By `seq`, what each row refused for a record the target holds stands for. */
  const linked = new Map<number, LinkedTo>();
  const standardAmounts = new StandardAmounts({
    query: deps.queryTarget,
    ...(deps.runningUser ? { runningUser: deps.runningUser } : {}),
  });
  /** The family as the calls still to come see it: a linked row is no row's parent. */
  let judging = family;
  for (const { seq } of toJudge) if (unnamed.has(seq)) notJudged.set(seq, 'platform_record');
  const initial = planCalls(
    toJudge.filter(({ seq }) => !unnamed.has(seq)),
    family,
  );
  for (const seq of initial.beyond) notJudged.set(seq, 'beyond_a_call');
  const plannedCalls = plannedCallsOf(initial.calls, updates, family);
  const maxCalls = plannedCalls * COLLECTIONS_PER_CALL;

  let calls = 0;
  if (plannedCalls > 0) {
    if (deps.signal?.aborted) throw new RehearsalCancelledError(0);
    deps.onProgress?.({ phase: 'confirming', calls: plannedCalls });
    await deps.confirm({
      rows: rows.length,
      sampled: toJudge.length,
      updates: countsPerObject(updates).map(({ objectApiName, count }) => ({
        objectApiName,
        updates: count,
      })),
      calls: plannedCalls,
      maxCalls,
      objects: countsPerObject(toJudge).map(({ objectApiName, count }) => ({
        objectApiName,
        rows: count,
      })),
    });
  }

  /** Whether a verdict holds back what hangs from its row: refused, and not linked. */
  const refusal = (seq: number): boolean => {
    const verdict = verdicts.get(seq);
    return verdict?.passed === false && verdict.linkedTo === undefined;
  };
  const refusedWithItsParents = (seq: number): boolean =>
    [seq, ...ancestorsOf(seq, judging)].some(refusal);
  /** Why an update can get no verdict: a row it needs was refused, or will get none. */
  const updateBlockedBy = (update: SendableUpdate): ForgeRehearsalNotJudgedReason | undefined => {
    if (linked.has(update.rowSeq)) return 'record_linked';
    for (const seq of update.needs) {
      if (refusedWithItsParents(seq)) return 'parent_refused';
      const reason = notJudged.get(seq);
      if (reason) return reason;
    }
    return undefined;
  };
  for (;;) {
    // Between two calls, each rolled back whole: stopping here leaves nothing.
    if (deps.signal?.aborted) throw new RehearsalCancelledError(calls);
    const judgeable = toJudge.filter((row) => {
      if (verdicts.has(row.seq) || notJudged.has(row.seq)) return false;
      if (!ancestorsOf(row.seq, judging).some(refusal)) return true;
      notJudged.set(row.seq, 'parent_refused');
      return false;
    });
    const updatesLeft = updates.filter((update) => {
      if (updateVerdicts.has(update.seq) || updatesNotJudged.has(update.seq)) return false;
      const blocked = updateBlockedBy(update);
      if (!blocked) return true;
      updatesNotJudged.set(update.seq, blocked);
      return false;
    });
    if (judgeable.length === 0 && updatesLeft.length === 0) break;
    if (calls >= maxCalls) {
      for (const row of judgeable) notJudged.set(row.seq, 'call_budget');
      for (const update of updatesLeft) updatesNotJudged.set(update.seq, 'call_budget');
      break;
    }
    let call: PlannedCall | undefined;
    if (judgeable.length > 0) {
      const plan = planCalls(judgeable, judging);
      for (const seq of plan.beyond) notJudged.set(seq, 'beyond_a_call');
      call = plan.calls[0];
    } else {
      const planned = updateCallOf(updatesLeft, judging);
      for (const update of planned.beyond) updatesNotJudged.set(update.seq, 'beyond_a_call');
      call = planned.call;
    }
    if (!call) continue;
    const carried = updatesFor(
      call,
      updatesLeft.filter((update) => !updatesNotJudged.has(update.seq)),
      judging,
    );
    calls++;
    deps.onProgress?.({ phase: 'rehearsing', call: calls, calls: Math.max(plannedCalls, calls) });
    const reads = contactReadsOf(call, judging, carried, linked);
    const body = compositeBody(
      call,
      family,
      rowOf,
      deps.apiPath,
      deps.writeHeaders,
      carried,
      linked,
      { of: contactOf, reads },
    );
    const answer = readCompositeAnswer(
      await deps.composite(body),
      call,
      carried.length,
      (seq) => family.bySeq.get(seq)?.objectApiName,
      reads,
    );
    if (answer.kind === 'not_rolled_back') {
      throw new RehearsalNotRolledBackError(answer.ids, objectsOfIds(answer.ids, rows));
    }
    // A row sent again as a parent takes the latest verdict: the one its
    // children were judged under.
    const newlyLinked = new Map<number, LinkedTo>();
    const answered = verdictsOf(call, answer.collections, keyPrefixOfSeq);
    const settled = deps.queryTarget
      ? await foundByTheirKey(answered, {
          rowOfSeq,
          rowNamed: rowOf,
          linked,
          query: deps.queryTarget,
          targetFields: deps.targetFields,
        })
      : answered;
    for (const [seq, verdict] of settled) {
      verdicts.set(seq, verdict);
      if (!verdict.passed && verdict.linkedTo !== undefined) {
        const own = rowOf(verdict.linkedTo);
        newlyLinked.set(
          seq,
          own ? { seq: own.seq } : linkOf(verdict.linkedTo, call, answer.collections),
        );
      }
    }
    for (const [seq, verdict] of updateVerdictsOf(carried, answer)) {
      updateVerdicts.set(seq, verdict);
    }
    if (newlyLinked.size > 0) {
      for (const [seq, to] of newlyLinked) linked.set(seq, to);
      judging = familyWithLinks(family, linked);
      leaveTheListPriceOfLinkedPrices(
        rows,
        (price) => {
          const row = rowOf(price);
          return row && newlyLinked.get(row.seq);
        },
        rowOfSeq,
      );
      await takeTheStandardPrices(
        toJudge.filter(({ seq }) => !verdicts.has(seq)),
        standardAmounts,
        { rowOfSeq, rowNamed: rowOf, linked, targetFields: deps.targetFields },
      );
      // An update that sets a lookup to a linked row sets it to what the row
      // stands for: the record named, which no call creates, or the row that
      // holds its value.
      updates = updates.map((update) => ({
        ...update,
        needs: update.needs.flatMap((seq) => {
          const to = linked.get(seq);
          if (to === undefined) return [seq];
          return 'seq' in to ? [to.seq] : [];
        }),
      }));
    }
  }

  const refused: RefusedRow[] = [];
  let passed = 0;
  let linkedRows = 0;
  let linkedIfMatched = 0;
  for (const row of toJudge) {
    const verdict = verdicts.get(row.seq);
    if (!verdict) continue;
    if (verdict.passed) {
      passed++;
      continue;
    }
    const link = linkOfRefused(verdict, deps.writesItsOwn === true);
    if (link === 'linked') linkedRows++;
    else if (link !== undefined) linkedIfMatched++;
    refused.push({
      row,
      errors: verdict.errors,
      standsFor: standsFor(row.seq),
      ...(link !== undefined ? { link } : {}),
    });
  }
  let updatesPassed = 0;
  /** The run's updates the judged ones stand for. */
  let updatesStoodFor = 0;
  for (const update of updates) {
    const verdict = updateVerdicts.get(update.seq);
    const row = family.bySeq.get(update.rowSeq);
    if (!verdict || !row) continue;
    const of = updateSample.standsFor.get(update.seq) ?? 1;
    updatesStoodFor += of;
    if (verdict.passed) {
      updatesPassed++;
      continue;
    }
    // Said of the record it updates, with what the update sets: a message
    // that quotes a value of either has it taken out.
    refused.push({
      row: { ...row, fields: { ...row.fields, ...update.fields } },
      errors: verdict.errors,
      standsFor: of,
      onUpdate: true,
    });
  }
  // What the platform writes nothing with after all: a row linked, or refused.
  const { writtenByThePlatform, notJudged: leftOut } = leftToThePlatform(
    counted,
    idRemapTable,
    (id) => writer.writtenWith(id),
    ({ seq: own }) => {
      const seq = verdicts.has(own) || notJudged.has(own) ? own : sample.standInOf(own);
      if (linked.has(seq)) return 'record_linked';
      return refusedWithItsParents(seq) ? 'parent_refused' : undefined;
    },
  );
  const unjudged = [
    ...[...notJudged].map(([seq, reason]) => ({
      objectApiName: rowOfSeq(seq)?.objectApiName ?? '',
      reason,
    })),
    ...leftOut,
  ];
  const why = new Map<string, number>();
  for (const { objectApiName, reason } of unjudged) {
    const key = `${objectApiName}|${reason}`;
    why.set(key, (why.get(key) ?? 0) + 1);
  }
  const rules = await rulesRefusing(refused, deps);
  const contactPoints = await contactPointsRefused(refused, rules, deps);
  return {
    gaps: await withTheirRecordTypesNamed(
      rehearsalGaps(
        await onWhatTheTargetHolds(refused, rules, contactPoints, deps),
        deps.recordTypeNames,
        await picklistsRefused(refused, deps),
        rules,
        contactPoints,
      ),
      deps,
    ),
    rows: rows.length,
    sampled: toJudge.length,
    judged: verdicts.size,
    passed,
    linked: linkedRows,
    linkedIfMatchedAsRead: linkedIfMatched,
    notJudged: unjudged.length,
    notJudgedWhy: [...why].map(([key, count]) => {
      const [objectApiName, reason] = key.split('|') as [string, ForgeRehearsalNotJudgedReason];
      return { objectApiName, rows: count, reason };
    }),
    updates: writer.updates,
    updatesJudged: updateVerdicts.size,
    updatesPassed,
    updatesNotRehearsed: writer.updates - updatesStoodFor,
    ...(writtenByThePlatform.length > 0 ? { writtenByThePlatform } : {}),
    calls,
    plannedCalls,
  };
}
