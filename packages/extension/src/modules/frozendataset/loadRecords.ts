/**
 * The records of a Frozen load, read from its mapping: what removing the load
 * takes from its target, and what it leaves there — and which of the loads
 * the mapping records a removal takes next.
 *
 * The removal is Forge's (`removeRunRecords`), and so is the shape of its
 * plan. A clone keeps its records in its history entry; a load keeps them in
 * the sas mapping, which says which of them it created.
 */

import type { ForgeRunObjectRecords, FrozenLoadRecordsInfo } from '@sandforge/shared';
import { removalTookAll } from '@sandforge/shared';
import { callsOpenOf } from './loadOpenCalls.js';
import { KEPT_BY_THE_PLATFORM } from './loadTypes.js';
import type { RecordedLoad } from './SasReferenceIdMappingStore.js';
import type { PreviousLoad } from './types.js';

/** A Salesforce record id: 15 or 18 letters and digits. */
const RECORD_ID = /^[A-Za-z0-9]{15}(?:[A-Za-z0-9]{3})?$/;

/** An object API name, as a query can name it. */
const OBJECT_NAME = /^[A-Za-z][A-Za-z0-9_]*$/;

/** A record by its first fifteen characters: the same record, whichever length its id is written in. */
function recordKey(id: string): string {
  return id.slice(0, 15);
}

/** The target id a key names, when it is a record id. */
function targetOf(load: Pick<RecordedLoad, 'mapping'>, key: string): string | undefined {
  const id = load.mapping.get(key);
  return typeof id === 'string' && RECORD_ID.test(id) ? id : undefined;
}

/**
 * The records the load linked to or reused, by their keys: every record a
 * key the mapping does not list among the load's creations names.
 */
function linkedRecords(load: Pick<RecordedLoad, 'mapping' | 'created'>): Set<string> {
  const created = new Set((load.created ?? []).flatMap((object) => object.referenceIds));
  const linked = new Set<string>();
  for (const key of load.mapping.keys()) {
    if (created.has(key)) continue;
    const target = targetOf(load, key);
    if (target) linked.add(recordKey(target));
  }
  return linked;
}

/**
 * Of the records the load linked, the ones that go with a record it created,
 * which the platform deletes with that record: the contact it wrote with each
 * person account, which it refuses deleted on its own
 * (`personContactsOfAccounts`); a contact's direct relation to its account;
 * the contact role it wrote with an opportunity. Never in what a removal
 * takes, and never among the linked records it says it leaves in the org:
 * counted with those, the confirmation named as kept what the platform deletes
 * with the records the load created. One whose record the load linked stays
 * with it, as linked; one whose record goes with another goes too — the direct
 * relation of a person account's contact.
 */
function goWithTheirRecord(
  load: Pick<PreviousLoad, 'mapping' | 'created' | 'personContacts' | 'withTheirRecord'>,
): Set<string> {
  const going = new Set((load.created ?? []).flatMap((object) => object.referenceIds));
  const links = [
    ...Object.entries(load.personContacts ?? {}),
    ...Object.entries(load.withTheirRecord ?? {}),
  ];
  for (let added = true; added;) {
    added = false;
    for (const [key, record] of links) {
      if (going.has(key) || !going.has(record)) continue;
      going.add(key);
      added = true;
    }
  }
  const goes = new Set<string>();
  for (const [key] of links) {
    const target = going.has(key) ? targetOf(load, key) : undefined;
    if (target) goes.add(recordKey(target));
  }
  return goes;
}

/**
 * The records of `loads` that none of them says it created, by their keys,
 * and that are theirs all the same: what the platform wrote with one a load
 * created (`goWithTheirRecord`), and all that a mapping from before loads kept
 * what they created names, which cannot say what it linked. A record a load
 * linked by identity keys was someone's before it, and still is.
 */
export function writtenWithLoads(loads: readonly PreviousLoad[]): Set<string> {
  const written = new Set<string>();
  for (const load of loads) {
    const keys = load.created ? goWithTheirRecord(load) : [...load.mapping.values()].map(recordKey);
    for (const key of keys) written.add(key);
  }
  return written;
}

