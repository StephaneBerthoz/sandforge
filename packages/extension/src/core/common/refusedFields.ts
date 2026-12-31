/**
 * The fields a target refused a row on, and the row written again without
 * them.
 *
 * A target refuses a row on fields it names for reasons no read before the
 * write tells: a validation rule of its own (`FIELD_CUSTOM_VALIDATION_EXCEPTION`)
 * — a phone it wants in another format — a restricted picklist that does not
 * take the row's value (`INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST`): one the
 * field does not hold, one its controlling value does not allow, or one the
 * record type the row goes in with does not take — and the lookup filter of a
 * lookup, which does not take the record the row names
 * (`FIELD_FILTER_VALIDATION_EXCEPTION`). The picklist's refusal gets past the
 * check a copy makes before the write: that check keeps a value the target's
 * describe lists, and one the UI API says the record type takes, and a record
 * type never given values of the field takes none of them while the UI API
 * answers them all. A real run was refused so on every row of an object, and
 * what hung from those rows failed with them. The refusal tells; written again
 * without the fields it named, the row goes in, short of a value.
 *
 * An address the target does not take for one is refused so too
 * (`INVALID_EMAIL_ADDRESS`): `someone@expressl&t.net`, which Salesforce put
 * itself on a contact of its sample data, lost the contact with it.
 *
 * Forge's batch writer and Frozen's loader decide alike which fields a row goes
 * again without, and count alike the rows that went in so. A lookup is left
 * out only by a caller that knows which lookups the target lets be empty:
 * Frozen's loader passes none, and a lookup filter's refusal leaves its row
 * failed there.
 *
 * The owner is left out only by a caller that asks for it (`inactiveOwner`):
 * Forge's batch writer and the parents it copies from outside the graph, not
 * Sync, Seed or Frozen. A target that holds the row's
 * owner inactive refuses it (`INACTIVE_OWNER_OR_USER`) and names no field: a
 * sandbox made from a production holds the production's users, its inactive
 * ones inactive, and refused so every record such a user owned, and every
 * record under them for want of their parent. Written again without its
 * owner, the record goes to the user the run writes as. The same code also
 * says a target's assignment rule, its Flow or an audit field named an
 * inactive user, which leaving the owner out would not cure: the owner goes
 * only when the refusal names the very owner the row was sent with, or names
 * no one of a row that carries no audit field.
 */

import type { ForgeFieldRefusal, ForgeFirstOf, ForgeRefusedField } from '@sandforge/shared';
import { reachesSomeone } from '../../modules/frozendataset/schemaWords.js';
import { codeAndMessage, quotesADuplicate, type SaveErrorDetail } from './existingRecordMatch.js';

/**
 * The code a validation rule of the target refuses a row with. A trigger that
 * puts an error on one of the row's fields is reported with it too, and is the
 * same refusal of that field.
 */
export const VALIDATION_RULE_REFUSAL = 'FIELD_CUSTOM_VALIDATION_EXCEPTION';

/**
 * The code a restricted picklist of the target refuses a value with: one the
 * field does not hold, one the record type the row goes in with does not take,
 * or one its controlling value does not allow.
 */
export const RESTRICTED_PICKLIST_REFUSAL = 'INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST';

/**
 * The code a lookup filter of the target refuses a row with: the record its
 * lookup names does not meet the filter — an account of another type, a user
 * of another profile. Left out, the lookup leaves the row without that
 * relation, which only a lookup the target lets be empty takes: one it
 * requires would have the row refused again for want of it
 * (`REQUIRED_FIELD_MISSING`).
 */
export const LOOKUP_FILTER_REFUSAL = 'FIELD_FILTER_VALIDATION_EXCEPTION';

/**
 * The code a target refuses a row with when a user the write names is
 * inactive there: `operation performed with inactive user [005…] as owner of
 * account`, the user's id between brackets on fifteen characters, the object
 * in lower case after it, no field named. The owner the row was sent with is
 * one such user; a user an assignment rule, a Flow or an audit field of the
 * row names is another.
 */
