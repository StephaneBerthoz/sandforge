/**
 * The users and queues a copy's rows name that the target holds no record of,
 * and the records outside the run it holds none of.
 *
 * A copy carries a lookup at an object no clone creates — a user, a queue — as
 * the source holds it, which two sandboxes of one production share. Between
 * two orgs that do not share their users — two scratch orgs, a Developer
 * Edition and a sandbox — the target refused every row with
 * INVALID_CROSS_REFERENCE_KEY on its owner. Each id is asked of the target
 * once a run, of every object its lookup can name; the row then goes without
 * the lookup, which the platform fills — the owner with the user the copy
 * writes as. Forge's runs of whole tables and Seed's Copy records from
 * another org ask so.
 *
 * A run of whole tables carries as read, too, a lookup at an object it does
 * not write (`outsideTheRun`): the account of a table of contacts copied
 * alone. Run for real between two unrelated orgs, a simulation said both
 * contacts would be inserted, and the run had both refused with
 * INSUFFICIENT_ACCESS_ON_CROSS_REFERENCE_ENTITY on `AccountId`: the source's
 * account id named nothing in the target. Such an id is asked of the target
 * as well, `Id IN` the object's ids a statement, and the run decides what a
 * row naming one the target lacks becomes. Of a lookup that can name several
 * objects, it is asked of the one it is of, which its first characters tell:
 * asked of none, the tasks and the events of a run that left their accounts
 * out went with the source's `WhatId`, each refused
 * (INVALID_CROSS_REFERENCE_KEY), where a simulation said they would go in.
 *
 * A user the target holds may still be one it holds inactive. A sandbox made
 * from a production holds the production's users, its inactive ones inactive,
 * and refuses a record such a user owns (`INACTIVE_OWNER_OR_USER`), and every
 * record under it then fails for want of its parent. The same read of the
 * users says so, `IsActive` asked with the id when the run says it wants to
 * know (`TargetHoldsQuestion.inactive`); whether the user the run writes as
 * may give a record an inactive owner is read once, the first time a row
 * names one (`writesInactiveOwnersOnce`).
 */

import { extractErrorMessage } from '../../../core/common/extractErrorMessage.js';
import { objectsNamedBy } from '../../../core/common/keyPrefixes.js';
import { leftOutUnlessHeld } from '../../../core/common/lookupsTaken.js';
import { assertSoqlIdentifier } from '../../../core/common/soqlValidator.js';
import { RECORDS_PER_CALL, idLists } from '../../dataops/RecordRemoval.js';
import { isNeverCopied } from '../excludedObjects.js';

/** The object of the target's users: the one asked whether a record is active. */
const USER = 'User';

/** The most objects an id is asked of, of a lookup that can name them, when nothing tells which it is of. */
const OBJECTS_ASKED_OF_AN_ID = 5;

/** The key prefix of a user's id: what a statement of users can say the target lacks. */
const USER_PREFIX = '005';

/** A Salesforce id, 15 or 18 characters: what goes into the statement that asks for it. */
const SALESFORCE_ID = /^[A-Za-z0-9]{15}(?:[A-Za-z0-9]{3})?$/;

/** A lookup of the object the rows are of, with the objects it can name. */
export interface TargetHeldLookup {
  readonly name: string;
  readonly referenceTo?: readonly string[];
}

