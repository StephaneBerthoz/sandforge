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
 * The target names one refusal at a time, and each is answered in its turn, as
 * the other writes answer them (`valuesInTurn.ts`): the lists, the addresses
 * the target takes for none and the rules counted apart, an address or a
 * number the dataset holds unreachable as long as it has a form left. A record
 * refused for a picklist's value, then, sent without it, for another's or for
 * its price, was left out, and what hangs from it with it.
 *
 * Refused then for want of a field whose list had refused its value, it goes
 * with one its record type takes there (`requiredLists.ts`), once.
 */

import type { FrozenRefusedField } from '@sandforge/shared';
import { codeAndMessage } from '../../core/common/existingRecordMatch.js';
import {
  VALIDATION_RULE_REFUSAL,
  refusedFields,
  without,
  type FieldToLeaveOut,
} from '../../core/common/refusedFields.js';
import { isOfAValue, kindSpent, type KindSpent } from '../../core/common/valuesInTurn.js';
import {
  contactPointFieldInfos,
  unreachableFieldsOf,
} from '../forge/stages/ContactPointNeutralizer.js';
import {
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
import {
  asLastLeft,
  givenIn,
  type RefusedForAList,
  type RequiredLists,
} from '../forge/stages/requiredLists.js';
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
  /**
   * Of each time it went again, the fields that hold none it went without, or
   * with another value of.
   */
  readonly othersLeft: readonly (readonly FieldToLeaveOut[])[];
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
  /** What the record types of the target take of the lists it requires a value of. */
  readonly lists: RequiredLists;
  /** The value a record was first sent in a field. */
  readonly firstSent: (referenceId: string, field: string) => unknown;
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
  { objectApiName, rules, fields, picklistRuleFor, ...input }: RecordsSentAgainInput,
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
  const forAList = ({ payload, outcome, sent }: RecordRefused): RefusedForAList => ({
    details: outcome.errorDetails,
    payload,
    left: sent?.fields ?? [],
  });
  await input.lists.load(objectApiName, refused.map(forAList));

  const again: RecordSentAgain[] = [];
  const failed: Array<{ referenceId: string; errors: string[] }> = [];
  for (const record of refused) {
    const { referenceId, payload, outcome, sent } = record;
    // Refused for want of a value it went without: with one its type takes.
    const given = input.lists.inTheirPlace(objectApiName, forAList(record), (field) =>
      input.firstSent(referenceId, field),
    );
    if (sent && given) {
      const now = given.map((field): FieldRefused => ({ ...field, firstOfList: true }));
      again.push({
        ...sent,
        payload: { ...payload, ...givenIn(given) },
        fields: asLastLeft([...sent.fields, ...now]),
        errors: errorsOfTheRefused(record),
      });
      continue;
    }
    const before: FormsTried = sent?.tried ?? new Map();
    const tried: FormsTried = new Map(before);
    const row = asRefused(record);
    const step = goesAgainWith(row, {
      named: (details) => refusedFields(details, payload, undefined),
      tried,
      rules,
    });
    const isOther = ({ field }: FieldToLeaveOut): boolean => {
      const point = fieldOf(field);
      return !point || !(before.has(field) || holdsAnUnreachable(point.kind, payload[field]));
    };
    const others = step?.leftOut.filter(isOther) ?? [];
    const spent = kindSpent(others, sent?.othersLeft ?? []);
    // The value its list gave it is refused too: it goes nowhere without one.
    const refusedAgain = step?.leftOut.some(({ field }) =>
      sent?.fields.some((each) => each.field === field && each.firstOfList),
    );
    if (!step || spent || refusedAgain) {
      const why = spent && sentSoOften(spent);
      const read = readByItsWordsNote(row, { tried: before, rules, ...(why ? { why } : {}) });
      const alone = why && !read?.includes(why) && `A${why.slice(1)}, it was not sent again.`;
      const notes = [read, alone].filter(Boolean);
      failed.push({
        referenceId,
        errors: errorsOfTheRefused(record, notes.length > 0 ? notes.join(' ') : undefined),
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
      othersLeft: [...(sent?.othersLeft ?? []), others],
    });
  }
  return { again, failed };
}

/** Why a record that could go in another way still goes no further. */
function sentSoOften(spent: KindSpent): string {
  const what = isOfAValue(spent)
    ? ''
    : ' without the fields the validation rules of the target refused';
  return `already sent again ${spent.times} times${what}, the most a load does`;
}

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