export const INACTIVE_OWNER_REFUSAL = 'INACTIVE_OWNER_OR_USER';

/**
 * The user an inactive owner's refusal names: the first id of a user between
 * brackets, 15 or 18 characters. Read by the id alone, whatever language the
 * words around it are in: they are the running user's.
 */
const NAMED_USER_RE = /\[(005[A-Za-z0-9]{12}(?:[A-Za-z0-9]{3})?)\]/;

/** The key prefix of a user's id: what an owner a target can hold inactive begins with. */
const USER_PREFIX = '005';

/** The fields of a row naming the users who made it and last changed it, which a target may hold inactive too. */
const AUDIT_FIELDS: readonly string[] = ['CreatedById', 'LastModifiedById'];

/**
 * The owner the refusal of `detail` names, when it is the very owner
 * `payload` was sent with: its id on fifteen characters, the case-sensitive
 * part every form of it shares. Nothing when the refusal is not an inactive
 * owner's, names no user, or names another than the row's owner — an
 * assignment rule's, a Flow's, an audit field's.
 */
export function inactiveOwnerNamed(
  detail: SaveErrorDetail,
  payload: Record<string, unknown>,
): string | undefined {
  if (detail.statusCode !== INACTIVE_OWNER_REFUSAL) return undefined;
  const key = heldKeyOf(payload, 'OwnerId');
  const owner = key === undefined ? undefined : payload[key];
  const named = NAMED_USER_RE.exec(detail.message)?.[1];
  if (typeof owner !== 'string' || named === undefined) return undefined;
  return owner.slice(0, 15) === named.slice(0, 15) ? named.slice(0, 15) : undefined;
}

/**
 * The owner to write a row again without once the target refused it as
 * inactive: `OwnerId` as the payload spells it, when the refusal names the
 * owner the row was sent with — or names no user at all, and the row carries
 * no audit field the user it meant could be. Nothing otherwise: a user the
 * refusal names that is not the row's owner came from the target's own
 * assignment rule or Flow, or from an audit field, and the row left without
 * its owner would be refused again. Nor for a row whose owner is the external
 * id it is upserted by, or that names a field beside the owner, nor for a row
 * a queue owns: a queue is never inactive, and the user the refusal meant is
 * another.
 */
function inactiveOwnerLeftOut(
  detail: SaveErrorDetail,
  payload: Record<string, unknown>,
  keep: string | undefined,
): FieldToLeaveOut | undefined {
  const field = heldKeyOf(payload, 'OwnerId');
  if (field === undefined || field.toLowerCase() === keep?.toLowerCase()) return undefined;
  const owner = payload[field];
  if (typeof owner !== 'string' || !owner.startsWith(USER_PREFIX)) return undefined;
  if (detail.fields.some((named) => named.toLowerCase() !== 'ownerid')) return undefined;
  const namesAUser = NAMED_USER_RE.test(detail.message);
  const owned = namesAUser
    ? inactiveOwnerNamed(detail, payload) !== undefined
    : AUDIT_FIELDS.every((audit) => heldKeyOf(payload, audit) === undefined);
  if (!owned) return undefined;
  return { field, refusedBy: 'inactive-owner', reason: codeAndMessage(detail) };
}

/**
 * The code a target refuses an email address with that it does not take for
 * one, whatever org held it. Its words quote the address, which is somebody's
 * and different on each row: it is left out of them.
 */
export const INVALID_EMAIL_REFUSAL = 'INVALID_EMAIL_ADDRESS';

/** What refused a row on the fields its error named, by the code it refused with. */
const REFUSED_BY: ReadonlyMap<string, ForgeFieldRefusal> = new Map([
  [VALIDATION_RULE_REFUSAL, 'validation-rule'],
  [RESTRICTED_PICKLIST_REFUSAL, 'restricted-picklist'],
  [LOOKUP_FILTER_REFUSAL, 'lookup-filter'],
  [INVALID_EMAIL_REFUSAL, 'invalid-email'],
]);