/** What {@link idsTheTargetLacks} asks about. */
export interface TargetHoldsQuestion {
  /**
   * The object the rows are of: of an email, an id the target did not say it
   * holds is among those it lacks (`leftOutUnlessHeld`). Absent, an id it could
   * not be asked about never is.
   */
  readonly objectApiName?: string;
  /**
   * The lookups the write sends. Only those {@link askedOfTheTarget} gives
   * objects for are asked about; the record type, which a run maps or keeps
   * as read, never is.
   */
  readonly lookups: readonly TargetHeldLookup[];
  /** The rows about to be written, as the write sends them. */
  readonly rows: readonly Record<string, unknown>[];
  /** Owners mapped to a user of the target, by source id: not asked about. */
  readonly ownerMappings?: Readonly<Record<string, string>>;
  /**
   * Whether the run neither writes nor links to records of an object a clone
   * can create: an id of such an object is asked about too. One of a lookup
   * that can name several is asked of the object it is of alone, which its
   * first characters tell (`objectsNamedBy`): a task's `WhatId` names any of
   * hundreds, and no read could ask each id of every one. Absent, only the
   * ids of objects no clone creates are asked about.
   */
  readonly outsideTheRun?: (objectApiName: string) => boolean;
  /**
   * The ids the run read of an object it writes, once it has read all it will
   * of it. An id of such an object that is not among them, in a lookup that
   * can name several, is asked about too: it names a record the run's filter
   * left out, and goes as read when the target holds it. Sent when it does
   * not, it had the whole row refused. Absent, none is.
   */
  readonly readOf?: (objectApiName: string) => Pick<ReadonlySet<string>, 'has'> | undefined;
  /** The first three characters of the ids of the objects described so far, by object. */
  readonly keyPrefixes?: ReadonlyMap<string, string>;
  /**
   * The object of `candidates` an id is of, when neither its first characters
   * nor `keyPrefixes` tell: asked once for the ids that begin alike. Absent,
   * or answering none, the id is asked of each of them when they are few, and
   * of none when they are many: it is then carried as before.
   */
  readonly objectOf?: (id: string, candidates: readonly string[]) => Promise<string | undefined>;
  /** Whether the run has a counterpart in the target for a source id: not asked about. */
  readonly mapped?: (sourceId: string) => boolean;
  /** Per id, whether the target holds a record of it: what earlier calls of the run found, filled here. */
  readonly known: Map<string, boolean>;
  /**
   * Objects the target refused a read of earlier in the run, filled here:
   * not asked again, their ids carried as before. Asked again, a table read
   * a page at a time sent a refused read for every page.
   */
  readonly refused?: Set<string>;
  /**
   * The users the target holds inactive, of the ids asked, filled here: each
   * as the row carried it and as the target answered it, in 18 characters and
   * in 15. Passed, a user is asked with its `IsActive`; absent — Seed's Clone
   * from Org — the statement is as it always was. An inactive user is a user
   * the target holds: it is never among the ids the target lacks, and the
   * caller decides what a row it owns becomes (`inactiveOwnersOf`).
   *
   * The caller passes it on every call of a run, or on none: an id `known`
   * answers for is not asked again, and one asked without `IsActive` would
   * never be found inactive.
   */
  readonly inactive?: Set<string>;
  /** A read of the target. */
  readonly query: (soql: string) => Promise<readonly Record<string, unknown>[]>;
  /**
   * Whether no clone of the run creates records of an object: by default
   * {@link isNeverCopied}. A clone of the whole org writes the objects of a
   * managed package that list leaves out by their namespace — its graph
   * holds them as nodes — and says so here: a lookup at one of them names a
   * record the run writes, which the target is not asked about.
   */
  readonly neverCopied?: (objectApiName: string) => boolean;
}

/**
 * The objects {@link idsTheTargetLacks} asks for an id a lookup names: every
 * one of a lookup none of whose objects a clone creates; else those the id may
 * be of, when no clone creates them, or the run is outside of them or done
 * reading them. None for any other.
 */
async function askedOfTheTarget(
  { referenceTo = [] }: TargetHeldLookup,
  id: string,
  question: Omit<TargetHoldsQuestion, 'lookups' | 'rows' | 'known' | 'query'>,
): Promise<readonly string[]> {
  const { outsideTheRun, readOf, neverCopied = isNeverCopied, keyPrefixes, objectOf } = question;
  if (referenceTo.every((target) => neverCopied(target))) return referenceTo;
  const asked = (target: string): boolean =>
    neverCopied(target) ||
    outsideTheRun?.(target) === true ||
    (referenceTo.length > 1 && readOf?.(target) !== undefined);
  if (!referenceTo.some(asked)) return [];
  let objects = objectsNamedBy(id, referenceTo, keyPrefixes);
  if (objects.length > 1) {
    const told = await objectOf?.(id, objects);
    if (told !== undefined) objects = [told];
    else if (objects.length > OBJECTS_ASKED_OF_AN_ID) return [];
  }
  return objects.every(asked) ? objects : [];
}

/**
 * The most ids a run keeps the target's answer for (`TargetHoldsQuestion.known`),
 * some ten megabytes: past it, an id is asked again on each page that names
 * it. Every id kept, a table of a million contacts naming as many accounts
 * outside the run would keep a million answers, where a run read page by page
 * holds a page of rows.
 */
export const KNOWN_IDS_BOUND = 100_000;

