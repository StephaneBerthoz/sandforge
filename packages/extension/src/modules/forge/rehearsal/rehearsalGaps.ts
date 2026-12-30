import type {
  ForgeConfig,
  ForgeGap,
  ForgeGapDecisionKind,
  ForgeGapKind,
  ForgeGapSeverity,
} from '@sandforge/shared';
import {
  ALREADY_EXISTS_ERROR,
  DUPLICATE_RULE_ERROR,
  forgeGapId,
  mergeGaps,
} from '@sandforge/shared';
import {
  quotesADuplicate,
  type SaveErrorDetail,
} from '../../../core/common/existingRecordMatch.js';
import type { RehearsedRow } from './RehearsalWriter.js';
import { ROWS_SENT_ALONE } from '../../../core/common/rowsSentAlone.js';
import {
  formsInAMessage,
  INVALID_EMAIL_REFUSAL,
  VALIDATION_RULE_REFUSAL,
} from '../../../core/common/refusedFields.js';
import {
  holdsAnUnreachable,
  holdsSomethingUnreachable,
  nextFormOf,
  type UnreachableField,
} from '../stages/contactPointForms.js';
import { wordsOfARule } from '../stages/refusingRules.js';
import { fieldQuotedIn } from '../uniqueRefusal.js';

/** The code a save error carries when Salesforce gave none. */
const NO_STATUS_CODE = 'UNKNOWN_ERROR';

/** The code the target refuses a value of a restricted picklist with. */
export const RESTRICTED_PICKLIST_REFUSAL = 'INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST';

/**
 * Codes whose message repeats the row's value — the text too long, the
 * address, the number, the id — which a gap never carries: the code and the
 * field say it.
 */
const MESSAGE_REPEATS_THE_VALUE: ReadonlySet<string> = new Set([
  'STRING_TOO_LONG',
  INVALID_EMAIL_REFUSAL,
  'INVALID_TYPE_ON_FIELD_IN_RECORD',
  'NUMBER_OUTSIDE_VALID_RANGE',
  'MALFORMED_ID',
  'INVALID_ID_FIELD',
  'DUPLICATE_VALUE',
]);

/**
 * Codes the run's writer meets by writing the row again without the field
 * they name: a validation rule of the target, a restricted picklist, a lookup
 * filter and an email address it does not take (`core/common/refusedFields.ts`).
 * The row goes in, short of a value: a warning, not a row lost.
 */
const WRITTEN_AGAIN_WITHOUT_THE_FIELD: ReadonlySet<string> = new Set([
  'FIELD_CUSTOM_VALIDATION_EXCEPTION',
  'INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST',
  'FIELD_FILTER_VALIDATION_EXCEPTION',
  INVALID_EMAIL_REFUSAL,
]);

/**
 * The kind a refusal of a field is, when the simulation and the metadata read
 * report the same thing: its gap then takes that kind's id, and merges with
 * theirs into one line, where the decisions of that kind apply. A refusal
 * that names no field, or whose code says nothing a read before the write
 * could, stays a `rehearsal_refusal`.
 */
const KIND_OF_CODE: ReadonlyMap<
  string,
  { kind: ForgeGapKind; severity: ForgeGapSeverity; decisions: ForgeGapDecisionKind[] }
> = new Map([
  [
    'REQUIRED_FIELD_MISSING',
    {
      kind: 'required_field_missing',
      severity: 'blocking',
      decisions: ['set_default', 'exclude_object'],
    },
  ],
  [
    'INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST',
    {
      kind: 'picklist_value_refused',
      severity: 'warning',
      decisions: ['map_value', 'leave_empty', 'ignore'],
    },
  ],
  [
    'STRING_TOO_LONG',
    {
      kind: 'value_too_long',
      severity: 'blocking',
      decisions: ['truncate', 'leave_empty', 'exclude_object'],
    },
  ],
  [
    'NUMBER_OUTSIDE_VALID_RANGE',
    {
      kind: 'number_out_of_range',
      severity: 'blocking',
      decisions: ['leave_empty', 'exclude_object'],
    },
  ],
  [
    // The run's writer links a row a unique value refuses to the record the
    // refusal names (`existingRecordMatch.ts`) when it wrote the value as
    // read; one it wrote itself — anonymized, cut, drawn — links no row, and
    // each is refused with what hangs from it. The rehearsal sees the row as
    // sent and cannot tell: a warning, as the simulation's gap of a value
    // written as read, whose gap of a value the run writes wins on merge
    // (`mergeGaps`).
    'DUPLICATE_VALUE',
    {
      kind: 'unique_value_collision',
      severity: 'warning',
      decisions: ['leave_empty', 'exclude_object', 'ignore'],
    },
  ],
  [
    'FIELD_FILTER_VALIDATION_EXCEPTION',
    { kind: 'lookup_filter', severity: 'warning', decisions: ['leave_empty', 'ignore'] },
  ],
]);