/** A field a row goes without, what refused it, and the refusal that named it. */
export type FieldToLeaveOut = Omit<ForgeRefusedField, 'rows' | 'refusedBy'> & {
  readonly refusedBy: ForgeFieldRefusal;
};

/**
 * Rows written without the fields the target refused them on: how many, and
 * each field left out with what refused it, the refusal that named it and how
 * many of them went without it.
 */
export interface WrittenWithoutFields<F extends ForgeRefusedField = ForgeRefusedField> {
  rows: number;
  /** Of them, those that lack none: each field refused is in another form that reaches no one. */
  otherFormOnly?: number;
  fields: F[];
}

/** Whether a payload gives a field a value: leaving out one it gives none changes nothing. */
function holdsValue(value: unknown): boolean {
  return value !== undefined && value !== null && value !== '';
}

/** How a person account names a field of its contact: `PersonEmail`. */
const PERSON_PREFIX = 'person';

/**
 * The names, in lower case, a row may hold a field the platform named under:
 * its own, then a person account's for its contact's field, `PersonEmail` for
 * `Email`, or the reverse. A custom field has its own name alone.
 */
export function namesOfField(named: string): string[] {
  const name = named.toLowerCase();
  if (name.endsWith('__c')) return [name];
  return [
    name,
    `${PERSON_PREFIX}${name}`,
    ...(name.startsWith(PERSON_PREFIX) ? [name.slice(PERSON_PREFIX.length)] : []),
  ];
}

/**
 * The key of `payload` the platform named, when the payload gives it a value.
 * An API name ignores case, and a payload built from the source's describe
 * need not spell a field as the target's names it; a person account's field is
 * named as its contact's.
 */
export function heldKeyOf(payload: Record<string, unknown>, named: string): string | undefined {
  const held = Object.keys(payload).filter((key) => holdsValue(payload[key]));
  return namesOfField(named).flatMap(
    (name) => held.find((key) => key.toLowerCase() === name) ?? [],
  )[0];
}

/** Characters under which a value is too common in a sentence to be looked for in one. */
const SHORTEST_VALUE_LEFT_OUT = 3;

/** What stands in a refusal's words for the value they quote. */
const VALUE = '<value>';

