/**
 * The order a Sync run writes its objects in: every parent a lookup names
 * before the object that holds the lookup, read from the target's describe of
 * each object, and the configuration's own order wherever no lookup decides.
 *
 * A run wrote its objects in the order the admin had added them, and no
 * screen could change it. A Case added before the Contact it names was
 * written first: its `ContactId` held an id from the source, which the target
 * refused, and the case was written again without it — or, between two
 * sandboxes copied from one production, where the target holds a record of
 * that id, the case pointed at the target's own contact, and nothing said so.
 * The run, a re-run, a saved, scheduled or pipeline run, a Quick Sync and a
 * simulation now all write in this order, and Review shows it.
 *
 * Objects whose lookups name each other (an account's contact, a contact's
 * account) form a cycle no order breaks: they keep the configuration's order
 * among themselves, the lookups at the ones written later are left out of the
 * first write, and the run sets them once the cycle's last object is written
 * (`SyncWriteRun.later`). Sent with the source's id, such a lookup was
 * refused, and the record written again without it, which nothing set. A
 * lookup of an object at itself is set by the write's own second pass
 * (`prepareSyncRows`).
 */

import type { SyncObjectConfig, SyncWriteOrder, SyncWriteOrderMove } from '@sandforge/shared';
import { ACCOUNT, CONTACT, PERSON_CONTACT_FIELD } from '../../core/common/platformRecords.js';
import { EMAIL_RELATION } from '../../core/common/emailRelations.js';
import type { TargetWriteFields } from './targetWriteFields.js';
import { mappedTargets, notSentAsRead } from './FieldMapping.js';

/** One lookup a write of an object carries, and the objects it may name. */
export interface WriteLookup {
  field: string;
  referenceTo: readonly string[];
}

/**
 * The lookups a write of `objectConfig` carries, from the target's describe:
 * the lookups the running user may write there, but those a mapping takes to
 * another field or an exclusion leaves out, and those its mappings or add-ons
 * set. A mapping renames its field and the others go as read (`mapFields`):
 * read as "a write with mappings sends their fields alone", an object with
 * one rename was ordered as if it carried none of its lookups. A delete
 * carries none.
 */
export function lookupsOf(
  objectConfig: Pick<
    SyncObjectConfig,
    'operation' | 'fieldMappings' | 'addOnFields' | 'excludedFields'
  >,
  target: Pick<TargetWriteFields, 'fields'>,
): WriteLookup[] {
  if (objectConfig.operation === 'delete') return [];
  const notAsRead = notSentAsRead(objectConfig.fieldMappings, objectConfig.excludedFields ?? []);
  const set = new Set([
    ...mappedTargets(objectConfig.fieldMappings),
    ...objectConfig.addOnFields.map((addOn) => addOn.fieldApiName.toLowerCase()),
  ]);
  const carried = (name: string): boolean =>
    !notAsRead.has(name.toLowerCase()) || set.has(name.toLowerCase());
  return (target.fields ?? []).flatMap((field) =>
    field.isReference &&
    field.createable &&
    field.name !== 'RecordTypeId' &&
    (field.referenceTo?.length ?? 0) > 0 &&
    carried(field.name)
      ? [{ field: field.name, referenceTo: field.referenceTo ?? [] }]
      : [],
  );
}

/** A parent an object's lookup names among the run's objects. */
interface Edge {
  parent: string;
  child: string;
  field: string;
}

/**
 * The run's objects in the order it writes them, and what that order changed.
 *
 * Parents first, by the lookups each object's write carries (`lookups`, by
 * object): the objects a cycle of lookups ties together are written as one
 * group, in the configuration's order, and the groups in the order their
 * lookups ask, the one the configuration lists first going first wherever
 * none does. An object with no lookup keeps its place.
 *
 * @param objects - The run's objects, in any order: their `insertOrder` is the configuration's order.
 * @param lookups - Per object, the lookups its write carries ({@link lookupsOf}); an object absent has none.
 * @param target.personAccounts - Whether the target has person accounts: it
 *   writes the contact of one with its account, which then goes before the
 *   contacts whatever a cycle of lookups leaves to the configuration's order.
 */