/**
 * An active validation rule of the target, as the read of its metadata gives
 * it: what tells the rule a refusal is of, its message being the one the
 * refusal carries.
 */
export interface TargetValidationRule {
  objectApiName: string;
  /** Its name, after its package's namespace for a packaged one. */
  name: string;
  /** The error message it shows, which its refusal carries. */
  message: string;
  /** The field it shows its error on; none for the top of the page. */
  field?: string;
  /** The fields its formula reads, or those of them the run writes unreachable; absent when not read. */
  reads?: readonly string[];
}

/**
 * The validation rules the read of the target's metadata listed among its
 * gaps (`TargetGapReader`), as a rehearsal tells its refusals' rules by them.
 */
export function validationRulesOf(gaps: readonly ForgeGap[]): TargetValidationRule[] {
  return gaps.flatMap((gap) => {
    const name = gap.detail?.['rule'];
    const message = gap.detail?.['message'];
    if (gap.kind !== 'validation_rule' || typeof name !== 'string' || typeof message !== 'string') {
      return [];
    }
    return [
      {
        objectApiName: gap.objectApiName,
        name,
        message,
        ...(gap.field !== undefined ? { field: gap.field } : {}),
        ...(gap.detail?.['readsUnreachable'] !== undefined ? { reads: readsOf(gap) } : {}),
      },
    ];
  });
}

/** The fields a gap's detail says its rule reads that the run writes unreachable. */
function readsOf(gap: ForgeGap): string[] {
  const value = gap.detail?.['readsUnreachable'];
  return Array.isArray(value) ? value : [];
}

/**
 * The rules of the target a validation refusal may be of: those of the row's
 * object whose message is the refusal's, compared as the run compares them,
 * and whose field, when both name one, is the refusal's.
 */
export function rulesOfRefusal(
  objectApiName: string,
  error: SaveErrorDetail,
  rules: readonly TargetValidationRule[],
): TargetValidationRule[] {
  const words = wordsOfARule(error.message);
  if (error.statusCode !== VALIDATION_RULE_REFUSAL || words === '') return [];
  const field = error.fields[0]?.toLowerCase();
  return rules.filter(
    (rule) =>
      rule.objectApiName.toLowerCase() === objectApiName.toLowerCase() &&
      wordsOfARule(rule.message) === words &&
      (rule.field === undefined || field === undefined || rule.field.toLowerCase() === field),
  );
}

/**
 * The target's fields for an address or a number, by object then by the name a
 * row holds each under, as its describe says them: how long each is, and
 * whether a new record needs it.
 */
export type TargetContactPoints = ReadonlyMap<
  string,
  (field: string) => UnreachableField | undefined
>;

/**
 * What a run has to try for an address or a number refused: null for one that
 * keeps them as read, which writes them in no other form, whoever made them
 * unreachable.
 */
export type ContactPointsOfTheRun = TargetContactPoints | null;

/**
 * What the target says of each field of a row, for an address or a number: of
 * an object it did not describe, the value says what it is.
 */
export function contactPointsOf(
  row: RehearsedRow,
  contactPoints: TargetContactPoints,
): (field: string) => UnreachableField | undefined {
  return (
    contactPoints.get(row.objectApiName) ??
    ((field) => ({
      kind: holdsAnUnreachable('email', row.fields[field]) ? 'email' : 'phone',
    }))
  );
}

/**
 * Whether the run writes a row again without the field a refusal names. Not
 * when the refusal is taken for a duplicate check's, its words quoting one, as
 * a trigger relays it under a rule's code, or the target holding the value it
 * is on: without the field, or with another form of it, the row would go past
 * that check, and the run leaves it out (`refusedFields`, `goesAgainWith`).
 */
