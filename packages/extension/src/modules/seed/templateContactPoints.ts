/**
 * The email addresses and phone numbers a template sets itself, made to reach
 * nobody as every other one a seed writes is.
 *
 * A seed draws its addresses on reserved domains and its numbers in ranges
 * kept for fiction, and rewrites those a model answers, a pick holds or a row
 * carries. A fixed value, a sequence, a pattern or a text rule of an email or
 * a phone field went in as typed: `jane@acme.com` on a hundred contacts, and
 * the target's flows and email alerts wrote to that person a hundred times.
 *
 * What holds one is told by the org's describe, or by the rule's own type and
 * the field's name when it could not be read, as the verification of a run
 * tells it (`contactPointOf`): an email or a phone field, and a text field
 * named for either. Any other text goes as the template sets it: an account
 * number of ten digits written with a leading 0 reads as a phone number.
 *
 * A template that says to keep them (`SeedTemplate.keepContactPoints`) has
 * its fixed values, picks and rows written as they stand.
 */

import type { FieldRule } from '@sandforge/shared';
import { isNumberOfPhoneField, isShortOfAPhone, takesText } from '@sandforge/shared';
import { contactPointOf, type ContactPointKind } from '../../core/precheck/PIIDetector.js';
import { reachNobody } from './AIDataGenerator.js';

/** An address or a number of a template replaced in the records of an object. */
export interface TemplateContactPoint {
  field: string;
  kind: ContactPointKind;
}

/** What a describe says of a field that tells whether it holds a contact point, and of what length. */
export interface DescribedPointField {
  readonly type: string;
  /** The most characters it takes, when the describe says. */
  readonly length?: number;
}

/** What the mapper is told of the contact points of an object it generates. */
export interface TemplateContactPoints {
  /** Each field of the object by name, from its describe; empty when it could not be read. */
  readonly fields: ReadonlyMap<string, DescribedPointField>;
  /** Written as the template holds them. */
  readonly keep: boolean;
  /** Told each field an address or a number of the template was replaced in, as often as it is. */
  readonly replaced: (point: TemplateContactPoint) => void;
}

/** The rules whose value the template's author typed, rather than one drawn or a record's id. */
const TYPED_RULES: ReadonlySet<FieldRule['ruleType']> = new Set([
  'static',
  'sequence',
  'formula',
  'regex',
]);

/**
 * What a rule's value goes through on its way to a record: an address or a
 * number someone may be reached at replaced by one that reaches nobody, when
 * the rule fills a field that holds one. The value as it is for any other
 * rule or field. One per rule: a value written on every record is replaced by
 * one and the same.
 */
export function typedValueReachingNobody(
  rule: FieldRule,
  replacement: (written: string) => string,
  points: TemplateContactPoints,
): (value: unknown) => unknown {
  const field = rule.fieldApiName;
  if (points.keep || !TYPED_RULES.has(rule.ruleType)) return asItIs;
  const described = points.fields.get(field);
  const type = described?.type ?? rule.fieldType ?? 'string';
  const kind = contactPointOf(field, type);
  if (!kind) return asItIs;
  const phoneFields = new Set(kind === 'phone' ? [field] : []);
  const isPhoneText = kind === 'phone' && type.toLowerCase() !== 'phone';
  const replacedBy = new Map<unknown, unknown>();
  return (value) => {
    if (replacedBy.has(value)) return replacedBy.get(value);
    const reached =
      isPhoneText && isShortOfAPhone(String(value ?? ''))
        ? value
        : reachNobody({ [field]: value }, phoneFields, replacement)[field];
    if (reached !== value) points.replaced({ field, kind });
    const safe = reached === value ? value : withinLength(reached, kind, described?.length);
    replacedBy.set(value, safe);
    return safe;
  };
}

/**
 * A replacement no longer than its field: a number written without its
 * spaces when it is, and nothing at all when even that does not fit. A text
 * field of ten characters took `0612345678` and refuses the fictional number
 * in its international form.
 */