/**
 * Of the ids `rows` carry in a lookup, those of an object no clone creates or
 * of a record outside the run that the target holds no record of. An id the target could
 * not be asked about, a query refused, is not among them: it is carried as
 * before, but by an email, which the target would take with it
 * (`leftOutUnlessHeld`).
 */
export async function idsTheTargetLacks(
  question: TargetHoldsQuestion,
): Promise<ReadonlySet<string>> {
  return (await whatTheTargetHolds(question)).lacking;
}

/** Of the ids `rows` carry in a lookup, what the target answered. */
export interface TargetHoldsAnswer {
  /** Those it said it holds a record of. One it was not asked about, or did not answer of, is not among them. */
  readonly held: ReadonlySet<string>;
  /** Those of {@link idsTheTargetLacks}. */
  readonly lacking: ReadonlySet<string>;
}

/** Ask the target once for the ids {@link idsTheTargetLacks} tells of, and those it holds with them. */
export async function whatTheTargetHolds(
  question: TargetHoldsQuestion,
): Promise<TargetHoldsAnswer> {
  const { known, ownerMappings = {}, mapped, refused, inactive, objectApiName = '' } = question;
  const lookups = question.lookups.filter(
    ({ name, referenceTo = [] }) => name !== 'RecordTypeId' && referenceTo.length > 0,
  );
  /** Per object asked, the ids not yet asked about. */
  const toAsk = new Map<string, Set<string>>();
  /** The ids of the rows the answer is about: asked now, or known from earlier. */
  const carried = new Set<string>();
  /** Of those, the ones the target would take whether it holds them or not. */
  const unchecked = new Set<string>();
  for (const lookup of lookups) {
    /** The objects its ids are asked of, by their first characters. */
    const askedOf = new Map<string, readonly string[]>();
    const heldOnly = leftOutUnlessHeld(objectApiName, lookup.name);
    for (const row of question.rows) {
      const id = row[lookup.name];
      if (typeof id !== 'string' || !SALESFORCE_ID.test(id)) continue;
      if (lookup.name === 'OwnerId' && ownerMappings[id] !== undefined) continue;
      if (mapped?.(id) === true) continue;
      const prefix = id.slice(0, 3);
      const objects = askedOf.get(prefix) ?? (await askedOfTheTarget(lookup, id, question));
      askedOf.set(prefix, objects);
      if (heldOnly) unchecked.add(id);
      if (objects.length === 0) continue;
      // Read and not written: the lookup goes empty, whatever the target holds.
      if (objects.some((object) => question.readOf?.(object)?.has(id) === true)) continue;
      carried.add(id);
      if (known.has(id)) continue;
      // An object the target refused a read of cannot say it lacks the id.
      if (objects.some((object) => refused?.has(object) === true)) continue;
      for (const object of objects) {
        toAsk.set(object, (toAsk.get(object) ?? new Set<string>()).add(id));
      }
    }
  }
  /** Ids found in an object asked, and ids a query of an object could not settle. */
  const found = new Set<string>();
  const unsettled = new Set<string>();
  /** Of the users found, those the target holds inactive, in 18 characters and in 15. */
  const foundInactive = new Set<string>();
  for (const [object, ids] of toAsk) {
    // Only a user is asked whether it is active: a queue never is inactive,
    // and `Group` has no such field, which would have the read refused.
    const asksActive = inactive !== undefined && object === USER;
    const fields = asksActive ? 'Id, IsActive' : 'Id';
    for (const list of idLists([...ids])) {
      try {
        const held = await question.query(
          `SELECT ${fields} FROM ${assertSoqlIdentifier(object)} WHERE Id IN (${list})`,
        );
        for (const record of held) {
          const id = record['Id'];
          if (typeof id === 'string') {
            found.add(id);
            found.add(id.slice(0, 15));
            // Exactly false: a user the answer says nothing of is taken for
            // an active one, as every user was before the field was asked.
            if (asksActive && record['IsActive'] === false) {
              foundInactive.add(id);
              foundInactive.add(id.slice(0, 15));
            }
          }
        }
      } catch {
        for (const id of ids) unsettled.add(id);
        refused?.add(object);
        break;
      }
    }
  }
  /** What this call's reads settled, kept for the run while the bound allows. */
  const answered = new Map<string, boolean>();
  for (const ids of toAsk.values()) {
    for (const id of ids) {
      if (found.has(id) || found.has(id.slice(0, 15))) answered.set(id, true);
      else if (!unsettled.has(id) && !answered.has(id)) answered.set(id, false);
    }
  }
  for (const [id, held] of answered) {
    if (known.size >= KNOWN_IDS_BOUND) break;
    known.set(id, held);
  }
  // The users found inactive are kept whether `known` is full or not: past
  // its bound an id is asked again, and found inactive again. Kept as the
  // target answered them and as the rows carry them, which is what a row is
  // looked up by. Bounded on their own, by the users of an org a run names.
  if (inactive && foundInactive.size > 0) {
    const askedUsers = [...(toAsk.get(USER) ?? [])].filter(
      (id) => foundInactive.has(id) || foundInactive.has(id.slice(0, 15)),
    );
    for (const id of [...foundInactive, ...askedUsers]) {
      if (inactive.size >= KNOWN_IDS_BOUND) break;
      inactive.add(id);
    }
  }
  const held = new Set<string>();
  const lacking = new Set<string>();
  const saidOf = (id: string): boolean | undefined => answered.get(id) ?? known.get(id);
  for (const id of carried) {
    if (saidOf(id) === true) held.add(id);
    if (saidOf(id) === false) lacking.add(id);
  }
  for (const id of unchecked) if (saidOf(id) !== true) lacking.add(id);
  return { held, lacking };
}