function goesWithoutTheField({ onHeld }: RefusedRow, error: SaveErrorDetail): boolean {
  return (
    WRITTEN_AGAIN_WITHOUT_THE_FIELD.has(error.statusCode) &&
    error.fields.length > 0 &&
    !quotesADuplicate(error.message) &&
    onHeld?.includes(error) !== true
  );
}

/**
 * Whether the run writes a row again with another form of the field a rule
 * refused it on, before it goes without the field: the field holds an address
 * or a number the run made unreachable, one of whose forms is left
 * (`contactPointForms.nextForms`).
 */
function goesInAnotherForm(
  row: RehearsedRow,
  error: SaveErrorDetail,
  field: string,
  contactPoints: ContactPointsOfTheRun,
): boolean {
  return (
    contactPoints !== null &&
    error.statusCode === VALIDATION_RULE_REFUSAL &&
    holdsSomethingUnreachable(row.fields[field]) &&
    nextFormOf(field, row.fields, contactPointsOf(row, contactPoints), new Map()) !== undefined
  );
}

/**
 * The fields a refusal that names none has the run write the row again for:
 * those its rule reads that the row holds an unreachable address or number in
 * (`refusingRules.ts`). None when no rule of the target says its words; nor
 * when the run has nothing to try, each of them already in the last of its
 * forms, as an address the source holds under `.test` is, and required by the
 * target; nor when its words quote a duplicate: the row stays out.
 */
function writtenAgainFor(
  row: RehearsedRow,
  error: SaveErrorDetail,
  rules: readonly TargetValidationRule[],
  contactPoints: ContactPointsOfTheRun,
): string[] {
  if (contactPoints === null || error.fields.length > 0 || quotesADuplicate(error.message)) {
    return [];
  }
  const reads = new Set(
    rules.flatMap((rule) => (rule.reads ?? []).map((field) => field.toLowerCase())),
  );
  const held = Object.keys(row.fields).filter(
    (field) => reads.has(field.toLowerCase()) && holdsSomethingUnreachable(row.fields[field]),
  );
  const fieldOf = contactPointsOf(row, contactPoints);
  const triedAgain = held.some(
    (field) =>
      nextFormOf(field, row.fields, fieldOf, new Map()) !== undefined ||
      fieldOf(field)?.required !== true,
  );
  return triedAgain ? held : [];
}

/** A count a gap's detail holds; 0 when it holds none. */
function numberIn(gap: ForgeGap, key: string): number {
  const value = gap.detail?.[key];
  return typeof value === 'number' ? value : 0;
}

/** The fields a gap's detail says its refusals named. */
function fieldsIn(gap: ForgeGap): string[] {
  const value = gap.detail?.['fields'];
  return Array.isArray(value) ? value : [];
}

/**
 * What the target's describe says of a picklist field: its active values,
 * and the field whose value decides which of them a record may hold.
 */
export interface TargetPicklist {
  values: readonly string[];
  controllerName?: string;
  /**
   * Set of a field the target requires of a record it creates: what a run
   * writes there in place of the value the target refused of a row
   * (`requiredLists.ts`), undefined when its record type takes no other.
   */
  insteadIn?: (fields: Readonly<Record<string, unknown>>) => string | undefined;
}

/** The target's picklist fields an object's refused rows name, by object then field. */
export type TargetPicklists = ReadonlyMap<string, ReadonlyMap<string, TargetPicklist>>;

/**
 * Why the target refused a value of a restricted picklist, where its describe
 * tells: `not-in-target` when the field holds no active value of it, as a
 * simulation says it; `record-type` when the field holds it and the row went
 * in with a record type, which then does not select it. Undefined where it
 * cannot tell: no describe of the field, a value the field holds on a row
 * with no record type named, or one a controlling field may refuse.
 *
 * A rehearsal's refusal carried no reason, and the list for the target's
 * admin said "add or activate the value" where the fix was selecting it for
 * the record type.
 */
function refusalReasonOf(
  picklist: TargetPicklist | undefined,
  value: string,
  recordType: string | undefined,
): 'not-in-target' | 'record-type' | undefined {
  if (!picklist) return undefined;
  const held = new Set(picklist.values);
  if (value.split(';').some((part) => !held.has(part))) return 'not-in-target';
  if (picklist.controllerName !== undefined) return undefined;
  return recordType !== undefined ? 'record-type' : undefined;
}

