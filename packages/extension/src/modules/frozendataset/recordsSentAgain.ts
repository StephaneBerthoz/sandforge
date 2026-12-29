/**
 * What the records of an object a load's target refused go again with.
 *
 * A record refused on fields it named goes again without them, as a clone
 * sends one (`refusedFields`), or, for a restricted picklist whose declared
 * rule replaces a rejected value, with that value. An address or a number the
 * dataset holds unreachable goes first in the other forms that reach no one
 * (`contactPointForms`), whether the validation rule that refused it names its
 * field or not: a rule whose error shows at the top of the page is read by its
 * words (`refusingRules.ts`). Refused without a field named, the record failed
 * before, and what hangs from it with it.
 */

import type { FrozenRefusedField } from '@sandforge/shared';
import { codeAndMessage } from '../../core/common/existingRecordMatch.js';
import {
  VALIDATION_RULE_REFUSAL,
  refusedFields,
  without,
  type FieldToLeaveOut,
} from '../../core/common/refusedFields.js';
import {
  drawnContactPointOf,
  requiredFieldsOf,
  type FormsTried,
  type UnreachableField,
} from '../forge/stages/contactPointForms.js';
import {
  goesAgainWith,
  readByItsWordsNote,
  saidAfter,
  type RefusedRow,
  type RefusingRules,
} from '../forge/stages/refusingRules.js';
import type { OperationOutcome } from '../sync/DataSync.js';
import type { PicklistRule, TargetFieldDescribe } from './loadTypes.js';

/** A field a record goes again without, or with another value, and the refusal it is for. */
type FieldRefused = Omit<FrozenRefusedField, 'rows'>;

/** A record the target refused, as it goes again. */
export interface RecordSentAgain {
  readonly referenceId: string;
  /** What it is sent: without the fields refused, or with another value of them. */
  readonly payload: Record<string, unknown>;
  /** Each field it goes without, or with another value, and the refusal that named it. */
  readonly fields: readonly FieldRefused[];
  /** What it was refused with, first and last: what it says if it goes no further. */
  readonly errors: readonly string[];
  readonly firstErrors: readonly string[];
  /** The forms of its addresses and numbers tried so far. */
  readonly tried: FormsTried;
  /** Whether it goes with another form of one: refused again, it may go once more. */
  readonly formed: boolean;
}

/** A record the target refused, with what it was last sent. */
export interface RecordRefused {
  readonly referenceId: string;
  readonly payload: Record<string, unknown>;
  readonly outcome: OperationOutcome;
  /** How it had gone again; absent of its first write. */
  readonly sent?: RecordSentAgain;
}

/** What the decision asks of the load. */
export interface RecordsSentAgainInput {
  readonly objectApiName: string;
  readonly rules: RefusingRules;
  /** The object's fields as the target describes them: how long each is, and which it requires. */
  readonly fields: () => Promise<readonly TargetFieldDescribe[]>;
  readonly picklistRuleFor: (field: string) => PicklistRule;
}

/** How a record went again, as its failure says it: `without Phone and with Tier__c set to "Silver"`. */
export function howSentAgain(fields: readonly FieldRefused[]): string {
  const formed = fields.filter((f) => f.otherForm).map((f) => f.field);
  const leftOut = fields
    .filter((f) => !f.otherForm && f.replacedWith === undefined)
    .map((f) => f.field);
  const replaced = fields
    .filter((f) => f.replacedWith !== undefined)
    .map((f) => `${f.field} set to "${f.replacedWith}"`);
  return [
    ...(leftOut.length > 0 ? [`without ${leftOut.join(', ')}`] : []),
    ...(formed.length > 0 ? [`with another form of ${formed.join(', ')} that reaches no one`] : []),
    ...(replaced.length > 0 ? [`with ${replaced.join(', ')}`] : []),
  ].join(' and ');
}

/** What a record refused says: its last refusal, then how it had gone again and what for. */
export function errorsOfTheRefused(
  { outcome, sent }: Pick<RecordRefused, 'outcome' | 'sent'>,
  note?: string,
): string[] {
  const errors = saidAfter(outcome.errors, note);
  if (!sent) return errors;
  return [
    ...errors,
    `Sent again ${howSentAgain(sent.fields)} after the first refusal: ${sent.firstErrors.join('; ')}`,
  ];
}

/**
 * Tell the records that go again, and with what, from those that stay refused.
 * The target is asked for its fields and its rules only for a refusal by a
 * validation rule of a record that holds an unreachable address or number.
 */
