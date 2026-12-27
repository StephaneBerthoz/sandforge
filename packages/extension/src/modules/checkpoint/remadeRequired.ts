/**
 * What becomes of a field Salesforce requires on a record a rewind makes
 * again without it: set aside, since a masking wrote over it or its owner
 * stopped comparing it, the org refused the record — `REQUIRED_FIELD_MISSING:
 * [LastName]`, live — after a preview that counted it to make again.
 *
 * Masked since, the field gets a value made up here where its type takes one,
 * as a masked copy does with a field it may not empty: the org stays masked,
 * and what hangs from the record, the contacts of an account, has a parent
 * again. A rewind asked to unmask writes what the checkpoint holds. Nothing is
 * made up of a number, whose totals it would falsify, of a choice of a list or
 * of a lookup, nor of a field its owner alone set aside: the preview says the
 * org refuses those, and what has them made.
 *
 * Pure, but for {@link sayRequired}, which reads the snapshot on this machine.
 */

import { createHash } from 'node:crypto';
import {
  accountKindRequiring,
  leftOutForAccountKind,
  type RewindDiff,
  type RewindDiffObject,
  type RewindRecreatedObject,
} from '@sandforge/shared';
import { ACCOUNT, accountKindOf } from '../../core/common/platformRecords.js';
import { madeUpWhereRequired } from '../dataops/requiredValues.js';
import type { CheckpointDescribe } from './checkpointFields.js';
import type { MaskedAside } from './dataChangeMarks.js';

/** A field set aside that the org requires of a record it makes, as its describe says now. */
export interface RequiredAside {
  field: string;
  type: string;
  /** The most characters it takes, when the describe says. */
  length?: number;
}

/** A record as the checkpoint holds it. */
type HeldRow = Readonly<Record<string, unknown>>;

/** The domain no mail is ever delivered to. */
const NO_MAIL = '@example.invalid';

const NUMBERS: ReadonlySet<string> = new Set(['double', 'int', 'long', 'currency', 'percent']);

/**
 * Of the fields a rewind sets aside, those the org requires of a record it
 * makes: neither filled in by the org nor a box, which is never empty. An
 * account's name and last name are there whatever its describe says: each is
 * required of one kind of account.
 */
export function requiredAsideOf(
  objectApiName: string,
  aside: readonly string[],
  described: Pick<CheckpointDescribe, 'fields'>,
): RequiredAside[] {
  const byName = new Map(described.fields.map((field) => [field.name.toLowerCase(), field]));
  return aside.flatMap((name) => {
    const field = byName.get(name.toLowerCase());
    if (field === undefined || field.type.toLowerCase() === 'boolean') return [];
    const required = field.nillable === false && field.defaultedOnCreate !== true;
    if (!required && accountKindRequiring(objectApiName, name) === undefined) return [];
    return [
      {
        field: name,
        type: field.type,
        ...(field.length !== undefined ? { length: field.length } : {}),
      },
    ];
  });
}

/** Those `row` is refused without: of its kind of account, and held by the checkpoint. */
function requiredOf(
  objectApiName: string,
  row: HeldRow,
  required: readonly RequiredAside[],
): RequiredAside[] {
  const kind = objectApiName === ACCOUNT ? accountKindOf(row, false) : undefined;
  return required.filter(({ field }) => {
    if ((row[field] ?? null) === null) return false;
    return kind === undefined || !leftOutForAccountKind(ACCOUNT, field, kind);
  });
}

/** A made-up value of the field's type, or none: see the module's comment. */
function valueFor({ type, length }: RequiredAside, token: string): string | number | undefined {
  const lower = type.toLowerCase();
  if (NUMBERS.has(lower)) return undefined;
  if (lower === 'phone') return madeUpWhereRequired('string', token, length);
  if (lower !== 'email') return madeUpWhereRequired(type, token, length);
  const address = `fake_${token.slice(0, 8)}${NO_MAIL}`;
  return length !== undefined && address.length > length ? undefined : address;
}

/** Whether a masking since is why the rewind sets `field` aside. */
const maskedSince = (
  objectApiName: string,
  field: string,
  masked: MaskedAside | undefined,
): boolean => masked?.fields.includes(`${objectApiName}.${field}`) === true;

/**
 * What a record made again is written with in the required fields a masking
 * since wrote over, by field. Drawn from the record's Id and the field's name,
 * never from the value the checkpoint holds, which nothing sent then says.
 */