/** A row a rehearsal saw refused, with the errors it was refused with. */
export interface RefusedRow {
  /**
   * The row; for an update refused, the row of the record it updates, with
   * the values the update sets.
   */
  row: RehearsedRow;
  errors: readonly SaveErrorDetail[];
  /** How many of the run's rows, or of its updates, it stands for, itself included. */
  standsFor: number;
  /** Set when what was refused is an update the run makes after its inserts. */
  onUpdate?: true;
  /** Set when the run's writer links the row, or may: see {@link linkOfRefused}. */
  link?: LinkOfRefused;
  /**
   * Of `errors`, those on an address or a number the target already holds,
   * where the run looks for it: see `onWhatTheTargetHolds` in `rehearse.ts`.
   */
  onHeld?: readonly SaveErrorDetail[];
}

/**
 * How the run's writer takes a row the target refused for a record it holds:
 * `linked` to the record named, with what hangs from it under it; linked
 * only if the duplicate rule matched it on values written as read; or, its
 * record not named, sent again on its own to learn it, then linked on the
 * same condition — as many rows of an object as a run sends so.
 */
export type LinkOfRefused = 'linked' | 'if_matched_as_read' | 'sent_alone';

/**
 * How the run's writer takes a refused row, from its verdict; undefined when
 * it links it in no case. A duplicate rule's refusal is linked on a
 * condition in a run that writes values of its own, which the rows a
 * rehearsal sends do not tell apart, and when it names no record — what a
 * call of several records gets, a rehearsal's always —: the run then sends
 * the row again on its own (`refusedWithoutARecord`), and links it to the
 * one record the rule names there. Said refused, a blocking gap, it was a
 * row the real run linked.
 *
 * @param writesItsOwn - Whether the run writes values of its own: see `writesValuesOfItsOwn`.
 */
export function linkOfRefused(
  verdict: { errors: readonly SaveErrorDetail[]; linkedTo?: string; sentAgainAlone?: true },
  writesItsOwn: boolean,
): LinkOfRefused | undefined {
  if (verdict.sentAgainAlone) return 'sent_alone';
  if (verdict.linkedTo === undefined) return undefined;
  const ruled = verdict.errors.some((error) => error.statusCode === DUPLICATE_RULE_ERROR);
  return writesItsOwn && ruled ? 'if_matched_as_read' : 'linked';
}

/**
 * The platform's message, without any of the row's own values in it: a
 * message can quote what it refused. Left out for the codes whose message is
 * the value itself.
 */
function messageOf(row: RehearsedRow, error: SaveErrorDetail): string | undefined {
  if (MESSAGE_REPEATS_THE_VALUE.has(error.statusCode) || error.message === '') return undefined;
  const quoted = Object.values(row.fields)
    .flatMap((value) =>
      typeof value === 'string' && value.length >= 3 ? formsInAMessage(value) : [],
    )
    // The longest first: a short one inside it would leave the rest of it said.
    .sort((a, b) => b.length - a.length);
  let message = error.message;
  for (const value of quoted) message = message.split(value).join('…');
  return message;
}

/** The record type a row goes in with, by its DeveloperName, when the run's mapping names it. */
function recordTypeOf(
  row: RehearsedRow,
  recordTypeNames: ReadonlyMap<string, string>,
): string | undefined {
  const id = row.fields['RecordTypeId'];
  return typeof id === 'string' ? recordTypeNames.get(id.slice(0, 15)) : undefined;
}

/**
 * The gap of a row the target refused for a record it holds, naming it: a
 * warning whether or not the refusal names the field, since the run's writer
 * links the row to that record when the row went with the values read — not
 * when the refusal is on a value the run wrote itself, which names another
 * person's record (`refusedOnAValueWritten`, `ruleMatchedFields.ts`). A
 * unique value's refusal is the collision the simulation reports
 * (`unique_value_collision`), and the simulation's gap of a value the run
 * writes, which links no row, wins on merge (`mergeGaps`); the target's own
 * unique index on an external id named no field when a Developer Edition
 * target refused a root account so, and the rehearsal reported a blocking
 * refusal of a row the real run linked.
 *
 * A duplicate rule's refusal, in a run that writes values of its own, is
 * linked only when the rule matched the row on values written as read, and
 * refused otherwise (`ruleMatchedFields.ts`): the rows a rehearsal sends do
 * not say which values are the run's, so the gap says the condition, with no
 * default. It said each row was linked, over a default of going on, of rows
 * the run then refused.
 */
