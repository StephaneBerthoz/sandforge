/**
 * The fields an org refuses a write back on, and the record written again
 * without them.
 *
 * A value read from an org is not always one it takes back: an email address
 * Salesforce made itself, `someone@expressl&t.net` on a contact of its sample
 * data (`INVALID_EMAIL_ADDRESS`), a picklist value deactivated since, an owner
 * no longer active, a value a validation rule written since does not take. The
 * org then refuses the whole record, its other fields with it.
 *
 * `refusedFields.ts` beside this one answers for a copy, which leaves out the
 * fields of a few refusals and no other: a record copied short of a value is a
 * different record from the source's. Here the record is there already, and
 * what is sent is what it held before: any field the refusal names is left out,
 * whatever the code, and the record keeps what it holds now in that field.
 */

import type { ValueRefused } from '@sandforge/shared';

import {
  codeAndMessage,
  NO_STATUS_CODE,
  saveErrorDetail,
  type SaveErrorDetail,
} from './existingRecordMatch.js';
import { INACTIVE_OWNER_REFUSAL, RESTRICTED_PICKLIST_REFUSAL } from './refusedFields.js';

/** The code of a value another record holds already, in a field where no two may be the same. */
const DUPLICATE_VALUE = 'DUPLICATE_VALUE';

/** How a person account names a field of its contact: `PersonEmail`. */
const PERSON_PREFIX = 'person';

/** The Ids kept of the records a value was refused on; the rest are counted. */
export const IDS_KEPT_PER_VALUE = 200;

/** The key of `sent` an org names: whatever its case, and a person account's field by its contact's name. */
function keyNamed(keys: ReadonlyMap<string, string>, named: string): string | undefined {
  const wanted = named.toLowerCase();
  return (
    keys.get(wanted) ??
    keys.get(`${PERSON_PREFIX}${wanted}`) ??
    (wanted.startsWith(PERSON_PREFIX) ? keys.get(wanted.slice(PERSON_PREFIX.length)) : undefined)
  );
}

/** The fields of `sent` one error is about: see {@link fieldsRefused}. */
function fieldsOf(detail: SaveErrorDetail, keys: ReadonlyMap<string, string>): string[] {
  const named = detail.fields.flatMap((field) => keyNamed(keys, field) ?? []);
  if (named.length > 0 || detail.fields.length > 0) return named;
  if (detail.statusCode === INACTIVE_OWNER_REFUSAL) return [keys.get('ownerid') ?? []].flat();
  if (detail.statusCode === DUPLICATE_VALUE) {
    // `duplicate value found: Ref__c duplicates value on record with id: …`:
    // the field is in the words alone, by its API name whatever their language.
    return [...keys.values()].filter(
      (key) => /__c$/i.test(key) && new RegExp(`(?<!\\w)${key}(?!\\w)`, 'i').test(detail.message),
    );
  }
  return [];
}

/**
 * The fields of `sent` the org refused it on, as `sent` spells them: those its
 * errors name, the owner when it is refused as inactive, naming no field, and
 * the custom field a duplicate value's words name. None when the refusal is
 * about the record and not a field sent: written again, it would be refused
 * again.
 *
 * @param errors - What the org answered of the record: `errors` of a save result.
 */
export function fieldsRefused(
  errors: readonly unknown[] | undefined,
  sent: Readonly<Record<string, unknown>>,
): string[] {
  const keys = new Map(
    Object.keys(sent)
      .filter((key) => key !== 'attributes' && key.toLowerCase() !== 'id')
      .map((key) => [key.toLowerCase(), key]),
  );
  return [...new Set((errors ?? []).flatMap((error) => fieldsOf(saveErrorDetail(error), keys)))];
}

/** Characters under which a value is too common in a sentence to be looked for in one. */
const SHORTEST_VALUE_LEFT_OUT = 3;

/** What stands in a refusal's words for the value they quote. */
const VALUE = '<value>';