export function madeUpFor(
  objectApiName: string,
  row: HeldRow,
  required: readonly RequiredAside[],
  masked: MaskedAside | undefined,
): Record<string, string | number> {
  const made: Record<string, string | number> = {};
  for (const aside of requiredOf(objectApiName, row, required)) {
    if (!maskedSince(objectApiName, aside.field, masked)) continue;
    const token = createHash('sha256')
      .update(`${objectApiName}.${aside.field}|${String(row.Id)}`)
      .digest('hex');
    const value = valueFor(aside, token);
    if (value !== undefined) made[aside.field] = value;
  }
  return made;
}

/** The required fields a record made again is left without, which the org refuses it for. */
export function leftRequired(
  objectApiName: string,
  row: HeldRow,
  required: readonly RequiredAside[],
  masked: MaskedAside | undefined,
): string[] {
  const made = madeUpFor(objectApiName, row, required, masked);
  return requiredOf(objectApiName, row, required)
    .map(({ field }) => field)
    .filter((field) => !(field in made));
}

/** What a result says of the fields set aside of one record made again. */
export function madeWithout(
  objectApiName: string,
  row: HeldRow,
  insert: { aside: readonly string[]; required: readonly RequiredAside[] },
  masked: MaskedAside | undefined,
): Pick<RewindRecreatedObject, 'without' | 'withoutMasked' | 'madeUp'> {
  const madeUp = Object.keys(madeUpFor(objectApiName, row, insert.required, masked));
  const without = insert.aside.filter(
    (field) => (row[field] ?? null) !== null && !madeUp.includes(field),
  );
  const withoutMasked = without.filter((field) => maskedSince(objectApiName, field, masked));
  return {
    ...(without.length > 0 ? { without } : {}),
    ...(withoutMasked.length > 0 ? { withoutMasked } : {}),
    ...(madeUp.length > 0 ? { madeUp } : {}),
  };
}

/** Add what {@link madeWithout} says of some records to what a result says of others. */
export function addMadeWithout(
  into: RewindRecreatedObject,
  from: ReturnType<typeof madeWithout>,
): void {
  for (const key of ['without', 'withoutMasked', 'madeUp'] as const) {
    const names = from[key];
    if (names) into[key] = [...new Set([...(into[key] ?? []), ...names])];
  }
}

/** What {@link sayRequired} reads. */
export interface SayRequiredInput {
  diff: Pick<RewindDiff, 'objects'>;
  /** The required fields the rewind sets aside of an object, as its describe says now. */
  requiredOf: (objectApiName: string) => Promise<readonly RequiredAside[]>;
  /** The records of an object the diff counts to make again, as the checkpoint holds them. */
  rowsToRemake: (objectApiName: string) => AsyncIterable<HeldRow>;
  masked: MaskedAside | undefined;
}

/**
 * Say in a preview's diff, of the records it counts to make again, how many
 * the rewind makes with a made-up value, and how many the org refuses for a
 * required field it leaves out. The records are read only of an object the
 * rewind sets a required field aside of.
 */
export async function sayRequired(input: SayRequiredInput): Promise<void> {
  for (const object of input.diff.objects) {
    if ((object.toRecreate ?? 0) === 0) continue;
    const required = await input.requiredOf(object.objectApiName);
    if (required.length === 0) continue;
    const said = await countRequired(object.objectApiName, required, input);
    if (said !== undefined) object.toRecreateRequired = said;
  }
}

async function countRequired(
  objectApiName: string,
  required: readonly RequiredAside[],
  { rowsToRemake, masked }: SayRequiredInput,
): Promise<RewindDiffObject['toRecreateRequired']> {
  const madeUp = { count: 0, fields: new Set<string>() };
  const refused = { count: 0, fields: new Set<string>() };
  for await (const row of rowsToRemake(objectApiName)) {
    const left = leftRequired(objectApiName, row, required, masked);
    const made = Object.keys(madeUpFor(objectApiName, row, required, masked));
    // One field left out has the org refuse the record, whatever was made up beside it.
    const [into, fields] = left.length > 0 ? [refused, left] : [madeUp, made];
    if (fields.length === 0) continue;
    into.count++;
    for (const field of fields) into.fields.add(field);
  }
  if (madeUp.count + refused.count === 0) return undefined;
  const ofMasking = [...refused.fields].filter((field) =>
    maskedSince(objectApiName, field, masked),
  );
  return {
    ...(madeUp.count > 0
      ? { madeUp: { count: madeUp.count, fields: [...madeUp.fields].sort() } }
      : {}),
    ...(refused.count > 0
      ? {
          refused: {
            count: refused.count,
            fields: [...refused.fields].sort(),
            ...(ofMasking.length > 0 ? { masked: ofMasking.sort() } : {}),
          },
        }
      : {}),
  };
}