export async function recordsSentAgain(
  refused: readonly RecordRefused[],
  { objectApiName, rules, fields, picklistRuleFor }: RecordsSentAgainInput,
): Promise<{
  again: RecordSentAgain[];
  failed: Array<{ referenceId: string; errors: string[] }>;
}> {
  const described = refused.some(refusedByARule)
    ? await fields().catch((): readonly TargetFieldDescribe[] => [])
    : [];
  const required = requiredFieldsOf(described);
  const lengths = new Map(described.map(({ name, length }) => [name.toLowerCase(), length]));
  const pointOf = (
    payload: Record<string, unknown>,
    field: string,
  ): UnreachableField | undefined => {
    const drawn = drawnContactPointOf(payload[field]);
    if (!drawn) return undefined;
    const maxLength = lengths.get(field.toLowerCase());
    return {
      ...drawn,
      ...(maxLength ? { maxLength } : {}),
      ...(required.has(field.toLowerCase()) ? { required: true as const } : {}),
    };
  };
  const asRefused = ({ payload, outcome }: RecordRefused): RefusedRow => ({
    objectApiName,
    details: outcome.errorDetails,
    payload,
    fieldOf: (field) => pointOf(payload, field),
  });
  const mayGoAgain = ({ sent }: RecordRefused): boolean => sent === undefined || sent.formed;
  await rules.load(refused.filter(mayGoAgain).map(asRefused));

  const again: RecordSentAgain[] = [];
  const failed: Array<{ referenceId: string; errors: string[] }> = [];
  for (const record of refused) {
    const { referenceId, payload, outcome, sent } = record;
    const tried: FormsTried = sent?.tried ?? new Map();
    const row = asRefused(record);
    const step = mayGoAgain(record)
      ? goesAgainWith(row, {
          named: (details) => refusedFields(details, payload, undefined),
          tried,
          rules,
        })
      : undefined;
    if (!step) {
      const note = readByItsWordsNote(row, { tried, rules });
      failed.push({ referenceId, errors: errorsOfTheRefused(record, note) });
      continue;
    }
    const next = { ...without(payload, step.leftOut), ...step.forms };
    const leftOut = step.leftOut.map((field) => leftOutOrReplaced(field, payload, picklistRuleFor));
    for (const { field, replacedWith } of leftOut) {
      if (replacedWith !== undefined) next[field] = replacedWith;
    }
    const formed = Object.keys(step.forms).map((field): FieldRefused => ({
      field,
      refusedBy: 'validation-rule',
      reason: reasonOf(outcome, field),
      otherForm: true,
    }));
    const now = new Set([...leftOut, ...formed].map(({ field }) => field));
    again.push({
      referenceId,
      payload: next,
      fields: [
        ...(sent?.fields ?? []).filter(({ field }) => !now.has(field)),
        ...leftOut,
        ...formed,
      ],
      errors: errorsOfTheRefused(record),
      firstErrors: sent?.firstErrors ?? outcome.errors,
      tried,
      formed: formed.length > 0,
    });
  }
  return { again, failed };
}

/** Whether a validation rule refused a record that holds an unreachable address or number. */
function refusedByARule({ payload, outcome }: RecordRefused): boolean {
  return (
    (outcome.errorDetails ?? []).some((d) => d.statusCode === VALIDATION_RULE_REFUSAL) &&
    Object.values(payload).some((value) => drawnContactPointOf(value) !== undefined)
  );
}

/**
 * A field the target refused, left out — or, where a restricted picklist
 * refused its value and its declared rule replaces a rejected one, with the
 * value the rule gives, as the alignment gives one, unless that is the value
 * refused, or none: sent again, it would be refused again. The refusal names
 * the field, not which of its values: a multi-select one goes without them all.
 */
function leftOutOrReplaced(
  refused: FieldToLeaveOut,
  payload: Record<string, unknown>,
  picklistRuleFor: (field: string) => PicklistRule,
): FieldRefused {
  if (refused.refusedBy !== 'restricted-picklist') return { ...refused };
  const rule = picklistRuleFor(refused.field);
  return rule.action === 'replace' && rule.value !== '' && rule.value !== payload[refused.field]
    ? { ...refused, replacedWith: rule.value }
    : { ...refused };
}

/** The words of the refusal a field goes in another form for: the error on it, or the rule's on none. */
function reasonOf({ errorDetails = [], errors }: OperationOutcome, field: string): string {
  const named = (name: string): boolean => name.toLowerCase() === field.toLowerCase();
  const detail =
    errorDetails.find(({ fields }) => fields.some(named)) ??
    errorDetails.find(({ statusCode }) => statusCode === VALIDATION_RULE_REFUSAL);
  return detail ? codeAndMessage(detail) : (errors[0] ?? '');
}
