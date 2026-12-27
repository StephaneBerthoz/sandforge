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

/** Fewer digits in a text named for a phone are an extension or a code, not a number to dial. */
const LEAST_DIGITS_IN_A_TEXT = 7;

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
    const digits = String(value ?? '').replace(/\D/g, '').length;
    const reached =
      isPhoneText && digits < LEAST_DIGITS_IN_A_TEXT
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
 * Tell `points` each field of `safe` that differs from what the template
 * holds of it: a row's or a pick's, whose addresses and numbers are replaced
 * in any text.
 */
export function noteReplaced(
  written: Readonly<Record<string, unknown>>,
  safe: Readonly<Record<string, unknown>>,
  points: TemplateContactPoints,
): void {
  for (const [field, value] of Object.entries(written)) {
    if (safe[field] === value) continue;
    const kind =
      contactPointOf(field, points.fields.get(field)?.type ?? 'string') ??
      (typeof value === 'string' && value.includes('@') ? 'email' : 'phone');
    points.replaced({ field, kind });
  }
}

/** The points replaced, each field once, in the order met. */
export function pointsReplaced(
  known: readonly TemplateContactPoint[],
  point: TemplateContactPoint,
): TemplateContactPoint[] {
  return known.some(({ field }) => field === point.field) ? [...known] : [...known, point];
}

/**
 * What an object's result says of the template's own addresses and numbers it
 * replaced, on the command line and in `--json`: the fields, and how to have
 * them written as the template holds them. Never a value.
 */
export function templateContactPointsNote(
  points: readonly TemplateContactPoint[],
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
    `${points.map(({ field }) => field).join(', ')}: the template sets ${what} someone may be ` +
    'reached at; the records got ones that reach nobody in their place. To write them as the ' +
    'template holds them, run with --keep-contact-points, or set keepContactPoints to true in ' +
    'the template.'
  );
}
