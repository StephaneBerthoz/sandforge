/**
 * What a reload finds in the target that its purge of the loads before it
 * would take along or cut loose, read before anything is written, and the
 * refusal that says it.
 */

import { CONTACT } from '../../core/common/platformRecords.js';
import type { TargetObjectDescribe } from './loadTypes.js';

/**
 * What a reload finds in the target that its purge would have the target
 * delete along with a record of a load before it: per object, how many,
 * and the objects of the records they hang from. With `lookups`, what it
 * finds that would stay, its lookups naming a purged record: the target
 * empties such a lookup as the record goes, or refuses its delete -- or, with
 * `deactivated`, keeps it on the record, which the purge deactivates.
 */
export interface FoundUnderThePurge {
  objectApiName: string;
  count: number;
  under: string[];
  /** The lookups the purge would leave without the record they name. */
  lookups?: string[];
  /** The purge deactivates the records those lookups name, and deletes none of them. */
  deactivated?: true;
  /**
   * Some of them hang from, or name, the contact of a person account: a
   * reload finds it again with its account, never by a key of its own.
   */
  ofPersonAccounts?: true;
}

/**
 * Raised, before anything is written, when a reload's purge would have the
 * target delete along with what the loads before it created a record the
 * reload itself finds there, or leave such a record without the record one
 * of its lookups names: see {@link foundUnderThePurge}.
 */
export class ReloadTakesAlongError extends Error {
  constructor(readonly found: readonly FoundUnderThePurge[]) {
    const deleted = found.filter((o) => o.lookups === undefined);
    const cut = found.filter((o) => o.lookups !== undefined && o.deactivated !== true);
    const stay = found.filter((o) => o.deactivated === true);
    const total = (objects: readonly FoundUnderThePurge[]): number =>
      objects.reduce((sum, object) => sum + object.count, 0);
    const byLookup = (objects: readonly FoundUnderThePurge[]): string =>
      objects
        .map(
          (o) =>
            `${o.objectApiName} (${o.count}, ${(o.lookups ?? []).join(', ')} to ${o.under.join(', ')})`,
        )
        .join('; ');
    const said: string[] = [];
    const finds = (): string => (said.length > 0 ? 'It finds' : 'This reload finds in the target');
    if (deleted.length > 0) {
      said.push(
        `${finds()} ${total(deleted)} record(s) that its purge would delete ` +
          `along with what the loads before it created — ${deleted
            .map((o) => `${o.objectApiName} (${o.count}, under ${o.under.join(', ')})`)
            .join('; ')}: the target deletes them with the record they hang from, which the ` +
          'reload does not find again, and the load would then write against records no longer ' +
          'there.',
      );
    }
    if (cut.length > 0) {
      said.push(
        `${finds()} ${total(cut)} record(s) whose lookup names a record its purge deletes — ` +
          `${byLookup(cut)}: the target empties such a lookup, or refuses the delete, and the ` +
          'reload does not find that record again, so they would stand without it.',
      );
    }
    if (stay.length > 0) {
      said.push(
        `${finds()} ${total(stay)} record(s) whose lookup names a record its purge deactivates ` +
          `— ${byLookup(stay)}: the reload does not find that record again and writes another in ` +
          'its place, so they would stay on the deactivated one.',
      );
    }
    const named = [
      ...(deleted.length > 0 ? ['hang from'] : []),
      ...(cut.length + stay.length > 0 ? ['name'] : []),
    ].join(' or ');
    // Keyed itself, such a contact was found, and written again with its account all the same.
    const toTheAccounts = found.some((o) => o.ofPersonAccounts === true)
      ? " — for a person account's contact, give them to Account, with which the reload finds it —"
      : '';
    super(
      `${said.join(' ')} Nothing was written. Give the records they ${named} identity keys too` +
        `${toTheAccounts}, so that the reload finds them again, or delete first, with a removal, what the load created, then ` +
        'load the dataset again.',
    );
    this.name = 'ReloadTakesAlongError';
  }
}