/**
 * What removing a load's records takes from its target: per object, the ids
 * of the records the load created, the objects in the reverse of the order it
 * wrote them — children before their parents, as far as the load knew — and
 * within an object the last record written first.
 *
 * Created means a key the mapping lists among the load's creations: a record
 * it inserted, a technical placeholder, or — for a reload — a record an
 * earlier load created that the reload found again and kept. A record any
 * other key names — the standard price book, a selling model the target held,
 * a record a reload found by its identity keys that no load created — is
 * never the load's to remove, whichever key names it; nor is what the platform
 * wrote with a record the load created, which goes with that record
 * (`goWithTheirRecord`). A key the mapping no
 * longer holds, an id that is not a record id and an object whose name could
 * not be queried are left out: the file comes back from disk. An object named
 * twice is taken once, its records together.
 *
 * @returns Nothing for a mapping written before loads kept what they created.
 */
export function loadCreatedRecords(
  load: Pick<RecordedLoad, 'mapping' | 'created'>,
): ForgeRunObjectRecords[] {
  const linked = linkedRecords(load);
  const byObject = new Map<string, string[]>();
  for (const { objectApiName, referenceIds } of load.created ?? []) {
    if (!OBJECT_NAME.test(objectApiName)) continue;
    byObject.set(objectApiName, [...(byObject.get(objectApiName) ?? []), ...referenceIds]);
  }

  const taken = new Set<string>();
  const objects: ForgeRunObjectRecords[] = [];
  for (const [objectApiName, keys] of [...byObject].reverse()) {
    const ids: string[] = [];
    for (const key of [...keys].reverse()) {
      const target = targetOf(load, key);
      if (!target) continue;
      const record = recordKey(target);
      if (linked.has(record) || taken.has(record)) continue;
      taken.add(record);
      ids.push(target);
    }
    if (ids.length > 0) objects.push({ objectApiName, ids });
  }
  return objects;
}

/**
 * What a removal of a load takes now: what it created and a removal has not
 * taken — the mapping forgets what went — or nothing once one took all that
 * was left. Never a record the platform does not delete: see
 * {@link loadRecordsKept}.
 *
 * A removal that left records in the org — kept for a change since or for
 * records that stay, refused by the org — used to mark the load as removed
 * all the same: the next one was refused as done already, while the page
 * still counted the records it left, and they were deleted by hand.
 */
export function loadRecordsLeft(
  load: Pick<RecordedLoad, 'mapping' | 'created' | 'removal'>,
): ForgeRunObjectRecords[] {
  return removalTookAll(load.removal)
    ? []
    : loadCreatedRecords(load).filter((object) => !keptByThePlatform(object.objectApiName));
}

/** Whether the platform deletes no record of the object: see `KEPT_BY_THE_PLATFORM`. */
function keptByThePlatform(objectApiName: string): boolean {
  return Object.prototype.hasOwnProperty.call(KEPT_BY_THE_PLATFORM, objectApiName);
}

/**
 * Per object, the records a load created that no removal takes: the platform
 * deletes none of them — business hours. Sent to be deleted, they were
 * refused, counted as failures, and the load offered for removal again and
 * again; kept, they are said so.
 */
export function loadRecordsKept(
  load: Pick<RecordedLoad, 'mapping' | 'created'>,
): Array<{ objectApiName: string; count: number }> {
  return loadCreatedRecords(load)
    .filter((object) => keptByThePlatform(object.objectApiName))
    .map(({ objectApiName, ids }) => ({ objectApiName, count: ids.length }));
}

/**
 * The load a removal takes next, of the loads a mapping records, the last one
 * first: the newest whose created records are still to take, whether no
 * removal reached them yet or one left them in the org. A load's records can
 * only depend on those of the loads before it, so the newest goes first. With
 * none left to take, the last load that named one, for the page to say why;
 * and when none did, the last one stopped before it named a record
 * (`RecordedLoad.callsAlone`), for what its call may have written.
 *
 * @returns Undefined when no load wrote a mapping yet.
 */
export function loadToRemove(loads: readonly RecordedLoad[]): RecordedLoad | undefined {
  return (
    loads.find((load) => loadRecordsLeft(load).length > 0) ??
    loads.find((load) => !load.callsAlone) ??
    loads[0]
  );
}