function linkedGapOf(
  refused: RefusedRow,
  error: SaveErrorDetail,
  code: string,
  detail: (field?: string) => NonNullable<ForgeGap['detail']>,
): ForgeGap {
  const { row } = refused;
  // A unique index's that lists no field is of the one its message quotes:
  // its gap and the simulation's of that field were two lines, one linking
  // each row, the other none.
  const field =
    error.fields[0] ??
    (code === ALREADY_EXISTS_ERROR
      ? fieldQuotedIn(error.message, Object.keys(row.fields))
      : undefined);
  const kind: ForgeGapKind =
    code === ALREADY_EXISTS_ERROR ? 'unique_value_collision' : 'rehearsal_refusal';
  const ifAsRead = refused.link !== 'linked' && code === DUPLICATE_RULE_ERROR;
  return {
    id: forgeGapId(
      kind,
      row.objectApiName,
      field,
      undefined,
      kind === 'rehearsal_refusal' ? code : undefined,
    ),
    kind,
    severity: 'warning',
    source: 'rehearsal',
    objectApiName: row.objectApiName,
    ...(field !== undefined ? { field } : {}),
    ...(kind === 'rehearsal_refusal' ? { value: code } : {}),
    rows: 1,
    detail: {
      ...detail(field),
      ...(ifAsRead ? { linkedIfMatchedAsRead: true } : { linkedToTheRecordItNames: true }),
    },
    decisions:
      field !== undefined
        ? ['leave_empty', 'exclude_object', 'ignore']
        : ['exclude_object', 'ignore'],
    ...(ifAsRead ? {} : { defaultDecision: 'ignore' as const }),
  };
}

/**
 * What the gap of a value a list refused is in a field the target requires:
 * no record goes in without one, so the run writes the first value the
 * record's type takes there, as a simulation says it, or the row stays out.
 */
function inARequiredField(
  { writtenWithoutTheField: _never, ...detail }: NonNullable<ForgeGap['detail']>,
  reason: string | undefined,
  replacement: string | undefined,
): Pick<ForgeGap, 'severity' | 'detail' | 'decisions' | 'defaultDecision'> {
  const said = { ...detail, ...(reason !== undefined ? { reason } : {}) };
  return replacement !== undefined
    ? {
        severity: 'warning',
        detail: { ...said, replacement },
        decisions: ['map_value', 'ignore'],
        defaultDecision: 'map_value',
      }
    : {
        severity: 'blocking',
        detail: said,
        decisions: ['map_value', 'exclude_object'],
        defaultDecision: undefined,
      };
}