/** What {@link foundUnderThePurge} reads of the target. */
export interface PurgeReads {
  describe(objectApiName: string): Promise<TargetObjectDescribe>;
  /** The rows of `ids`, their Id and `fields`. */
  readRecords(
    objectApiName: string,
    fields: readonly string[],
    ids: readonly string[],
  ): Promise<Array<Record<string, unknown>>>;
}

/** A record by its first fifteen characters: the same record, whichever length its id is written in. */
function recordKey(id: string): string {
  return id.slice(0, 15);
}

/**
 * The records a reload finds in the target — by its identity keys, a natural
 * key, the catalog — that hang from a record its purge deletes, through a
 * relationship the target deletes along (`cascadeChildren`): the target would
 * delete them with it, and the load would then write against records no
 * longer there. And those whose other lookups name such a record: the target
 * would empty them, or refuse the delete, while the dataset has them name the
 * record the reload writes in its place. Read before anything is written, by
 * the describe of each object purged and of each object found, and the found
 * records' own lookups.
 *
 * Found by its name, the quote a load before wrote under its opportunity was
 * reused, the opportunity, which no key found, purged: the target deleted the
 * quote with it, the reload wrote its lines under a quote no longer there,
 * synced its opportunity with it, and said it was complete. Found by its
 * external id, a record whose custom lookup named an account the purge
 * deleted was kept with that lookup emptied, and the reload said it was
 * complete and verified. The removal's own check of what hangs from a record
 * does not tell it: a record that came with the load it replaces goes with it
 * there.
 *
 * A record of an object the purge deactivates (`deactivated`) takes nothing
 * along and empties nothing: what the reload finds that names it would stay
 * on it, beside the record written in its place.
 *
 * The contact of a person account the purge deletes goes with it, though no
 * load says it created it and no purge names it: what the reload finds that
 * names that contact is told as well (`personContacts`). A record of a custom
 * lookup at one was kept with that lookup emptied, the reload complete.
 *
 * An object the target will not describe is not read; a read of the found
 * records that fails counts each of them as taken along.
 *
 * @param residuals - Per object, the ids the purge deletes.
 * @param mapping - What the reload found, by referenceId.
 * @param refIndex - The object of each referenceId of the dataset.
 * @param deactivated - The objects whose records the purge deactivates instead of deleting.
 * @param personContacts - The keys of the contacts of person accounts the
 *   purge deactivates, or deletes with their account.
 * @returns What would go along or be cut loose, per object; empty when nothing would.
 */
