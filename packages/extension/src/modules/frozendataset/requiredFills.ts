/**
 * What a load gives the records that leave a required field empty — the value
 * its configuration declares, the id of a placeholder —, and the records as
 * it sends them once filled so, which its simulation counts.
 *
 * Counted on the records as the dataset leaves them, a dry run said three
 * order products without the list price read where the load left out one: the
 * amount of their prices came from `requiredFieldDefaults`, and the prices
 * held none yet when it compared them. A relation given a default was said to
 * need no update, and a filtered lookup a placeholder fills was not listed.
 */

import { heldToAccountKind, type AccountKind } from '../../core/common/platformRecords.js';
import { defaultAsListed } from './defaultValueWords.js';
import { leftEmpty } from './keyedLookup.js';
import type { FrozenDefaultPerRecord } from '@sandforge/shared';
import type { MissingRequiredField } from './loadTypes.js';

/** A record of the dataset as the target takes it, its lookups by referenceId. */
interface LoadRecord {
  referenceId: string;
  fields: Record<string, unknown>;
}

/** Synthetic mapping key prefix for placeholder records. */
export const PLACEHOLDER_KEY_PREFIX = 'placeholder:';

/** A placeholder the load will create, everything about it already known. */
export interface PlaceholderPlan {
  kind: 'placeholder';
  missing: MissingRequiredField;
  /** `Object.field` of the lookup it fills. */
  key: string;
  name: string;
  targetObject: string;
  recordTypeId?: string;
}

/** How one required field the dataset leaves empty will be filled. */
export type RequiredFieldPlan =
  | PlaceholderPlan
  | { kind: 'default'; missing: MissingRequiredField };

/** The key the mapping keeps a placeholder under. */
export function placeholderKeyOf({ targetObject, key }: PlaceholderPlan): string {
  return `${PLACEHOLDER_KEY_PREFIX}${targetObject}:${key}`;
}

/**
 * Of the records of a required field's object, those held to it: all of them,
 * but for a field required of one kind of account only — a business
 * account's name, a person account's last name — the accounts of that kind.
 */
export function heldTo<R extends { referenceId: string }>(
  missing: MissingRequiredField,
  records: readonly R[],
  accountKindOf: (referenceId: string) => AccountKind,
): R[] {
  const ofKind = missing.accountKind;
  return ofKind === undefined
    ? [...records]
    : records.filter((r) => heldToAccountKind(ofKind, accountKindOf(r.referenceId)));
}

/** A token a declared default carries, replaced per record: its rank, or its referenceId. */
const DEFAULT_TOKEN = /\{(n|referenceId)\}/g;

/**
 * How each record a declared default fills gets a value of its own, if it
 * does: a text value carrying a token has it replaced; one carrying none,
 * given for a field the target keeps unique or for the object's name, gets
 * the record's rank appended. Any other value goes to every record as
 * declared.
 *
 * A name is numbered though its describe does not call it unique: the target,
 * or a package of its, may hold it so all the same. Run on a client sandbox,
 * a second service territory given the same name was refused, "That name is
 * already taken", while a Developer Edition org took two of the same name;
 * and the platform holds business hours unique by name, "The Business Hours
 * Name is already in use", their describe saying nothing of it.
 */
function defaultPerRecord(
  declared: unknown,
  distinct: MissingRequiredField['distinct'],
): FrozenDefaultPerRecord | undefined {
  if (typeof declared !== 'string') return undefined;
  if (declared.match(DEFAULT_TOKEN)) return 'token';
  return distinct;
}

/** The value one declared default gives: see {@link defaultGiven}. */
export interface DefaultGiven {
  /** As declared, in the spelling of the target's list; undefined when none is. */
  value: unknown;
  /** How each record gets a value of its own; absent when each gets `value`. */
  perRecord?: FrozenDefaultPerRecord;
  /**
   * What the record of that referenceId gets: the same from one load to the
   * next, its rank being its place among the records of its object in the
   * dataset.
   */
  of: (referenceId: string) => unknown;
}

/** What the configuration's default for `missing` gives each record it fills. */
export function defaultGiven(
  missing: MissingRequiredField,
  requiredFieldDefaults: Readonly<Record<string, unknown>> | undefined,
  ranks: ReadonlyMap<string, number>,
): DefaultGiven {
  const declared = requiredFieldDefaults?.[`${missing.objectApiName}.${missing.field}`];
  const value = defaultAsListed(declared, missing);
  const perRecord = defaultPerRecord(value, missing.distinct);
  const of = (referenceId: string): unknown => {
    if (typeof value !== 'string' || perRecord === undefined) return value;
    const rank = ranks.get(referenceId) ?? 0;
    return perRecord === 'token'
      ? value.replace(DEFAULT_TOKEN, (_token, name: string) =>
          name === 'n' ? String(rank) : referenceId,
        )
      : `${value} ${rank}`;
  };
  return { value, ...(perRecord ? { perRecord } : {}), of };
}

/**
 * The records of a load as it sends them, those it writes given what `plans`
 * fill: a placeholder by its key, the target's id of it being known once it
 * is created. Copies, where a field is filled; the others are those aligned.
 */
export function recordsAsSent(
  load: {
    alignedByObject: ReadonlyMap<string, LoadRecord[]>;
    plans: readonly RequiredFieldPlan[];
    reused: { has(referenceId: string): boolean };
    ranks: ReadonlyMap<string, number>;
    accountKindOf: (referenceId: string) => AccountKind;
  },
  requiredFieldDefaults: Readonly<Record<string, unknown>> | undefined,
): Map<string, LoadRecord[]> {
  const sent = new Map(load.alignedByObject);
  for (const plan of load.plans) {
    const { missing } = plan;
    const { of } =
      plan.kind === 'placeholder'
        ? { of: () => placeholderKeyOf(plan) }
        : defaultGiven(missing, requiredFieldDefaults, load.ranks);
    const records = sent.get(missing.objectApiName) ?? [];
    const given = new Set(
      (plan.kind === 'placeholder' ? records : heldTo(missing, records, load.accountKindOf))
        .filter((r) => !load.reused.has(r.referenceId) && leftEmpty(r.fields[missing.field]))
        .map((r) => r.referenceId),
    );
    if (given.size === 0) continue;
    sent.set(
      missing.objectApiName,
      records.map((r) =>
        given.has(r.referenceId)
          ? { ...r, fields: { ...r.fields, [missing.field]: of(r.referenceId) } }
          : r,
      ),
    );
  }
  return sent;
}