function withinLength(value: unknown, kind: ContactPointKind, length: number | undefined): unknown {
  if (typeof value !== 'string' || !length || value.length <= length) return value;
  const compact = kind === 'phone' ? value.replace(/[^\d+]/g, '') : value;
  return compact.length <= length ? compact : null;
}

function asItIs(value: unknown): unknown {
  return value;
}

/**
 * The values of a row or a pick, the addresses and the numbers in any of its
 * texts made to reach nobody, each field replaced told to `points`. A phone
 * field's whole value is its number, by the type the org gives it, else its
 * rule's: a `Direct_Line__c` known by its type alone went in as typed. One
 * that takes no text goes as it is: a count of `Mobile_Users__c`, named for a
 * phone, was written as a phone number, and its record refused.
 *
 * @param ruleTypes - The type each field's rule gives it, where the describe says none.
 */
export function givenValuesReachingNobody<T>(
  values: Readonly<Record<string, T>>,
  ruleTypes: ReadonlyMap<string, string>,
  replacement: (written: string) => string,
  points: TemplateContactPoints,
): Record<string, unknown> {
  if (points.keep) return { ...values };
  const typeOf = (field: string): string | undefined =>
    points.fields.get(field)?.type ?? ruleTypes.get(field);
  const phoneFields = new Set(
    Object.entries(values).flatMap(([field, value]) =>
      isNumberOfPhoneField(field, typeOf(field) ?? 'string', String(value ?? '')) ? [field] : [],
    ),
  );
  const safe = reachNobody({ ...values }, phoneFields, replacement);
  for (const [field, value] of Object.entries(values)) {
    if (safe[field] === value) continue;
    const type = typeOf(field) ?? 'string';
    if (!takesText(type)) {
      safe[field] = value;
      continue;
    }
    const kind =
      contactPointOf(field, type) ??
      (typeof value === 'string' && value.includes('@') ? 'email' : 'phone');
    points.replaced({ field, kind });
  }
  return safe;
}

/** The points replaced, each field once, in the order met. */
export function pointsReplaced(
  known: readonly TemplateContactPoint[],
  point: TemplateContactPoint,
): TemplateContactPoint[] {
  return known.some(({ field }) => field === point.field) ? [...known] : [...known, point];
}

/** What sets the addresses and numbers of a run for who reads its result, and how they are kept. */
export interface ContactPointsWords {
  readonly setBy: string;
  readonly keptBy: string;
}

/** A run of `sandforge seed`, from its template. */
const OF_A_TEMPLATE: ContactPointsWords = {
  setBy: 'the template',
  keptBy: 'run with --keep-contact-points, or set keepContactPoints to true in the template',
};

/**
 * A seed resource of an environment's file, whose reader gives the seed no
 * flag, and whose objects may come from the file itself.
 */
export const OF_AN_ENVIRONMENT: ContactPointsWords = {
  setBy: 'the file',
  keptBy: 'set keepContactPoints: true on the resource',
};

/**
 * What an object's result says of the template's own addresses and numbers it
 * replaced, on the command line and in `--json`: the fields, and how to have
 * them written as the template holds them. Never a value.
 */
export function templateContactPointsNote(
  points: readonly TemplateContactPoint[],
  { setBy, keptBy }: ContactPointsWords = OF_A_TEMPLATE,
): string | undefined {
  if (points.length === 0) return undefined;
  const kinds = new Set(points.map(({ kind }) => kind));
  const what =
    kinds.size > 1
      ? 'email addresses and phone numbers'
      : kinds.has('email')
        ? 'email addresses'
        : 'phone numbers';
  return (
    `${points.map(({ field }) => field).join(', ')}: ${setBy} sets ${what} someone may be ` +
    'reached at; the records get ones that reach nobody in their place. To write them as ' +
    `${setBy} holds them, ${keptBy}.`
  );
}
