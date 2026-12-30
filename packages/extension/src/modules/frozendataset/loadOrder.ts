/**
 * Which objects of a frozen dataset a load writes before which: what their
 * records point at, what the platform requires of an insert, and the turns no
 * lookup orders — a price and the option it is sold under, an email and its
 * task, a person account and its contact.
 */

import {
  ACCOUNT,
  CONTACT,
  PERSON_CONTACT_FIELD,
  emailWriteEdges,
} from '../../core/common/platformRecords.js';
import { catalogWriteEdges } from '../forge/stages/ScopeResolver.js';
import type { FrozenDataset } from './types.js';

/**
 * Object → set of objects its records reference (through referenceId-valued
 * fields), and those the catalog has to be written after though none of its
 * records points at them.
 *
 * A person account's lookup at its contact orders nothing: no write sets it.
 * Taken for a dependency, it put the accounts and the contacts in one cycle
 * with whatever lay between them, written by name. The contacts go after the
 * accounts instead, as Forge writes them (`personAccountWriteEdges`), whatever
 * lookups their rows kept: the contact object's turn links each person
 * account's contact to the one the platform wrote with the account, or sends
 * it as a contact of that account where the platform wrote none, and a record
 * that points at such a contact goes after that turn, as after any contact's.
 */
export function buildObjectDependencies(
  dataset: FrozenDataset,
  refIndex: ReadonlyMap<string, string>,
  personContacts: ReadonlyMap<string, string> = new Map(),
): Map<string, Set<string>> {
  const deps = new Map<string, Set<string>>();
  for (const objectData of dataset.objects) {
    const set = deps.get(objectData.objectApiName) ?? new Set<string>();
    for (const record of objectData.records) {
      for (const [field, value] of Object.entries(record.fields)) {
        if (objectData.objectApiName === ACCOUNT && field === PERSON_CONTACT_FIELD) continue;
        if (typeof value === 'string') {
          const target = refIndex.get(value);
          if (target && target !== objectData.objectApiName) {
            set.add(target);
          }
        }
      }
    }
    deps.set(objectData.objectApiName, set);
  }
  if (personContacts.size > 0 && deps.has(ACCOUNT)) deps.get(CONTACT)?.add(ACCOUNT);
  // A price points at no option, and the platform refuses a price for a
  // product under a selling model the product has no option for. Ordered by
  // the lookups alone, the prices and the options were ready together and
  // went in by name, the prices first. Forge's catalog order says which goes
  // first where no lookup does.
  for (const { sourceObject, targetObject } of catalogWriteEdges(new Set(deps.keys()), [])) {
    deps.get(targetObject)?.add(sourceObject);
  }
  // An email names its task, and the platform writes that task with the
  // email unless it is on a case: the emails go first, the lookup they name
  // their task by ordering nothing, and one on a case waits for the tasks as
  // it is inserted. See `emailWriteEdges`.
  for (const { sourceObject, targetObject } of emailWriteEdges(new Set(deps.keys()))) {
    deps.get(sourceObject)?.delete(targetObject);
    deps.get(targetObject)?.add(sourceObject);
  }
  return deps;
}

/**
 * Object → objects its records point at through a lookup the target requires.
 * Only these must be satisfied at insert; every other FK can wait for pass 2.
 *
 * And the contacts after the accounts, when the dataset holds person
 * accounts: the contact object's turn links their contacts, which none of its
 * own rows nor any record pointing at one can be written before. Inside a
 * cycle, the accounts go first.
 */
export function requiredDependencies(
  alignedByObject: ReadonlyMap<string, Array<{ fields: Record<string, unknown> }>>,
  requiredLookups: ReadonlyMap<string, ReadonlySet<string>>,
  refIndex: ReadonlyMap<string, string>,
  personContacts: ReadonlyMap<string, string> = new Map(),
): Map<string, Set<string>> {
  const deps = new Map<string, Set<string>>();
  for (const [objectApiName, records] of alignedByObject) {
    const required = requiredLookups.get(objectApiName);
    const set = new Set<string>();
    if (required) {
      for (const record of records) {
        for (const field of required) {
          const value = record.fields[field];
          const target = typeof value === 'string' ? refIndex.get(value) : undefined;
          if (target && target !== objectApiName) set.add(target);
        }
      }
    }
    deps.set(objectApiName, set);
  }
  if (personContacts.size > 0) {
    deps.set(CONTACT, new Set([...(deps.get(CONTACT) ?? []), ACCOUNT]));
  }
  return deps;
}