/**
 * Whether a call no answer came for is all a load leaves to take back: none of
 * its records is left for a removal, or it named none, and the org may hold
 * what the call wrote.
 */
export function leftForItsCall(load: RecordedLoad): boolean {
  return loadRecordsLeft(load).length === 0 && callsOpenOf(load).length > 0;
}

/**
 * The newest load a call alone is left of, beside the one a removal takes next
 * ({@link loadToRemove}). Said nowhere, its call kept every load of the sas
 * into the org refused while the card showed the load before it, whose records
 * were still in the org.
 */
export function loadForItsCall(loads: readonly RecordedLoad[]): RecordedLoad | undefined {
  const next = loadToRemove(loads);
  return loads.find((load) => load !== next && leftForItsCall(load));
}

/**
 * The load a removal asked of the one that ended at `loadedAt` is of: that one
 * when a call alone is left of it, else the one a removal takes next, which
 * the removal refuses when it is another than the one asked.
 */
export function loadAsked(
  loads: readonly RecordedLoad[],
  loadedAt: string,
): RecordedLoad | undefined {
  return (
    loads.find((load) => load.endedAt === loadedAt && leftForItsCall(load)) ?? loadToRemove(loads)
  );
}

/**
 * The loads a sweep asked with the removal of `removed` sweeps beside it, as
 * a reload sweeps every load it replaces: the others the mapping records
 * whose records all went and that say what they created — a load a reload
 * replaced, kept with none of its records for what its sweep left. Run for
 * real, a removal swept the window of the last load alone, and the sixty tasks
 * the sweeps of two reloads had left stayed in the org until deleted by hand.
 * A load whose records are still to take is no part of it: its own removal
 * sweeps it.
 *
 * Nor is a load a removal took back whole that keeps no window the target
 * dated and names no record to date it by — one killed, dated by its records
 * alone, which that removal deleted: its sweep is refused before it reads,
 * and its removal said what it took. Run for real, a load killed after one
 * so removed was swept and removed in full, yet every removal in that sas
 * ended partial, exit 3, on the refused sweep of the load before it.
 *
 * Nor is one that named no record it created: what its call wrote its own
 * removal lists and takes, settling the call.
 */
export function loadsSweptWith(
  loads: readonly RecordedLoad[],
  removed: Pick<RecordedLoad, 'endedAt'>,
): RecordedLoad[] {
  return loads.filter(
    (load) =>
      load.endedAt !== removed.endedAt &&
      load.created !== undefined &&
      !load.callsAlone &&
      loadRecordsLeft(load).length === 0 &&
      !(removalTookAll(load.removal) && !sweepDatable(load)),
  );
}

/**
 * Whether a sweep of the load can be dated: by the window the target dated
 * its writes in, or by a record it created, read back from the org
 * (`seedWrittenBetween`).
 */
function sweepDatable(load: Pick<RecordedLoad, 'mapping' | 'created' | 'writtenBetween'>): boolean {
  return (
    load.writtenBetween !== undefined ||
    loadCreatedRecords(load).some((object) => object.ids.length > 0)
  );
}

/**
 * What the page says of a load's records: counts only, the ids staying in
 * the sas.
 */
export function loadRecordsInfo(load: RecordedLoad): FrozenLoadRecordsInfo {
  const recorded = load.created !== undefined;
  const going = goWithTheirRecord(load);
  const kept = [...linkedRecords(load)].filter((record) => !going.has(record));
  const keptByThePlatform = loadRecordsKept(load);
  return {
    orgId: load.orgId,
    loadedAt: load.endedAt,
    created: loadRecordsLeft(load).map(({ objectApiName, ids }) => ({
      objectApiName,
      count: ids.length,
    })),
    // Unrecorded, every record reads as linked: nothing says which it created.
    linked: recorded ? kept.length : 0,
    recorded,
    ...(load.removal ? { removed: load.removal } : {}),
    ...(load.earlier ? { earlier: true as const } : {}),
    ...(keptByThePlatform.length > 0 ? { keptByThePlatform } : {}),
  };
}