/** One gap of one error of one row: rows 1, merged with the others' afterwards. */
function gapsOfError(
  refused: RefusedRow,
  error: SaveErrorDetail,
  recordTypeNames: ReadonlyMap<string, string>,
  picklists: TargetPicklists,
  rules: readonly TargetValidationRule[],
  contactPoints: ContactPointsOfTheRun,
): ForgeGap[] {
  const { row } = refused;
  const code = error.statusCode || NO_STATUS_CODE;
  const message = messageOf(row, error);
  // Named, the rule a mute lifts is told by its name (`gapLiftedBy`): a
  // rehearsal runs without the mute the run takes.
  const ofRules = refused.onUpdate ? [] : rulesOfRefusal(row.objectApiName, error, rules);
  const rule = ofRules.length === 1 ? ofRules[0].name : undefined;
  const detail = (field?: string): NonNullable<ForgeGap['detail']> => {
    const value = field === undefined ? undefined : row.fields[field];
    return {
      statusCode: code,
      fields: [...error.fields],
      ...(message !== undefined ? { message } : {}),
      ...(rule !== undefined ? { rule } : {}),
      rowsOfTheRun: refused.standsFor,
      // A text too long is said by its length, never by what it says.
      ...(code === 'STRING_TOO_LONG' && typeof value === 'string'
        ? { valueLength: value.length }
        : {}),
      // The run writes a row again without the field refused; an update
      // refused is counted, and sent no more.
      ...(goesWithoutTheField(refused, error) && field !== undefined && !refused.onUpdate
        ? {
            ...(goesInAnotherForm(row, error, field, contactPoints)
              ? { otherFormsFirst: true }
              : {}),
            writtenWithoutTheField: true,
          }
        : {}),
    };
  };
  if (refused.onUpdate) {
    // Never a read's own kind: what a read before the run reports, and the
    // decisions that answer it, are about the row the run inserts. The
    // record goes in; what the update gives it does not.
    const field = error.fields[0];
    return [
      {
        id: forgeGapId('rehearsal_update_refusal', row.objectApiName, field, undefined, code),
        kind: 'rehearsal_update_refusal',
        severity: 'warning',
        source: 'rehearsal',
        objectApiName: row.objectApiName,
        ...(field !== undefined ? { field } : {}),
        value: code,
        rows: 1,
        detail: detail(field),
        decisions: ['exclude_object', 'ignore'],
      },
    ];
  }
  if (refused.link) return [linkedGapOf(refused, error, code, detail)];
  const known = KIND_OF_CODE.get(code);
  if (known && error.fields.length > 0) {
    // A required field's refusal names every field the row lacks: each is a
    // gap of its own, as the simulation reports them. Any other names the
    // field it refused first.
    const fields =
      known.kind === 'required_field_missing' ? error.fields : error.fields.slice(0, 1);
    return fields.map((field) => {
      const value = row.fields[field];
      const picklist = known.kind === 'picklist_value_refused';
      const recordType = picklist ? recordTypeOf(row, recordTypeNames) : undefined;
      const picked = picklist && typeof value === 'string' ? value : undefined;
      const list = picklist ? picklists.get(row.objectApiName)?.get(field) : undefined;
      const reason = picked !== undefined ? refusalReasonOf(list, picked, recordType) : undefined;
      return {
        id: forgeGapId(known.kind, row.objectApiName, field, recordType, picked),
        kind: known.kind,
        severity: known.severity,
        source: 'rehearsal',
        objectApiName: row.objectApiName,
        field,
        ...(recordType !== undefined ? { recordType } : {}),
        ...(picked !== undefined ? { value: picked } : {}),
        rows: 1,
        detail: { ...detail(field), ...(reason !== undefined ? { reason } : {}) },
        decisions: [...known.decisions],
        ...(known.severity === 'warning' ? { defaultDecision: 'leave_empty' as const } : {}),
        ...(list?.insteadIn
          ? inARequiredField(
              detail(field),
              reason,
              goesWithoutTheField(refused, error) ? list.insteadIn(row.fields) : undefined,
            )
          : {}),
      };
    });
  }
  const field = error.fields[0];
  const writtenAgain = goesWithoutTheField(refused, error);
  // On a field all the same, a duplicate check's leaves the row out: a gap of
  // its own, beside the one of the rows written again without the field.
  const leftOut = !writtenAgain && field !== undefined && WRITTEN_AGAIN_WITHOUT_THE_FIELD.has(code);
  // Read by its words, the rule says what the run tries another way: a gap of
  // its own, for another refusal on no field leaves the row out.
  const readsUnreachable = writtenAgainFor(row, error, ofRules, contactPoints);
  const anotherWay = readsUnreachable.length > 0;
  const refusal = anotherWay
    ? `${code} ${rule ?? readsUnreachable.join(' ')}`
    : leftOut
      ? `${code} ${ALREADY_EXISTS_ERROR}`
      : code;
  const said = detail(field);
  return [
    {
      id: forgeGapId('rehearsal_refusal', row.objectApiName, field, undefined, refusal),
      kind: 'rehearsal_refusal',
      severity: writtenAgain || anotherWay ? 'warning' : 'blocking',
      source: 'rehearsal',
      objectApiName: row.objectApiName,
      ...(field !== undefined ? { field } : {}),
      value: code,
      rows: 1,
      detail: { ...said, ...(anotherWay ? { readsUnreachable } : {}) },
      decisions:
        field !== undefined
          ? ['leave_empty', 'exclude_object', 'ignore']
          : ['exclude_object', 'ignore'],
      ...(writtenAgain ? { defaultDecision: 'leave_empty' as const } : {}),
      ...(anotherWay || said.otherFormsFirst === true
        ? { defaultDecision: 'ignore' as const }
        : {}),
    },
  ];
}

/**
 * `gaps`, held to the rows of an object a run sends again on their own
 * ({@link ROWS_SENT_ALONE}): where the object holds more of them, its gap
 * blocks and says how many the run leaves refused. A thousand contacts a rule
 * matched were a warning that each may be linked, which nothing held back,
 * and the run refused eight hundred with what hangs from them.
 */
