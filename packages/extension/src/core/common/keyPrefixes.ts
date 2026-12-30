import * as z from 'zod';

/**
 * The standard objects by the three characters their ids begin with, the same
 * in every org: what tells, of an id a lookup that may name several objects
 * holds, the one to ask an org for it. A task's `WhatId` names any of forty
 * objects, and asked of each, one id cost forty reads.
 *
 * As an org's global describe gives them, for the objects lookups of several
 * objects name. A custom object's differ from an org to the next, and are told
 * by its describe, or by the list of the org's objects ({@link keyPrefixesOnce}).
 */
const STANDARD_OBJECTS: Readonly<Record<string, string>> = {
  '001': 'Account',
  '003': 'Contact',
  '005': 'User',
  '006': 'Opportunity',
  '00G': 'Group',
  '00O': 'Report',
  '00Q': 'Lead',
  '00T': 'Task',
  '00U': 'Event',
  '00X': 'EmailTemplate',
  '00l': 'Folder',
  '01Z': 'Dashboard',
  '01t': 'Product2',
  '023': 'Calendar',
  '02i': 'Asset',
  '02s': 'EmailMessage',
  '058': 'ContentWorkspace',
  '068': 'ContentVersion',
  '069': 'ContentDocument',
  '08p': 'ServiceAppointment',
  '0F9': 'CollaborationGroup',
  '0Hn': 'ServiceResource',
  '0Q0': 'Quote',
  '0TO': 'Topic',
  '0WO': 'WorkOrder',
  '0XB': 'ListEmail',
  '131': 'Location',
  '1WL': 'WorkOrderLineItem',
  '500': 'Case',
  '501': 'Solution',
  '550': 'Entitlement',
  '570': 'LiveChatTranscript',
  '701': 'Campaign',
  '800': 'Contract',
  '801': 'Order',
  '802': 'OrderItem',
  '810': 'ServiceContract',
  '811': 'ContractLineItem',
};

const PREFIXES_KNOWN: ReadonlySet<string> = new Set(Object.values(STANDARD_OBJECTS));

/** The standard object the ids that begin as `id` does are of, when it is one known here. */
export function standardObjectOfId(id: string): string | undefined {
  return STANDARD_OBJECTS[id.slice(0, 3)];
}

/** What is read of a global describe. */
const LISTED = z.object({
  sobjects: z.array(z.object({ name: z.string(), keyPrefix: z.string().nullish() })),
});

/** Reads the first three characters of the ids of an org's objects, by object: undefined when it would not say. */
export type KeyPrefixesRead = () => Promise<ReadonlyMap<string, string> | undefined>;

/**
 * The key prefixes of the objects of an org, listed by its global describe the
 * first time they are asked for, and once: a list the org would not give is
 * asked again the next time.
 */
export function keyPrefixesOnce(describeGlobal: () => PromiseLike<unknown>): KeyPrefixesRead {
  let read: Promise<ReadonlyMap<string, string>> | undefined;
  return async () => {
    read ??= (async () => prefixesIn(await describeGlobal()))();
    try {
      return await read;
    } catch {
      read = undefined;
      return undefined;
    }
  };
}

/** The prefixes a global describe gives; an object with none of its own is left out. */
function prefixesIn(described: unknown): ReadonlyMap<string, string> {
  const { sobjects } = LISTED.parse(described);
  return new Map(
    sobjects.flatMap(({ name, keyPrefix }) => (keyPrefix ? [[name, keyPrefix] as const] : [])),
  );
}

/**
 * The object an id of an org is of, by its first three characters: a standard
 * one, or one of the org's (`keyPrefixes`). Undefined for an id of neither.
 */
export function objectOfId(
  id: string,
  keyPrefixes: ReadonlyMap<string, string> = new Map(),
): string | undefined {
  const prefix = id.slice(0, 3);
  return standardObjectOfId(id) ?? [...keyPrefixes].find(([, its]) => its === prefix)?.[0];
}

/** Whether an id of a lookup that may name `named` may need the org's own prefixes to tell its object. */
export function mayNeedKeyPrefixes(named: readonly string[]): boolean {
  return named.filter((objectApiName) => !PREFIXES_KNOWN.has(objectApiName)).length > 1;
}

/**
 * Of the objects a lookup may name, those `id` may be of: the one its first
 * three characters tell, or else those whose own are not known. The one object
 * of a lookup that names no other is never doubted. None when the object told
 * is no object the lookup names.
 *
 * @param keyPrefixes - The first three characters of the ids of the objects
 *   whose describe was read, by object: what tells the custom ones apart.
 */
export function objectsNamedBy(
  id: string,
  named: readonly string[],
  keyPrefixes: ReadonlyMap<string, string> = new Map(),
): readonly string[] {
  if (named.length < 2) return named;
  const prefix = id.slice(0, 3);
  const described = named.find((objectApiName) => keyPrefixes.get(objectApiName) === prefix);
  if (described !== undefined) return [described];
  const told = standardObjectOfId(id);
  if (told !== undefined) return named.includes(told) ? [told] : [];
  return named.filter(
    (objectApiName) => !PREFIXES_KNOWN.has(objectApiName) && !keyPrefixes.has(objectApiName),
  );
}
