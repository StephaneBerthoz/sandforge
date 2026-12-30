/**
 * The records a DataOps backup keeps of an object, wherever it keeps them:
 * its files, or the config store for a backup taken before the files and on a
 * host that has none.
 *
 * Of a record a masking found changed since its snapshot was read, both what
 * it held first and what it held last are kept (`keptSince.ts`). A restore
 * gives the last back. What looks a person up in a copy, or for a value left
 * in clear, needs the first as well: it is in the file all the same.
 */

import type { ConfigStore } from '../../core/storage/ConfigStore.js';
import { idKey } from '../forge/sample/sampleRank.js';
import type { BackupRecord, BackupRecordStore } from './BackupRecordStore.js';
import { keptSinceIn, laidOver, sinceSideOf, withLatest, type KeptSince } from './keptSince.js';

type Batches = AsyncIterable<BackupRecord[]>;

/** How the files of a backup are read. */
export type RecordFiles = Pick<BackupRecordStore, 'batches' | 'asFirstRead' | 'since'>;

/** See the module's comment. */
export class KeptRows {
  /** @param files - The backups' files, as the host has them when they are asked for. */
  constructor(
    private readonly list: Pick<ConfigStore, 'get'>,
    private readonly files: () => RecordFiles | undefined,
  ) {}

  /** An object's records as the backup first read them, `size` at a time; null when it keeps none here. */
  async asFirstRead(
    operationId: string,
    objectApiName: string,
    size: number,
  ): Promise<Batches | null> {
    const inFile = await this.files()?.asFirstRead(operationId, objectApiName, size);
    return inFile ?? this.inList(operationId, objectApiName, size);
  }

  /** The same with the values a masking found on them last, as a restore writes them. */
  async latest(operationId: string, objectApiName: string, size: number): Promise<Batches | null> {
    const inFile = await this.files()?.batches(operationId, objectApiName, size);
    if (inFile) return inFile;
    const rows = this.inList(operationId, objectApiName, size);
    if (rows === null) return null;
    return laidOver(rows, await this.since(operationId, objectApiName, size));
  }

  /** What is kept of an object's records that changed since, a batch of lines at a time. */
  async since(operationId: string, objectApiName: string, size: number): Promise<Batches> {
    const inFile = await this.files()?.since(operationId, objectApiName, size);
    const side = sinceSideOf(objectApiName);
    return inFile ?? this.inList(operationId, side, size) ?? batchesOf([], size);
  }

  /** The records that changed since, by {@link idKey}, as they were first read. */
  async firstOfChanged(
    operationId: string,
    objectApiName: string,
    size: number,
  ): Promise<ReadonlyMap<string, BackupRecord>> {
    const first = new Map<string, BackupRecord>();
    const kept = await this.keptSince(operationId, objectApiName, size);
    // The file is read again only when a line says one of its records changed.
    if (![...kept.values()].some(({ now }) => now)) return first;
    for await (const rows of (await this.asFirstRead(operationId, objectApiName, size)) ?? []) {
      for (const row of rows) {
        const key = idKey(String(row.Id));
        if (kept.get(key)?.now) first.set(key, row);
      }
    }
    return first;
  }

  /** Of one field, what is kept of the records it changed on, by {@link idKey}: the value first read, then those found since. */
  async heldOf(
    operationId: string,
    objectApiName: string,
    field: string,
    size: number,
  ): Promise<ReadonlyMap<string, readonly unknown[]>> {
    const held = new Map<string, unknown[]>();
    for (const [key, { now, unsure }] of await this.keptSince(operationId, objectApiName, size)) {
      const found = [now, unsure].flatMap((of) => (of && field in of ? [of[field]] : []));
      if (found.length > 0) held.set(key, found);
    }
    // As for those above, the file is read again for them alone.
    if (held.size === 0) return held;
    for await (const rows of (await this.asFirstRead(operationId, objectApiName, size)) ?? []) {
      for (const row of rows) held.get(idKey(String(row.Id)))?.unshift(row[field]);
    }
    return held;
  }

  /** Every record, and again as each value kept of it since has it: to look for someone, not to count. */
  async everyValue(
    operationId: string,
    objectApiName: string,
    size: number,
  ): Promise<Batches | null> {
    const rows = await this.asFirstRead(operationId, objectApiName, size);
    if (rows === null) return null;
    const kept = await this.keptSince(operationId, objectApiName, size);
    if (kept.size === 0) return rows;
    return {
      async *[Symbol.asyncIterator]() {
        for await (const batch of rows) {
          yield batch;
          const changed = batch.filter((row) => kept.has(idKey(String(row.Id))));
          if (changed.length === 0) continue;
          const latest = withLatest(changed, kept);
          yield latest;
          yield latest.map((row) => ({ ...row, ...kept.get(idKey(String(row.Id)))?.unsure }));
        }
      },
    };
  }

  /** What is kept of each record that changed since, by {@link idKey}. */
  async keptSince(operationId: string, objectApiName: string, size: number): Promise<KeptSince> {
    return keptSinceIn(await this.since(operationId, objectApiName, size));
  }

  private inList(operationId: string, name: string, size: number): Batches | null {
    const stored: unknown = this.list.get(`backup:${operationId}:${name}`);
    return Array.isArray(stored) ? batchesOf(stored as BackupRecord[], size) : null;
  }
}

function batchesOf(records: readonly BackupRecord[], size: number): Batches {
  return {
    async *[Symbol.asyncIterator]() {
      for (let at = 0; at < records.length; at += size) yield records.slice(at, at + size);
    },
  };
}