export function orderSyncObjects(
  objects: readonly SyncObjectConfig[],
  lookups: ReadonlyMap<string, readonly WriteLookup[]>,
  target: { personAccounts?: boolean } = {},
): { ordered: SyncObjectConfig[]; order: SyncWriteOrder } {
  const listed = [...objects].sort((a, b) => a.insertOrder - b.insertOrder);
  const place = new Map(listed.map((object, at) => [object.objectApiName, at]));
  const writes = new Set(
    listed.filter((o) => o.operation !== 'delete').map((o) => o.objectApiName),
  );
  // A describe names `Account`; an SFDMU query's `from account` keeps the case
  // it was written in, and a parent told apart by its case is written after
  // its child.
  const named = new Map([...writes].map((name) => [name.toLowerCase(), name]));

  const account = target.personAccounts ? named.get(ACCOUNT.toLowerCase()) : undefined;
  const contact = target.personAccounts ? named.get(CONTACT.toLowerCase()) : undefined;
  /**
   * The object of the run that writes what a lookup names. A run of accounts
   * without contacts writes those of person accounts with them: an email's
   * relation, which names one or is never sent, waits for the accounts.
   */
  const parentOf = (child: string, name: string): string | undefined =>
    named.get(name.toLowerCase()) ??
    (child === EMAIL_RELATION && name === CONTACT ? account : undefined);

  // Each parent an object's lookups name among the objects the run writes;
  // a lookup at itself is the write's own business.
  const edges: Edge[] = [];
  const seen = new Set<string>();
  for (const object of listed) {
    const child = object.objectApiName;
    if (!writes.has(child)) continue;
    for (const { field, referenceTo } of lookups.get(child) ?? []) {
      for (const target of referenceTo) {
        const parent = parentOf(child, target);
        if (parent === undefined || parent === child) continue;
        const key = `${parent}>${child}`;
        if (seen.has(key)) continue;
        seen.add(key);
        edges.push({ parent, child, field });
      }
    }
  }

  if (account && contact && !seen.has(`${account}>${contact}`)) {
    edges.push({ parent: account, child: contact, field: PERSON_CONTACT_FIELD });
  }

  const groups = stronglyConnected(
    listed.map((o) => o.objectApiName),
    edges,
  );
  const groupOf = new Map<string, number>();
  groups.forEach((members, at) => {
    for (const name of members) groupOf.set(name, at);
  });
  // Each group's members in the configuration's order, and where it starts there.
  const membersOf = groups.map((members) => {
    const inOrder = [...members].sort((a, b) => (place.get(a) ?? 0) - (place.get(b) ?? 0));
    if (!account || !contact) return inOrder;
    const [before, after] = [inOrder.indexOf(contact), inOrder.indexOf(account)];
    if (before >= 0 && after > before) {
      inOrder.splice(after, 1);
      inOrder.splice(before, 0, account);
    }
    return inOrder;
  });
  const firstOf = membersOf.map((members) =>
    Math.min(...members.map((member) => place.get(member) ?? 0)),
  );

  // The groups in the order their lookups ask, the first listed first where
  // several are free to go.
  const waitingOn = membersOf.map(() => new Set<number>());
  for (const { parent, child } of edges) {
    const from = groupOf.get(parent) ?? 0;
    const to = groupOf.get(child) ?? 0;
    if (from !== to) waitingOn[to].add(from);
  }
  const done = new Set<number>();
  const orderedNames: string[] = [];
  while (done.size < membersOf.length) {
    let next: number | undefined;
    membersOf.forEach((_, at) => {
      if (done.has(at) || [...waitingOn[at]].some((from) => !done.has(from))) return;
      if (next === undefined || firstOf[at] < firstOf[next]) next = at;
    });
    // No group is ever left waiting on another: the groups of a graph's
    // strongly connected parts form none of their own.
    if (next === undefined) break;
    done.add(next);
    orderedNames.push(...membersOf[next]);
  }

  const byName = new Map(listed.map((object) => [object.objectApiName, object]));
  const ordered = orderedNames.flatMap((name) => {
    const object = byName.get(name);
    return object ? [object] : [];
  });
  const written = new Map(orderedNames.map((name, at) => [name, at]));

  // What the order changed: an object written after a parent the
  // configuration listed after it, said once, by the last such parent.
  const moved: SyncWriteOrderMove[] = [];
  for (const object of ordered) {
    const name = object.objectApiName;
    const later = edges
      .filter(
        (edge) =>
          edge.child === name &&
          (place.get(edge.parent) ?? 0) > (place.get(name) ?? 0) &&
          (written.get(edge.parent) ?? 0) < (written.get(name) ?? 0),
      )
      .sort((a, b) => (written.get(b.parent) ?? 0) - (written.get(a.parent) ?? 0));
    if (later.length > 0) {
      moved.push({ objectApiName: name, after: later[0].parent, field: later[0].field });
    }
  }

  return {
    ordered,
    order: {
      objects: orderedNames,
      moved,
      cycles: membersOf.filter((members) => members.length > 1),
    },
  };
}

/**
 * The strongly connected parts of a graph, by Tarjan's algorithm: each set of
 * objects whose lookups lead from any one of them to every other.
 */
function stronglyConnected(nodes: readonly string[], edges: readonly Edge[]): string[][] {
  const children = new Map<string, string[]>(nodes.map((node) => [node, []]));
  for (const { parent, child } of edges) children.get(parent)?.push(child);
  let counter = 0;
  const index = new Map<string, number>();
  const low = new Map<string, number>();
  const stack: string[] = [];
  const onStack = new Set<string>();
  const parts: string[][] = [];

  const visit = (node: string): void => {
    index.set(node, counter);
    low.set(node, counter);
    counter++;
    stack.push(node);
    onStack.add(node);
    for (const next of children.get(node) ?? []) {
      if (!index.has(next)) {
        visit(next);
        low.set(node, Math.min(low.get(node) ?? 0, low.get(next) ?? 0));
      } else if (onStack.has(next)) {
        low.set(node, Math.min(low.get(node) ?? 0, index.get(next) ?? 0));
      }
    }
    if (low.get(node) !== index.get(node)) return;
    const part: string[] = [];
    let member: string | undefined;
    do {
      member = stack.pop();
      if (member === undefined) break;
      onStack.delete(member);
      part.push(member);
    } while (member !== node);
    parts.push(part);
  };

  for (const node of nodes) if (!index.has(node)) visit(node);
  return parts;
}