/** `message` with `<value>` in the place of each of `values` it quotes. */
export function wordsWithoutValues(message: string, values: readonly unknown[]): string {
  return (
    values
      .flatMap((value) => (typeof value === 'string' ? formsInAMessage(value) : []))
      .filter((value) => value.trim().length >= SHORTEST_VALUE_LEFT_OUT)
      // The longest first: a short one inside it would leave the rest of it said.
      .sort((a, b) => b.length - a.length)
      .reduce(withoutValue, message)
  );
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

/**
 * The forms a value may take in a message of an org: as it is, and with the
 * characters a page reads as its own as entities, an apostrophe among them or
 * left as it is, which is how a real org gave one.
 */
export function formsInAMessage(value: string): string[] {
  const apart = value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
  return [...new Set([value, apart, apart.replaceAll("'", '&#39;')])];
}

/**
 * The words of a refusal, as a result says them. Those of an address the
 * target does not take go without it: the whole value, or the one of a list
 * they quote. So do those of a restricted picklist for a value that reaches a
 * person; its other values are said, for someone to add them to the list.
 */
function reasonOf(
  detail: SaveErrorDetail,
  payload: Readonly<Record<string, unknown>>,
  held: readonly string[],
): string {
  const values = held.map((field) => payload[field]);
  if (detail.statusCode === RESTRICTED_PICKLIST_REFUSAL) {
    const reaching = values.filter(
      (value) => typeof value === 'string' && reachesSomeone(value) !== undefined,
    );
    return codeAndMessage({ ...detail, message: wordsWithoutValues(detail.message, reaching) });
  }
  if (detail.statusCode !== INVALID_EMAIL_REFUSAL) return codeAndMessage(detail);
  const words = wordsWithoutValues(detail.message, values);
  return codeAndMessage({
    ...detail,
    message: words.replace(/[^\s:;,"'[\]()]*@[^\s;,"'[\]()]*/g, VALUE),
  });
}

/**
 * The fields to write a refused row again without, each with what refused it
 * and the refusal that named it: only when every error of the refusal is a
 * validation rule's, a restricted picklist's, a lookup filter's or an email
 * address's the target does not take, and each
 * names a field the row gives a value to — for a lookup filter, a lookup the
 * target lets be empty; a refusal that holds several leaves out every field
 * they name. Nothing otherwise — an error that names no field, or only fields
 * the row leaves empty, would refuse the row again whatever went, as any other
 * error would, and so would a lookup the target requires, left out. Nor for an
 * error whose words quote a duplicate: a trigger that refuses one on the field
 * it told it by takes the row without that field, and the target would hold
 * the record twice.
 *
 * A row holding two values a restricted picklist refuses is refused for the
 * first alone: run against a real target, the refusal named one field of the
 * two. Written again without it, the row is refused for the second.
 *
 * A caller that asks for it (`options.inactiveOwner`) has the row go again
 * without its owner too, when the target held that owner inactive: see
 * `inactiveOwnerLeftOut`. The owner goes beside the fields a rule named in the
 * same refusal, as any two fields do.
 *
 * @param details - Every error the target refused the row with.
 * @param keep - A field the row cannot go without: the external id an upsert matches it by.
 * @param mayBeEmpty - Whether the target lets a row leave a field empty, by
 *   the payload's name for it: what says a lookup a filter refused can be left
 *   out. Without it, none is.
 * @param options - `inactiveOwner`: whether an inactive owner's refusal has
 *   the row go again without its owner. Forge alone asks.
 */
export function refusedFields(
  details: readonly SaveErrorDetail[] | undefined,
  payload: Record<string, unknown>,
  keep: string | undefined,
  mayBeEmpty?: (field: string) => boolean,
  options?: { readonly inactiveOwner?: boolean },
): FieldToLeaveOut[] | undefined {
  if (!details || details.length === 0) return undefined;
  const leftOut = new Map<string, FieldToLeaveOut>();
  for (const detail of details) {
    if (quotesADuplicate(detail.message)) return undefined;
    const refusedBy = REFUSED_BY.get(detail.statusCode);
    if (!refusedBy) {
      const owner =
        options?.inactiveOwner === true && detail.statusCode === INACTIVE_OWNER_REFUSAL
          ? inactiveOwnerLeftOut(detail, payload, keep)
          : undefined;
      if (!owner) return undefined;
      if (!leftOut.has(owner.field)) leftOut.set(owner.field, owner);
      continue;
    }
    const held = detail.fields
      .map((named) => heldKeyOf(payload, named))
      .filter(
        (key): key is string => key !== undefined && key.toLowerCase() !== keep?.toLowerCase(),
      );
    if (held.length === 0) return undefined;
    if (refusedBy === 'lookup-filter' && !held.every((field) => mayBeEmpty?.(field) === true)) {
      return undefined;
    }
    for (const field of held) {
      if (!leftOut.has(field)) {
        leftOut.set(field, { field, refusedBy, reason: reasonOf(detail, payload, held) });
      }
    }
  }
  return [...leftOut.values()];
}

/**
 * Whether the target refused a row with a validation rule's code on no field:
 * a rule that puts its error on the record, or a trigger that does, with the
 * same code. Such an error names nothing the row could go without: what the
 * row holds that reaches no one is all it may go again for (`refusingRules.ts`).
 */
export function refusedOnNoField(details: readonly SaveErrorDetail[] | undefined): boolean {
  return (details ?? []).some(
    (detail) => detail.statusCode === VALIDATION_RULE_REFUSAL && detail.fields.length === 0,
  );
}

/** `payload` without the fields of `leftOut`, the payload itself left as it was. */
export function without(
  payload: Record<string, unknown>,
  leftOut: ReadonlyArray<Pick<FieldToLeaveOut, 'field'>>,
): Record<string, unknown> {
  const fields = new Set(leftOut.map((f) => f.field));
  return Object.fromEntries(Object.entries(payload).filter(([key]) => !fields.has(key)));
}

/**
 * `from` added to `into`, which is changed in place — or made, when there is
 * none: a field left out for the same refusal is counted once, with the rows
 * of both. Written in another form in some of them (`otherForm`), or with
 * another value (`replacedWith`), it is counted apart from those that went
 * without it.
 */
export function addWrittenWithoutFields<F extends ForgeRefusedField & { otherForm?: true }>(
  into: WrittenWithoutFields<F> | undefined,
  from: WrittenWithoutFields<F>,
): WrittenWithoutFields<F> {
  const sum = into ?? { rows: 0, fields: [] };
  sum.rows += from.rows;
  if (from.otherFormOnly) sum.otherFormOnly = (sum.otherFormOnly ?? 0) + from.otherFormOnly;
  for (const field of from.fields) {
    const known = sum.fields.find(
      (f) =>
        f.field === field.field &&
        f.reason === field.reason &&
        f.otherForm === field.otherForm &&
        f.replacedWith === field.replacedWith &&
        f.firstOf === field.firstOf,
    );
    if (known) known.rows += field.rows;
    else sum.fields.push({ ...field });
  }
  return sum;
}

/** Which value a run wrote in place of one refused, as a line says it. */
export function theFirstValue(firstOf: ForgeFirstOf | undefined): string {
  return firstOf === 'record-type'
    ? 'the first value its record type takes'
    : 'the first value of its list';
}

/** What refused a field rows went without, as a line says it. */
export const WHAT_REFUSED_IT: Readonly<Record<ForgeFieldRefusal, string>> = {
  'validation-rule': 'a validation rule of the target refused it',
  'restricted-picklist': 'a restricted picklist of the target refused its value',
  'lookup-filter': 'a lookup filter of the target refused the record it names',
  'inactive-owner': 'the target holds the owner it names inactive',
  'invalid-email': 'the target does not take its value as an email address',
};

/**
 * What a line says of the rows written without the fields the target refused
 * them on: each field, how many rows went without it, what refused it and in
 * what words — or, for one a declared rule gave another value
 * (`replacedWith`), which value they went in with, and for one written in
 * another form that reaches no one (`otherForm`), that. Empty when none did. A
 * field recorded before a picklist's refusal was written again is a
 * validation rule's.
 */
export function writtenWithoutFieldsNote(
  written:
    | WrittenWithoutFields<ForgeRefusedField & { replacedWith?: string; otherForm?: true }>
    | undefined,
): string {
  return (written?.fields ?? [])
    .map(({ field, refusedBy = 'validation-rule', reason, rows, replacedWith, otherForm }) => {
      const how = otherForm
        ? `written with another form of ${field} that reaches no one`
        : replacedWith === undefined
          ? `written without ${field}`
          : `written with ${field} set to "${replacedWith}"`;
      return `, ${rows} ${how}: ${WHAT_REFUSED_IT[refusedBy]}, ${reason}`;
    })
    .join('');
}

/**
 * The sentence said of the rows written again without the fields the target
 * refused them on, as Sync's and Seed's results carry it: how many rows, then
 * each field, how many rows went without it, what refused it and in its own
 * words, which may end a sentence of their own.
 */
export function fieldsLeftOutNote(written: WrittenWithoutFields): string {
  const note =
    `${written.rows} record(s) written again without the fields the target refused them ` +
    `on${writtenWithoutFieldsNote(written)}`;
  return note.endsWith('.') ? note : `${note}.`;
}