/**
 * Why the org refused `sent`, in its words, `CODE: message`: of its first error
 * on one of `fields`, or of its first. The value of such a field its words
 * quote reads `<value>`: the records refused for one reason are counted
 * together, and what a masking took out of the org is not said on the way
 * back. The value a restricted picklist does not take is kept: it is one of a
 * list, and the one to add back.
 */
export function refusedWords(
  errors: readonly unknown[] | undefined,
  sent: Readonly<Record<string, unknown>>,
  fields: readonly string[] = [],
): string {
  const details = (errors ?? []).map(saveErrorDetail);
  const about = details.find((detail) =>
    fieldsRefused([detail], sent).some((field) => fields.includes(field)),
  );
  const detail = about ?? details[0];
  if (detail === undefined) return 'The org gave no reason.';
  let { message } = detail;
  if (detail.statusCode !== RESTRICTED_PICKLIST_REFUSAL) {
    const quoted = fields
      .flatMap((field) => {
        const value = sent[field];
        return typeof value === 'string' ? [value, escaped(value)] : [];
      })
      .filter((value) => value.trim().length >= SHORTEST_VALUE_LEFT_OUT)
      // The longest first: a short one inside it would leave the rest of it said.
      .sort((a, b) => b.length - a.length);
    for (const value of quoted) message = withoutValue(message, value);
  }
  if (detail.statusCode === NO_STATUS_CODE) return message || 'The org gave no reason.';
  return message ? codeAndMessage({ ...detail, message }) : detail.statusCode;
}

/** `message` with `value` out of it, where it stands as a word of its own. */
function withoutValue(message: string, value: string): string {
  let out = '';
  let from = 0;
  for (;;) {
    const at = message.indexOf(value, from);
    if (at < 0) return out + message.slice(from);
    const end = at + value.length;
    const inWord =
      (isWord(message[at - 1]) && isWord(value[0])) ||
      (isWord(message[end]) && isWord(value.at(-1)));
    out += message.slice(from, at) + (inWord ? value : VALUE);
    from = end;
  }
}

function isWord(character: string | undefined): boolean {
  return character !== undefined && /[\p{L}\p{N}_]/u.test(character);
}

/** A value as the org may write it in a message that ends up on a page. */
function escaped(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

/**
 * The values an org refused as records were given back what they held: per
 * field and reason, how many records, and their Ids.
 */
export class ValuesRefused {
  private readonly of = new Map<string, ValueRefused>();
  private readonly records = new Set<string>();

  /** A record that keeps what it held in `fields`, the org not taking their values for `reason`. */
  add(objectApiName: string, id: string, fields: readonly string[], reason: string): void {
    if (fields.length > 0) this.records.add(id.slice(0, 15));
    for (const field of fields) {
      const key = JSON.stringify([objectApiName, field, reason]);
      const known = this.of.get(key);
      if (!known) {
        this.of.set(key, { objectApiName, field, reason, count: 1, ids: [id] });
        continue;
      }
      known.count++;
      if (known.ids.length < IDS_KEPT_PER_VALUE) known.ids.push(id);
    }
  }

  /** How many records are short of a value. */
  total(): number {
    return this.records.size;
  }

  /** Per field and reason, in the order they were refused. */
  list(): ValueRefused[] {
    return [...this.of.values()].map((value) => ({ ...value, ids: [...value.ids] }));
  }
}

/** Values refused in several calls, each field and reason once, the counts added up. */
export function valuesRefusedOf(all: readonly ValueRefused[]): ValueRefused[] {
  const merged = new Map<string, ValueRefused>();
  for (const value of all) {
    const key = JSON.stringify([value.objectApiName, value.field, value.reason]);
    const known = merged.get(key);
    if (!known) {
      merged.set(key, { ...value, ids: [...value.ids] });
      continue;
    }
    known.count += value.count;
    known.ids.push(...value.ids.slice(0, IDS_KEPT_PER_VALUE - known.ids.length));
  }
  return [...merged.values()];
}
