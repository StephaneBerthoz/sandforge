/**
 * The records an undo of a rewind leaves as someone changed them since, or
 * while the rewind was still writing: which, and who last changed each.
 *
 * An undo takes no flag to take what someone else changed: it is theirs. Said
 * by its count alone, "kept 1 record(s) changed since the rewind" left nobody
 * to ask and nothing to look at: the record had to be found by hand among all
 * the rewind wrote.
 *
 * Who changed a record the undo gives back is read before its undeletes: a
 * lookup the org puts back as a record comes back from the bin dates the one
 * that holds it as the undo's user. Of any other, the org is asked once the
 * undo is through. An object that does not say who changed its records leaves
 * them named by their id alone.
 */
import type { UndoKeptRecords } from '@sandforge/shared';
import { readRecordsById, type OrgSession } from '../dataops/RecordRemoval.js';
import { userNamesOf } from '../forge/changedWhileWriting.js';

/** Records named per object at most: the count says how many there are. */
export const KEPT_NAMED = 50;

/** A record by its first fifteen characters. */
const recordKey = (id: string): string => id.slice(0, 15);

/** See the module's comment. */
export class KeptByAnUndo {
  private readonly objects = new Map<string, UndoKeptRecords>();
  /** Who had last changed records, by key, as they were read before the undeletes. */
  private readonly seen = new Map<string, Map<string, string>>();

  /** Told who had last changed a record that is to stay, before anything of the undo dates it. */
  changedBy(objectApiName: string, id: string, by: unknown): void {
    if (typeof by !== 'string') return;
    let users = this.seen.get(objectApiName);
    if (!users) this.seen.set(objectApiName, (users = new Map()));
    if (users.size < KEPT_NAMED) users.set(recordKey(id), by);
  }

  /** Told each record the undo leaves as someone changed it. */
  kept(objectApiName: string, id: string): void {
    let object = this.objects.get(objectApiName);
    if (!object) {
      object = { objectApiName, count: 0, records: [] };
      this.objects.set(objectApiName, object);
    }
    object.count++;
    if (object.records.length >= KEPT_NAMED) return;
    const by = this.seen.get(objectApiName)?.get(recordKey(id));
    object.records.push({ id, ...(by !== undefined ? { by } : {}) });
  }

  /** What a stopped undo says of them: what it read already, the org asked nothing more. */
  unasked(): { keptAsChanged?: UndoKeptRecords[]; userNames?: Record<string, string> } {
    return this.objects.size > 0 ? { keptAsChanged: [...this.objects.values()] } : {};
  }

  /**
   * What the undo's result says of them, with the names of the users: asked
   * of the org only when it kept one, a request per object and one for the
   * names. A read that fails leaves its records named by their id alone.
   */
  async said(
    org: Pick<OrgSession, 'query'>,
  ): Promise<{ keptAsChanged?: UndoKeptRecords[]; userNames?: Record<string, string> }> {
    if (this.objects.size === 0) return {};
    const objects: UndoKeptRecords[] = [];
    for (const { objectApiName, count, records } of this.objects.values()) {
      const by = await this.lastChangedBy(
        org,
        objectApiName,
        records.filter((record) => record.by === undefined).map(({ id }) => id),
      );
      objects.push({
        objectApiName,
        count,
        records: records.map((record) => {
          const user = record.by ?? by.get(recordKey(record.id));
          return { id: record.id, ...(user !== undefined ? { by: user } : {}) };
        }),
      });
    }
    const users = objects.flatMap(({ records }) => records.flatMap(({ by }) => by ?? []));
    const userNames = await userNamesOf(org, users);
    return {
      keptAsChanged: objects,
      ...(Object.keys(userNames).length > 0 ? { userNames } : {}),
    };
  }

  /** Who last changed the records, by key, as the org says now. */
  private async lastChangedBy(
    org: Pick<OrgSession, 'query'>,
    objectApiName: string,
    ids: readonly string[],
  ): Promise<Map<string, string>> {
    const by = new Map<string, string>();
    if (ids.length === 0) return by;
    try {
      for (const row of await readRecordsById(org, objectApiName, ['LastModifiedById'], ids)) {
        if (typeof row.Id === 'string' && typeof row.LastModifiedById === 'string') {
          by.set(recordKey(row.Id), row.LastModifiedById);
        }
      }
    } catch {
      // An object that does not say it, or a read that failed: named by their id alone.
    }
    return by;
  }
}
