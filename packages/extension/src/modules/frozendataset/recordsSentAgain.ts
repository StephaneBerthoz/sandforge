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
 *
 * The two are bounded apart, as Sync's are: a record goes once without the
 * other fields a refusal names, and for its addresses and numbers as long as
 * one has a form left. The target names one refusal at a time: a record it
 * refused for a picklist's value, then, sent without it, for its address at
 * the top of the page, was left out though a form of the address was left.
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
  contactPointFieldInfos,
  unreachableFieldsOf,
} from '../forge/stages/ContactPointNeutralizer.js';
import {
  PHONE_FORMS,
  holdsAnUnreachable,
  holdsSomethingUnreachable,
  type FormsTried,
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

/**
 * The most times the records of an object go again: once without the fields a
 * refusal names, then for each form of an address and of a number refused one
 * after the other, and without each.
 */
export const TIMES_SENT_AGAIN = 4 + PHONE_FORMS;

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
  /** Whether it goes with another form of one. */
  readonly formed: boolean;
  /** Whether it has gone without a field that holds none, or with another value of it. */
  readonly othersLeft: boolean;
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
  /**
   * The object's fields as the target describes them: which are for an address
   * or a number, how long each is, and which it requires.
   */
  readonly fields: () => Promise<readonly TargetFieldDescribe[]>;
  readonly picklistRuleFor: (field: string) => PicklistRule;
  /** Set once the records have gone as many times as a load sends one: none goes again. */
  readonly spent?: boolean;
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
  { objectApiName, rules, fields, picklistRuleFor, spent = false }: RecordsSentAgainInput,
): Promise<{
  again: RecordSentAgain[];
  failed: Array<{ referenceId: string; errors: string[] }>;
}> {
  const described = refused.some(refusedByARule)
    ? await fields().catch((): readonly TargetFieldDescribe[] => [])
    : [];
  const fieldOf = unreachableFieldsOf(contactPointFieldInfos(described), {}, true);
  const asRefused = ({ payload, outcome }: RecordRefused): RefusedRow => ({
    objectApiName,
    details: outcome.errorDetails,
    payload,
    fieldOf,
  });
  await rules.load(refused.map(asRefused));

  const again: RecordSentAgain[] = [];
  const failed: Array<{ referenceId: string; errors: string[] }> = [];
  for (const record of refused) {
    const { referenceId, payload, outcome, sent } = record;
    const before: FormsTried = sent?.tried ?? new Map();
    const tried: FormsTried = new Map(before);
    const row = asRefused(record);
    const step = spent
      ? undefined
      : goesAgainWith(row, {
          named: (details) => refusedFields(details, payload, undefined),
          tried,
          rules,
        });
    const isOther = ({ field }: FieldToLeaveOut): boolean => {
      const point = fieldOf(field);
      return !point || !(before.has(field) || holdsAnUnreachable(point.kind, payload[field]));
    };
    // Once without the fields that hold no contact point it could give another
    // form, and again only while its last send gave one another.
    const others = step?.leftOut.some(isOther) === true;
    const twice = others && sent?.othersLeft === true && !sent.formed;
    if (!step || twice) {
      const why = spent ? SENT_SO_OFTEN : twice ? SENT_ONCE_WITHOUT : undefined;
      const note = readByItsWordsNote(row, { tried: before, rules, ...(why ? { why } : {}) });
      failed.push({
        referenceId,
        errors: errorsOfTheRefused(
          record,
          note ?? (why && `A${why.slice(1)}, it was not sent again.`),
        ),
      });
      continue;
    }
    const next = { ...without(payload, step.leftOut), ...step.forms };
    const leftOut = step.leftOut.map((field): FieldRefused =>
      isOther(field)
        ? leftOutOrReplaced(field, payload, picklistRuleFor)
        : { ...field, contactPoint: true },
    );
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
      othersLeft: others || sent?.othersLeft === true,
    });
  }
  return { again, failed };
}

/** Why a record that could go in another way still goes no further. */
const SENT_SO_OFTEN = `already sent again ${TIMES_SENT_AGAIN} times, the most a load does`;
const SENT_ONCE_WITHOUT = 'already sent again for a field a refusal named, which a load does once';

/** Whether a validation rule refused a record that holds an unreachable address or number. */
function refusedByARule({ payload, outcome }: RecordRefused): boolean {
  return (
    (outcome.errorDetails ?? []).some((d) => d.statusCode === VALIDATION_RULE_REFUSAL) &&
    Object.values(payload).some(holdsSomethingUnreachable)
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