export async function foundUnderThePurge(
  reads: PurgeReads,
  residuals: ReadonlyMap<string, readonly string[]>,
  mapping: ReadonlyMap<string, string>,
  refIndex: ReadonlyMap<string, string>,
  deactivated: readonly string[] = [],
  personContacts: ReadonlySet<string> = new Set(),
): Promise<FoundUnderThePurge[]> {
  const purged = new Map<string, string>();
  for (const [objectApiName, ids] of residuals) {
    for (const id of ids) purged.set(recordKey(id), objectApiName);
  }
  const foundByObject = new Map<string, string[]>();
  for (const [referenceId, id] of mapping) {
    const objectApiName = refIndex.get(referenceId);
    if (objectApiName === undefined || purged.has(recordKey(id))) continue;
    const found = foundByObject.get(objectApiName);
    if (found) found.push(id);
    else foundByObject.set(objectApiName, [id]);
  }
  if (purged.size === 0 || foundByObject.size === 0) return [];
  for (const key of personContacts) if (!purged.has(key)) purged.set(key, CONTACT);
  const purgedObjects = new Set(purged.values());
  const along = new Map<
    string,
    {
      objectApiName: string;
      deactivated: boolean;
      keys: Set<string>;
      under: Set<string>;
      lookups?: Set<string>;
      ofPersonAccounts: boolean;
    }
  >();
  /** Note a found record: what goes along, what is cut loose, what stays on a deactivated one. */
  const note = (
    objectApiName: string,
    id: string,
    under: readonly string[],
    ofAPersonAccount: boolean,
    lookups?: readonly string[],
  ): void => {
    const stays = lookups !== undefined && under.every((object) => deactivated.includes(object));
    const entry = `${objectApiName}${lookups === undefined ? '' : stays ? ' =>' : ' ->'}`;
    const was = along.get(entry) ?? {
      objectApiName,
      deactivated: stays,
      keys: new Set<string>(),
      under: new Set<string>(),
      ...(lookups === undefined ? {} : { lookups: new Set<string>() }),
      ofPersonAccounts: false,
    };
    was.keys.add(recordKey(id));
    was.ofPersonAccounts ||= ofAPersonAccount;
    for (const object of under) was.under.add(object);
    for (const lookup of lookups ?? []) was.lookups?.add(lookup);
    along.set(entry, was);
  };
  /** The lookups read as going along, per found object: not read again as cut loose. */
  const goesAlong = new Set<string>();
  /** Whether a record whose own parent could not be read may hang from a person account's contact. */
  const maybeOfOne = (objects: readonly string[]): boolean =>
    personContacts.size > 0 && objects.includes(CONTACT);
  for (const parent of purgedObjects) {
    if (deactivated.includes(parent)) continue;
    let children: ReadonlyArray<{ childSObject: string; field: string }>;
    try {
      children = (await reads.describe(parent)).cascadeChildren ?? [];
    } catch {
      continue;
    }
    for (const { childSObject, field } of children) {
      goesAlong.add(`${childSObject}.${field}`);
      const found = foundByObject.get(childSObject);
      if (!found) continue;
      let rows: Array<Record<string, unknown>>;
      try {
        rows = await reads.readRecords(childSObject, [field], found);
      } catch {
        for (const id of found) note(childSObject, id, [parent], maybeOfOne([parent]));
        continue;
      }
      for (const row of rows) {
        const points = row[field];
        if (typeof row.Id !== 'string' || typeof points !== 'string') continue;
        const key = recordKey(points);
        if (purged.has(key)) note(childSObject, row.Id, [parent], personContacts.has(key));
      }
    }
  }
  for (const [objectApiName, found] of foundByObject) {
    let lookups: Array<{ name: string; targets: string[] }>;
    try {
      lookups = (await reads.describe(objectApiName)).fields.flatMap((f) => {
        const targets = (f.referenceTo ?? []).filter((target) => purgedObjects.has(target));
        return f.type === 'reference' &&
          targets.length > 0 &&
          !goesAlong.has(`${objectApiName}.${f.name}`)
          ? [{ name: f.name, targets }]
          : [];
      });
    } catch {
      continue;
    }
    if (lookups.length === 0) continue;
    let rows: Array<Record<string, unknown>>;
    try {
      rows = await reads.readRecords(
        objectApiName,
        lookups.map((l) => l.name),
        found,
      );
    } catch {
      const targets = lookups.flatMap((l) => l.targets);
      const names = lookups.map((l) => l.name);
      for (const id of found) note(objectApiName, id, targets, maybeOfOne(targets), names);
      continue;
    }
    for (const row of rows) {
      if (typeof row.Id !== 'string') continue;
      for (const { name } of lookups) {
        const points = row[name];
        if (typeof points !== 'string') continue;
        const under = purged.get(recordKey(points));
        if (under === undefined) continue;
        note(objectApiName, row.Id, [under], personContacts.has(recordKey(points)), [name]);
      }
    }
  }
  return [...along.values()].map((entry) => ({
    objectApiName: entry.objectApiName,
    count: entry.keys.size,
    under: [...entry.under],
    ...(entry.lookups ? { lookups: [...entry.lookups] } : {}),
    ...(entry.deactivated ? { deactivated: true as const } : {}),
    ...(entry.ofPersonAccounts ? { ofPersonAccounts: true as const } : {}),
  }));
}