/**
 * The owners `rows` name that the target holds inactive (`inactive`, which
 * {@link idsTheTargetLacks} fills), as the rows carry them: what a row goes
 * without when the user the run writes as may not give a record an inactive
 * owner. An owner mapped to a user of the target is not among them — the
 * mapping comes first — nor an owner the target holds active.
 */
export function inactiveOwnersOf(
  rows: readonly Record<string, unknown>[],
  inactive: ReadonlySet<string>,
  ownerMappings: Readonly<Record<string, string>> = {},
): Set<string> {
  const owners = new Set<string>();
  if (inactive.size === 0) return owners;
  for (const row of rows) {
    const owner = row['OwnerId'];
    if (typeof owner !== 'string' || !owner) continue;
    if (ownerMappings[owner] !== undefined) continue;
    if (inactive.has(owner)) owners.add(owner);
  }
  return owners;
}

/** Reads the target with SOQL: every row a statement returns. */
export type TargetRowsQuery = (soql: string) => Promise<readonly Record<string, unknown>[]>;

/** What {@link inactiveOwnersAnswer} asks the target. */
export const INACTIVE_OWNER_PERMISSION_SOQL =
  'SELECT PermissionsUpdateWithInactiveOwner FROM UserPermissionAccess';

/**
 * Whether the user a connection runs as may give a record an inactive owner;
 * when not, or when the target does not say, why, in words that follow the
 * permission's name.
 */
export type InactiveOwnersAnswer = { may: true } | { may: false; why: string };

/**
 * Whether the user a connection runs as may give a record an inactive owner:
 * the Update Records with Inactive Owners permission, read from
 * `UserPermissionAccess`, which answers for the running user. An org that
 * will not say is taken for one where it may not: while the org's setting is
 * off the field does not exist, and the read is refused with INVALID_FIELD
 * (`No such column 'PermissionsUpdateWithInactiveOwner' on entity
 * 'UserPermissionAccess'`), which is how an org answers by default; a read
 * refused or lost says nothing either.
 */
export async function inactiveOwnersAnswer(query: TargetRowsQuery): Promise<InactiveOwnersAnswer> {
  try {
    const [row] = await query(INACTIVE_OWNER_PERMISSION_SOQL);
    return row?.['PermissionsUpdateWithInactiveOwner'] === true
      ? { may: true }
      : { may: false, why: 'that user does not have it' };
  } catch (err: unknown) {
    const said = extractErrorMessage(err);
    return {
      may: false,
      why: /INVALID_FIELD|No such column/.test(said)
        ? 'its setting that offers it, under User Interface in Setup, is off'
        : `the target did not say whether that user has it (${said})`,
    };
  }
}

/**
 * {@link inactiveOwnersAnswer}, yes or no. Taken for no, the row goes with
 * the user the run writes as for owner — a record given to another than its
 * owner, said among the run's notes — where taken the other way it was
 * refused, and the records under it with it.
 */
export async function writesInactiveOwners(query: TargetRowsQuery): Promise<boolean> {
  return (await inactiveOwnersAnswer(query)).may;
}

