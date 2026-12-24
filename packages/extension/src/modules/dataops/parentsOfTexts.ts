/**
 * The records the rows of a run point at that it did not read itself: the
 * case of a comment added since the last delta run, when the case did not
 * change; the contact of a call left to write by a run stopped once its
 * contacts were in. What such a record points at and names is what the text
 * is read for (`RunNames`), as when both go in together: without it, the
 * case's account came back by its real name over the made-up one an earlier
 * run had written there.
 *
 * They are read by their ids, each once, as many as a request takes, the
 * columns that name someone or point at a company alone. An object the source
 * refuses is not asked for again; what it kept is the caller's to say.
 */

import { askedAgain } from '../../core/common/passingFailure.js';
import { idKey, mayBeAnId, type RunNames } from './runNames.js';

type Row = Readonly<Record<string, unknown>>;

/** A field of the rows that points at records of the run, and the objects it may point at. */
export interface LookupOfTexts {
  field: string;
  objects: readonly string[];
}

/** An object whose records are read by their ids. */
export interface ParentObject {
  /** What the ids of its records begin with, where it is known. */
  prefix?: string | null;
  /** The most ids one request reads. */
  atOnce: number;
  /** Its records of those ids, no more than {@link atOnce}. */
  read: (ids: readonly string[]) => Promise<readonly Row[]>;
  /** Take the names they hold. */
  take: (rows: readonly Row[]) => void;
}

/** The parents of one run: see the module's comment. */
export class ParentsOfTexts {
  /** The records whose names and links the run knows, or the source did not give. */
  private readonly known = new Set<string>();

  /** How each object is read, once asked; undefined for one nothing of which serves a text. */
  private readonly objects = new Map<string, ParentObject | undefined>();

  /**
   * @param names - The names of the run, what the records point at noted there.
   * @param open - How an object of the run is read, when its records name
   *   someone or point at a company.
   * @param refused - Told the object the source refused, and why.
   * @param stopped - Whether the run was cancelled.
   * @param asks - Which records it may read; all, when it is not given.
   */
  constructor(
    private readonly names: Pick<RunNames, 'tie'>,
    private readonly open: (objectApiName: string) => Promise<ParentObject | undefined>,
    private readonly refused: (objectApiName: string, err: unknown) => void,
    private readonly stopped: () => boolean,
    private readonly asks: (id: string) => boolean = () => true,
  ) {}

  /** Note what the records the run holds point at, once their names are taken. */
  note(rows: readonly Row[]): void {
    for (const row of rows) {
      const id = row['Id'];
      if (typeof id !== 'string') continue;
      // One it would not read needs no telling: a run of millions holds none of their ids.
      if (this.asks(id)) this.known.add(idKey(id));
      this.names.tie(row);
    }
  }

  /** Read the records `rows` point at that the run does not know. */
  async readFor(rows: readonly Row[], lookups: readonly LookupOfTexts[]): Promise<void> {
    const wanted = new Map<string, Map<string, string>>();
    for (const { field, objects } of lookups) {
      const unknown = new Map<string, string>();
      for (const row of rows) {
        const id = row[field];
        if (!mayBeAnId(id) || this.known.has(idKey(id)) || unknown.has(idKey(id))) continue;
        if (this.asks(id)) unknown.set(idKey(id), id);
      }
      if (unknown.size === 0) continue;
      for (const objectApiName of objects) {
        const prefix = (await this.object(objectApiName))?.prefix;
        const ids = wanted.get(objectApiName) ?? new Map<string, string>();
        for (const [key, id] of unknown) if (!prefix || id.startsWith(prefix)) ids.set(key, id);
        wanted.set(objectApiName, ids);
      }
    }
    // Not those among the rows themselves, an account's parent account, which
    // the run is about to know.
    for (const { Id } of rows) {
      if (typeof Id === 'string') for (const ids of wanted.values()) ids.delete(idKey(Id));
    }
    for (const [objectApiName, ids] of wanted)
      await this.readByIds(objectApiName, [...ids.values()]);
  }

  private async object(objectApiName: string): Promise<ParentObject | undefined> {
    if (!this.objects.has(objectApiName)) {
      this.objects.set(objectApiName, undefined);
      try {
        const opened = await askedAgain(() => this.open(objectApiName), this.stopped);
        this.objects.set(objectApiName, opened);
      } catch (err: unknown) {
        this.refused(objectApiName, err);
      }
    }
    return this.objects.get(objectApiName);
  }

  private async readByIds(objectApiName: string, ids: readonly string[]): Promise<void> {
    const parent = this.objects.get(objectApiName);
    if (!parent) return;
    try {
      for (let at = 0; at < ids.length && !this.stopped(); at += parent.atOnce) {
        const asked = ids.slice(at, at + parent.atOnce);
        const read = await askedAgain(() => parent.read(asked), this.stopped);
        for (const id of asked) this.known.add(idKey(id));
        parent.take(read);
        this.note(read);
      }
    } catch (err: unknown) {
      this.objects.set(objectApiName, undefined);
      this.refused(objectApiName, err);
    }
  }
}
