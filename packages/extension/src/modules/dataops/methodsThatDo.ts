/**
 * Which method a template gives a field in place of one whose value the org
 * does not take there, and the fields of a run where that is known before it
 * starts: a fixed value in a field the org holds unique went on one record,
 * and nothing said so until the org had refused the others.
 */

import type {
  AnonymizationMethod,
  AnonymizeCoverageObject,
  DataOpsAnonymizationRule,
  MaskedValueAhead,
  MaskedValueRefusal,
} from '@sandforge/shared';
import { holdsNumber, holdsText, type FieldTakes, type RuleOnItsField } from './fieldTakes.js';

/** Characters a hashed value is written in: `sha256:` and 32 hex digits. */
export const HASH_LENGTH = 39;

/** The methods whose value two records may share, whatever each of them holds. */
const REPEATING: ReadonlySet<AnonymizationMethod> = new Set([
  'constant',
  'mask',
  'truncate',
  'preserve_format',
]);

/**
 * The methods to give the field of `rule` in place of its own: those the org
 * takes there on every record, the first the simplest. None when no method
 * writes what the org takes, as of a unique field that refuses to be empty
 * and whose rule of format a made-up value does not follow.
 *
 * @param kept - Whether a record keeps what it held there: the org refused it
 *   empty and made up. By a validation rule, no method is known to do: one that
 *   lets the field not change refuses a fixed value as it did the others.
 */
export function methodsThatDo(
  { method, takes = {} }: Pick<RuleOnItsField, 'method' | 'takes'>,
  by: MaskedValueRefusal,
  kept = false,
): AnonymizationMethod[] {
  const does: Partial<Record<AnonymizationMethod, boolean>> = {
    nullify: takes.required !== true,
    hash: holdsText(takes.type) && (takes.length ?? HASH_LENGTH) >= HASH_LENGTH,
    fake: true,
    constant: takes.unique !== true,
  };
  return toChooseFrom(method, by, kept).filter((each) => each !== method && does[each] === true);
}

function toChooseFrom(
  method: AnonymizationMethod,
  by: MaskedValueRefusal,
  kept: boolean,
): AnonymizationMethod[] {
  if (by === 'repeats' || by === 'duplicate') return ['nullify', 'hash', 'fake'];
  if (by === 'required') return ['fake', 'hash'];
  if (kept) return by === 'rule' ? [] : ['constant'];
  if (by === 'too-long') return ['nullify', 'fake', 'constant'];
  return method === 'nullify' ? ['fake', 'hash'] : ['nullify', 'constant'];
}

/**
 * Of the rules of a run on one object, those the org does not take as they
 * are, known from what each field takes: what the run writes there instead is
 * `valuesApart.ts`' or `maskedValues.ts`'.
 */
export function valuesAhead(rules: readonly RuleOnItsField[]): MaskedValueAhead[] {
  return rules.flatMap((rule) => {
    const by = refusedAhead(rule);
    return by === undefined
      ? []
      : [{ field: rule.fieldApiName, method: rule.method, by, methods: methodsThatDo(rule, by) }];
  });
}

/** What a read of an object's rules hands them to, each told what its field takes. */
export type OnRules = (objectApiName: string, rules: readonly RuleOnItsField[]) => void;

/** Tell the object of a coverage named `objectApiName` what {@link valuesAhead} finds of its rules. */
export function sayValuesAhead(
  objects: readonly AnonymizeCoverageObject[],
  objectApiName: string,
  rules: readonly RuleOnItsField[],
): void {
  const object = objects.find((each) => each.objectApiName === objectApiName);
  const ahead = valuesAhead(rules);
  // An object with no record has nothing written.
  if (object && object.count !== 0 && ahead.length > 0) object.otherValues = ahead;
}

function refusedAhead({
  method,
  config,
  takes,
}: RuleOnItsField): MaskedValueAhead['by'] | undefined {
  if (!takes || !(holdsText(takes.type) || holdsNumber(takes.type))) return undefined;
  if (writesNothing({ method, config })) return takes.required ? 'required' : undefined;
  if (longerThan(takes, method, config)) return 'too-long';
  return takes.unique && REPEATING.has(method) ? 'repeats' : undefined;
}

function writesNothing({
  method,
  config,
}: Pick<DataOpsAnonymizationRule, 'method' | 'config'>): boolean {
  return (
    method === 'nullify' ||
    (method === 'constant' && !config.constantValue) ||
    // Truncate told no length keeps nothing.
    (method === 'truncate' && !(Number(config.truncateLength) > 0))
  );
}

function longerThan(
  { type, length }: FieldTakes,
  method: AnonymizationMethod,
  config: DataOpsAnonymizationRule['config'],
): boolean {
  if (length === undefined || !holdsText(type)) return false;
  if (method === 'constant') return String(config.constantValue ?? '').length > length;
  // The address it writes over an email is longer still, and no email field is shorter.
  return method === 'hash' && length < HASH_LENGTH;
}