/**
 * {@link writesInactiveOwners}, asked once, the first time a row names an
 * owner the target holds inactive, and answered from then on without asking
 * again. Asked then and not when the run begins, it sees the permission sets
 * a run that mutes the target's automation assigned once its write gate let
 * the rows through; and a run whose owners are all active never asks.
 */
export function writesInactiveOwnersOnce(query: TargetRowsQuery): () => Promise<boolean> {
  let asked: Promise<boolean> | undefined;
  return () => {
    asked ??= writesInactiveOwners(query);
    return asked;
  };
}

/** A user an owner mapping gives records to whom the target holds inactive. */
export interface MappedOwnerInactive {
  /** The target's user, as the mapping gives it. */
  readonly user: string;
  /** Its name in the target; absent when the answer gave none. */
  readonly name?: string;
  /** The source owners mapped to it, as the mapping names them. */
  readonly sources: readonly string[];
}

/** A user an owner mapping gives records to whom the target holds no user of. */
export interface MappedOwnerUnknown {
  /** The user's id, as the mapping gives it. */
  readonly user: string;
  /** The source owners mapped to it, as the mapping names them. */
  readonly sources: readonly string[];
}

/** The users a run's owner mapping gives records to that the target refuses as owners. */
export interface MappedOwnersRefused {
  /** Those it holds inactive. */
  readonly inactive: MappedOwnerInactive[];
  /** Those it holds no user of. */
  readonly unknown: MappedOwnerUnknown[];
}

/**
 * The users the run's owner mapping gives records to that the target holds
 * inactive, each with its name and the source owners mapped to it, and those
 * it holds no user of: asked of the target before the run reads anything,
 * `Id, Name, IsActive` of each, in statements of a bounded number of ids. A
 * mapping is the user's own choice of an owner. One the target holds inactive
 * has every record it gives refused (`INACTIVE_OWNER_OR_USER`), unless the
 * user the run writes as may give one ({@link inactiveOwnersAnswer}) — or, left out
 * to have the record go in, written with the user the run writes as for
 * owner, which is not what the mapping said. One the target holds no user of
 * — a template made for another org, an id mistyped — has every record it
 * gives refused too (`INVALID_CROSS_REFERENCE_KEY`). The run is refused
 * instead, naming each. Only a user's id is said unknown: a queue the mapping
 * names is no user, and the statement of users says nothing of it. A user the
 * answer says nothing of the field of, or a read refused, is among neither:
 * the rows then go mapped, and a refusal of one says so.
 */
export async function mappedOwnersTheTargetRefuses(
  ownerMappings: Readonly<Record<string, string>>,
  query: TargetRowsQuery,
): Promise<MappedOwnersRefused> {
  /** Per user mapped to, by its id on fifteen characters, the form it is given in and its sources. */
  const mappedTo = new Map<string, { user: string; sources: string[] }>();
  for (const [source, user] of Object.entries(ownerMappings)) {
    if (!SALESFORCE_ID.test(user)) continue;
    const key = user.slice(0, 15);
    const entry = mappedTo.get(key) ?? { user, sources: [] };
    entry.sources.push(source);
    mappedTo.set(key, entry);
  }
  const inactive: MappedOwnerInactive[] = [];
  const unknown: MappedOwnerUnknown[] = [];
  const entries = [...mappedTo.values()];
  for (let at = 0; at < entries.length; at += RECORDS_PER_CALL) {
    const asked = entries.slice(at, at + RECORDS_PER_CALL);
    const [list] = idLists(asked.map(({ user }) => user));
    let rows: readonly Record<string, unknown>[];
    try {
      rows = await query(`SELECT Id, Name, IsActive FROM ${USER} WHERE Id IN (${list})`);
    } catch {
      continue;
    }
    /** The users of this statement the answer holds, on fifteen characters. */
    const held = new Set<string>();
    for (const row of rows) {
      const id = row['Id'];
      if (typeof id !== 'string') continue;
      held.add(id.slice(0, 15));
      if (row['IsActive'] !== false) continue;
      const entry = mappedTo.get(id.slice(0, 15));
      if (!entry) continue;
      const name = row['Name'];
      inactive.push({
        user: entry.user,
        ...(typeof name === 'string' && name !== '' ? { name } : {}),
        sources: entry.sources,
      });
    }
    for (const { user, sources } of asked) {
      if (user.startsWith(USER_PREFIX) && !held.has(user.slice(0, 15))) {
        unknown.push({ user, sources });
      }
    }
  }
  return { inactive, unknown };
}