function heldToTheRowsSentAlone(
  gaps: readonly ForgeGap[],
  refused: readonly RefusedRow[],
): ForgeGap[] {
  const rowsOf = new Map<string, number>();
  for (const { row, link, standsFor } of refused) {
    if (link !== 'sent_alone') continue;
    rowsOf.set(row.objectApiName, (rowsOf.get(row.objectApiName) ?? 0) + standsFor);
  }
  return gaps.map((gap) => {
    const leftRefused = (rowsOf.get(gap.objectApiName) ?? 0) - ROWS_SENT_ALONE;
    if (leftRefused <= 0 || gap.detail?.['linkedIfMatchedAsRead'] !== true) return gap;
    return {
      ...gap,
      severity: 'blocking',
      detail: { ...gap.detail, sentAgainAlone: ROWS_SENT_ALONE, leftRefused },
    };
  });
}

/**
 * The gaps of the rows a rehearsal saw refused: one per object, code and
 * field — or per known kind, field and value ({@link KIND_OF_CODE}) — with
 * how many sample rows got that verdict and how many rows of the run those
 * stand for. Never a row's data: a status code, a picklist value, a length.
 * An update the run makes after its inserts that was refused is a gap of its
 * own kind (`rehearsal_update_refusal`), per object, code and field.
 *
 * @param recordTypeNames - The target's record types, by the first 15
 *   characters of their id, to their DeveloperName: a refused picklist value
 *   is a gap of the record type the row goes in with.
 * @param picklists - The target's restricted picklists the refusals name, as
 *   its describe says them: why a value was refused, where it tells.
 * @param rules - The target's active validation rules of the objects refused
 *   so: a refusal of one is a gap that names it (`detail.rule`).
 * @param contactPoints - The target's fields for an address or a number, of
 *   the objects refused so: whether the run has anything to try for a row.
 *   Null for a run that keeps its addresses and numbers as read.
 */
export function rehearsalGaps(
  refused: readonly RefusedRow[],
  recordTypeNames: ReadonlyMap<string, string> = new Map(),
  picklists: TargetPicklists = new Map(),
  rules: readonly TargetValidationRule[] = [],
  contactPoints: ContactPointsOfTheRun = new Map(),
): ForgeGap[] {
  const byId = new Map<string, ForgeGap>();
  for (const entry of refused) {
    const errors: readonly SaveErrorDetail[] =
      entry.errors.length > 0
        ? entry.errors
        : [{ statusCode: NO_STATUS_CODE, message: '', fields: [] }];
    // Once per row: a row refused twice on the same gap counts once.
    const ofRow = mergeGaps(
      ...errors.map((error) =>
        gapsOfError(entry, error, recordTypeNames, picklists, rules, contactPoints),
      ),
    );
    for (const gap of ofRow) {
      const seen = byId.get(gap.id);
      if (!seen) {
        byId.set(gap.id, gap);
        continue;
      }
      const longest = Math.max(numberIn(seen, 'valueLength'), numberIn(gap, 'valueLength'));
      byId.set(gap.id, {
        ...seen,
        rows: seen.rows + 1,
        // One row the run writes in another form first, and the gap is no more
        // one whose field goes empty.
        ...(gap.defaultDecision === 'ignore' ? { defaultDecision: gap.defaultDecision } : {}),
        detail: {
          ...gap.detail,
          ...seen.detail,
          rowsOfTheRun: numberIn(seen, 'rowsOfTheRun') + numberIn(gap, 'rowsOfTheRun'),
          fields: [...new Set([...fieldsIn(seen), ...fieldsIn(gap)])],
          ...(longest > 0 ? { valueLength: longest } : {}),
        },
      });
    }
  }
  return mergeGaps(heldToTheRowsSentAlone([...byId.values()], refused));
}

/**
 * Whether a run writes values of its own in the rows it sends: those it
 * anonymizes or cuts, and the contact points it draws unless it keeps them
 * as read, which it does not by default. A rehearsal is given the rows as
 * sent, and cannot tell those values from the ones read.
 */
export function writesValuesOfItsOwn(
  config: Pick<ForgeConfig, 'anonymizePII' | 'keepContactPoints' | 'truncateFields'>,
): boolean {
  return (
    config.anonymizePII ||
    config.keepContactPoints !== true ||
    (config.truncateFields?.length ?? 0) > 0
  );
}
